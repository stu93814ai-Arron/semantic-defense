/**
 * 待審案件：列表、核准與退回。
 * 列表只回 open 且尚未到期；核准成功回應重用既有 BlocklistEntry。
 * 列表併入各案最新 case_advice 的選填建議欄；缺席或畸形則省略，不為 null、不外洩建議文字。
 * 稽核只寫 case_id（核准另加 entry_id），不得含 IP 或退回理由。白名單以 SHARE 鎖重查必擋；冷卻期不擋人工核准。退回不收本文。
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  ADMIN_API_PATHS as P, CaseAdviceSchema, PendingCandidateListSchema, type BlocklistEntry,
} from "@semantic-defense/contracts";
import type { Db, Queryable } from "./db.js";
import type { Role } from "./auth.js";
import { writeAudit } from "./audit.js";
import { AUTO_LIST_TTL_MS, loadAllowlist } from "./auto-blacklist.js";
import { lockAllowlistShare } from "./auto-breaker.js";
import { insertActiveBlocklistEntry } from "./blocklist-store.js";
import { pathOnly, SERVER_ERROR_BODY } from "./errors.js";
import {
  ApproveBlocked, assertApprovableScope, assertUnderApproveCap, maybeEnqueueApproveVolume, recordApproveBlocked, type ApproveGuardConfig,
} from "./approve-guard.js";

const OPERATOR: Role[] = ["operator"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MISSING = "查無待審案件";
const iso = (ms: string | number): string => new Date(Number(ms)).toISOString();

type PendingRow = {
  case_id: string;
  ip: string;
  max_confidence: number;
  hit_count: number;
  created_at: string;
  last_hit_at: string;
  status: string | null;
  intent_class: string | null;
  model_score: number | null;
  explanation: unknown;
};

const AdviceIntent = CaseAdviceSchema.shape.intent_class.unwrap();
const AdviceScore = CaseAdviceSchema.shape.model_score.unwrap();
const AdviceExplanation = CaseAdviceSchema.shape.explanation.unwrap();

const PENDING_LIST_SQL = `SELECT c.case_id, c.ip, c.max_confidence, c.hit_count, c.created_at, c.last_hit_at,
  a.status, a.intent_class, a.model_score, a.explanation
  FROM blacklist_cases c
  LEFT JOIN LATERAL (
    SELECT status, intent_class, model_score, explanation
    FROM case_advice
    WHERE case_id = c.case_id
    ORDER BY created_at DESC, window_start DESC
    LIMIT 1
  ) a ON TRUE
  WHERE c.state = 'open' AND c.expires_at > $1
  ORDER BY c.created_at, c.case_id`;

type AdviceFields = { intent_class?: string; model_score?: number; explanation?: string[] };

/** 最新建議列 → 選填三鍵。非 ok、界線不合或 explanation 畸形則整組省略；explanation 為 null 只省略該鍵。 */
function pendingAdviceFields(row: PendingRow): AdviceFields {
  if (row.status !== "ok") return {};
  const intent = AdviceIntent.safeParse(row.intent_class);
  const score = AdviceScore.safeParse(row.model_score);
  if (!intent.success || !score.success) return {};
  if (row.explanation === null) return { intent_class: intent.data, model_score: score.data };
  const expl = AdviceExplanation.safeParse(row.explanation);
  if (!expl.success) return {};
  return { intent_class: intent.data, model_score: score.data, explanation: expl.data };
}

function pendingItem(row: PendingRow) {
  return {
    ip: row.ip,
    confidence: row.max_confidence,
    case_id: row.case_id,
    created_at: iso(row.created_at),
    hit_count: row.hit_count,
    last_hit_at: iso(row.last_hit_at),
    ...pendingAdviceFields(row),
  };
}

async function listPending(db: Db, now: () => number, req: FastifyRequest, reply: FastifyReply) {
  const r = await db.query<PendingRow>(PENDING_LIST_SQL, [now()]);
  const parsed = PendingCandidateListSchema.safeParse({ items: r.rows.map(pendingItem) });
  if (!parsed.success) {
    req.log.error({ method: req.method, url: pathOnly(req.url) }, "待審列表回應未過契約");
    return reply.code(500).send(SERVER_ERROR_BODY);
  }
  return parsed.data;
}

class PendingConflict extends Error {
  readonly error: string;
  constructor(error: string) {
    super(error);
    this.name = "PendingConflict";
    this.error = error;
  }
}

type CaseCur = { state: string; created_at: string; expires_at: string };

/** 條件式 UPDATE 未命中時，依現況對應 404 或 409 訊息（不含 IP）。 */
async function conflictIfUnclaimed(q: Queryable, id: string, at: number): Promise<404 | never> {
  const cur = await q.query<CaseCur>(
    "SELECT state, created_at, expires_at FROM blacklist_cases WHERE case_id = $1", [id],
  );
  const row = cur.rows[0];
  if (!row) return 404;
  if (row.state === "approved") throw new PendingConflict("已核准");
  if (row.state === "rejected") throw new PendingConflict("已退回");
  if (row.state === "auto_listed") throw new PendingConflict("已自動上榜");
  if (row.state === "open" && Number(row.created_at) > at) throw new PendingConflict("clock_skew");
  throw new PendingConflict("已到期");
}

async function runPending<T>(
  reply: FastifyReply, fn: () => Promise<T | 404>, onBlocked: (e: ApproveBlocked) => Promise<void>,
): Promise<T | undefined> {
  try {
    const out = await fn();
    if (out === 404) {
      await reply.code(404).send({ error: MISSING });
      return undefined;
    }
    return out;
  } catch (e) {
    if (e instanceof ApproveBlocked) await onBlocked(e);
    if (e instanceof PendingConflict || e instanceof ApproveBlocked) {
      await reply.code(e instanceof ApproveBlocked ? e.status : 409).send({ error: e.error });
      return undefined;
    }
    throw e;
  }
}

type CaseCtx = { id: string; at: number; actor: string };

/**
 * 核准／退回共用開頭：路徑參數只收小寫 UUID（否則 404），取 app 時鐘與操作者，
 * 在單一交易內執行 fn，由 runPending 對應 404／409；成功才交給 done 回應。
 */
type Routes = { app: FastifyInstance; db: Db; now: () => number; guard: ApproveGuardConfig };

function postCaseAction<T>(
  { app, db, now, guard }: Routes, path: string,
  fn: (q: Queryable, c: CaseCtx) => Promise<T | 404>,
  done: (reply: FastifyReply, out: T) => unknown,
): void {
  app.post<{ Params: { caseId: string } }>(path, { config: { roles: OPERATOR } }, async (req, reply) => {
    const id = req.params.caseId;
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: MISSING });
    const c: CaseCtx = { id, at: now(), actor: req.user!.username };
    // 防護擋下時主交易已回滾；被擋稽核在另一筆短交易寫。
    const out = await runPending<T>(reply, () => db.tx((q) => fn(q, c)), (e) => recordApproveBlocked(db, c, e.reason, guard.channels));
    if (out !== undefined) return done(reply, out);
  });
}

export function registerPendingRoutes(app: FastifyInstance, db: Db, now: () => number, guard: ApproveGuardConfig): void {
  const routes: Routes = { app, db, now, guard };
  app.get(P.blacklistPending, { config: { roles: OPERATOR } }, (req, reply) => listPending(db, now, req, reply));

  postCaseAction<BlocklistEntry>(routes, P.blacklistPendingApprove, async (q, { id, at, actor }) => {
    // 先 SHARE 再改案件：與白名單寫入同一鎖順序，核准當下重查白名單。
    await lockAllowlistShare(q);
    // 上限先判（SHARE 之後拿 actor 鎖再計數）：超限後不再透露案件狀態。
    await assertUnderApproveCap(q, actor, at, guard.perHour);
    const r = await q.query<{ case_id: string; ip: string; max_confidence: number }>(
      `UPDATE blacklist_cases
       SET state = 'approved', resolved_by = $2, resolved_at = $3
       WHERE case_id = $1 AND state = 'open' AND expires_at > $3 AND created_at <= $3
       RETURNING case_id, ip, max_confidence`,
      [id, actor, at],
    );
    const row = r.rows[0];
    if (!row) return conflictIfUnclaimed(q, id, at);
    if ((await loadAllowlist(q, at))(row.ip)) throw new PendingConflict("已在白名單");
    assertApprovableScope(row.ip, guard.internalScope);
    const entry = await insertActiveBlocklistEntry(q, {
      entry_id: randomUUID(),
      ip: row.ip,
      source: "manual",
      confidence: row.max_confidence,
      case_id: row.case_id,
      created_at: at,
      expires_at: at + AUTO_LIST_TTL_MS,
      approved_by: actor,
      approved_at: at,
    }, at);
    if (!entry) throw new PendingConflict("已上榜");
    await maybeEnqueueApproveVolume(q, actor, at, guard);
    await writeAudit(q, {
      action: "blacklist.approve", actor, sensor_id: null, at,
      detail: { case_id: row.case_id, entry_id: entry.entry_id },
    });
    return entry;
  }, (_reply, entry) => entry);

  postCaseAction<true>(routes, P.blacklistPendingReject, async (q, { id, at, actor }) => {
    const r = await q.query<{ case_id: string }>(
      `UPDATE blacklist_cases
       SET state = 'rejected', resolved_by = $2, resolved_at = $3
       WHERE case_id = $1 AND state = 'open' AND expires_at > $3 AND created_at <= $3
       RETURNING case_id`,
      [id, actor, at],
    );
    if (!r.rows[0]) return conflictIfUnclaimed(q, id, at);
    await writeAudit(q, { action: "blacklist.reject", actor, sensor_id: null, at, detail: { case_id: id } });
    return true as const;
  }, (reply) => reply.code(204).send());
}
