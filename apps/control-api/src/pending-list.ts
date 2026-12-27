/**
 * 待審列表（只讀）：只回 open 且尚未到期。
 * 併入各案最新 case_advice 的選填建議欄；缺席或畸形則省略，不為 null、不外洩建議文字。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  ADMIN_API_PATHS, CaseAdviceSchema, PendingCandidateListSchema,
} from "@semantic-defense/contracts";
import { DUTY_ROLES, type Role } from "./auth.js";
import type { Db } from "./db.js";
import { pathOnly, SERVER_ERROR_BODY } from "./errors.js";

const OPERATOR: Role[] = DUTY_ROLES;
export const iso = (ms: string | number): string => new Date(Number(ms)).toISOString();

export type PendingRow = {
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

export const PENDING_LIST_SQL = `SELECT c.case_id, c.ip, c.max_confidence, c.hit_count, c.created_at, c.last_hit_at,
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

export type AdviceFields = { intent_class?: string; model_score?: number; explanation?: string[] };

/** 最新建議列 → 選填三鍵。非 ok、界線不合或 explanation 畸形則整組省略；explanation 為 null 只省略該鍵。 */
export function pendingAdviceFields(row: PendingRow): AdviceFields {
  if (row.status !== "ok") return {};
  const intent = AdviceIntent.safeParse(row.intent_class);
  const score = AdviceScore.safeParse(row.model_score);
  if (!intent.success || !score.success) return {};
  if (row.explanation === null) return { intent_class: intent.data, model_score: score.data };
  const expl = AdviceExplanation.safeParse(row.explanation);
  if (!expl.success) return {};
  return { intent_class: intent.data, model_score: score.data, explanation: expl.data };
}

export function pendingItem(row: PendingRow) {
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

export function registerPendingListRoute(app: FastifyInstance, db: Db, now: () => number): void {
  app.get(ADMIN_API_PATHS.blacklistPending, { config: { roles: OPERATOR } }, (req, reply) => listPending(db, now, req, reply));
}
