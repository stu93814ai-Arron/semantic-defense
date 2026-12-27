/**
 * 判斷列表／判斷紀錄／AI 狀態（只讀）。
 * 判斷列表沿用待審列表的最新建議 fail-closed 省略；紀錄另附 advice_status。
 * 單筆建議畸形不讓整表 500，也不外洩建議原文。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  IntentStatusSchema, JUDGMENTS_PATHS, JudgmentHistoryListSchema, JudgmentListSchema,
} from "@semantic-defense/contracts";
import { DUTY_ROLES, type Role } from "./auth.js";
import type { Db } from "./db.js";
import { pathOnly, SERVER_ERROR_BODY } from "./errors.js";
import type { IntentModel } from "./intent/model.js";
import {
  iso, pendingAdviceFields, pendingItem, PENDING_LIST_SQL, type PendingRow,
} from "./pending-list.js";

const OPERATOR: Role[] = DUTY_ROLES;
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;
const FAKE_IDENTITY = { id: "fake-intent", version: "1", kind: "fake" as const };
const FAIL_STATUS = new Set(["timeout", "invalid", "unavailable"]);

type HistoryRow = PendingRow & {
  state: string;
  expires_at: string;
  resolved_at: string | null;
};

const HISTORY_SQL = `SELECT c.case_id, c.ip, c.max_confidence, c.hit_count, c.created_at, c.last_hit_at,
  c.state, c.expires_at, c.resolved_at,
  a.status, a.intent_class, a.model_score, a.explanation
  FROM blacklist_cases c
  LEFT JOIN LATERAL (
    SELECT status, intent_class, model_score, explanation
    FROM case_advice
    WHERE case_id = c.case_id
    ORDER BY created_at DESC, window_start DESC
    LIMIT 1
  ) a ON TRUE
  WHERE c.state IN ('approved','rejected','expired','auto_listed')
     OR (c.state = 'open' AND c.expires_at <= $1)
  ORDER BY COALESCE(c.resolved_at, c.expires_at) DESC, c.case_id DESC
  LIMIT $2`;

function sendParsed(
  schema: { safeParse(value: unknown): { success: boolean; data?: unknown } },
  body: unknown, req: FastifyRequest, reply: FastifyReply, msg: string,
) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    req.log.error({ method: req.method, url: pathOnly(req.url) }, msg);
    return reply.code(500).send(SERVER_ERROR_BODY);
  }
  return parsed.data;
}

function historyLimit(url: string): number {
  const q = url.indexOf("?");
  if (q === -1) return DEFAULT_LIMIT;
  const raw = new URLSearchParams(url.slice(q + 1)).get("limit");
  if (raw === null || !/^-?\d+$/.test(raw)) return DEFAULT_LIMIT;
  if (raw.length > 6) return raw.startsWith("-") ? 1 : MAX_LIMIT;
  const n = Number(raw);
  if (n < 1) return 1;
  if (n > MAX_LIMIT) return MAX_LIMIT;
  return n;
}

function historyAdvice(row: HistoryRow): Record<string, unknown> {
  if (row.status === null) return { advice_status: "not_ready" };
  if (row.status !== "ok") {
    return { advice_status: FAIL_STATUS.has(row.status) ? row.status : "invalid" };
  }
  const fields = pendingAdviceFields(row);
  if (fields.intent_class === undefined) return { advice_status: "invalid" };
  return { ...fields, advice_status: "ok" };
}

function historyItem(row: HistoryRow) {
  const openExpired = row.state === "open";
  return {
    ip: row.ip,
    confidence: row.max_confidence,
    case_id: row.case_id,
    created_at: iso(row.created_at),
    hit_count: row.hit_count,
    last_hit_at: iso(row.last_hit_at),
    outcome: openExpired ? "expired" : row.state,
    resolved_at: iso(openExpired ? row.expires_at : row.resolved_at ?? row.expires_at),
    ...historyAdvice(row),
  };
}

function intentStatusBody(model: IntentModel | null): unknown {
  if (model === null) return { enabled: false };
  const identity = model.identity ?? FAKE_IDENTITY;
  const parsed = IntentStatusSchema.safeParse({ enabled: true, model: identity });
  return parsed.success ? parsed.data : { enabled: true };
}

async function listJudgments(db: Db, now: () => number, req: FastifyRequest, reply: FastifyReply) {
  const r = await db.query<PendingRow>(PENDING_LIST_SQL, [now()]);
  return sendParsed(JudgmentListSchema, { items: r.rows.map(pendingItem) }, req, reply, "判斷列表回應未過契約");
}

async function listHistory(db: Db, now: () => number, req: FastifyRequest, reply: FastifyReply) {
  const r = await db.query<HistoryRow>(HISTORY_SQL, [now(), historyLimit(req.url)]);
  return sendParsed(
    JudgmentHistoryListSchema, { items: r.rows.map(historyItem) }, req, reply, "判斷紀錄回應未過契約",
  );
}

export function registerJudgmentsRoutes(
  app: FastifyInstance, db: Db, now: () => number, intentModel: () => IntentModel | null,
): void {
  const roles = { config: { roles: OPERATOR } };
  app.get(JUDGMENTS_PATHS.judgments, roles, (req, reply) => listJudgments(db, now, req, reply));
  app.get(JUDGMENTS_PATHS.judgmentsHistory, roles, (req, reply) => listHistory(db, now, req, reply));
  app.get(JUDGMENTS_PATHS.intentStatus, roles, (req, reply) =>
    sendParsed(IntentStatusSchema, intentStatusBody(intentModel()), req, reply, "AI 狀態回應未過契約"));
}
