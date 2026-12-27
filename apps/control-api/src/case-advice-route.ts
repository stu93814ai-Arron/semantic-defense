import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ADMIN_API_PATHS, CaseAdviceResponseSchema, type Thresholds } from "@semantic-defense/contracts";
import { DUTY_ROLES, type Role } from "./auth.js";
import type { Db } from "./db.js";
import { pathOnly, SERVER_ERROR_BODY } from "./errors.js";
import { loadThresholds } from "./thresholds.js";

/**
 * GET /api/cases/:caseId/advice（operator，只讀，不寫稽核）。
 * 沒有這個案件：case_not_found。案件在但還沒有建議：advice_not_ready。
 * 多個窗取 created_at 最新，相同則 window_start 較大。送出前驗證契約，不過就固定 500，不回列內容。
 */
const OPERATOR: Role[] = DUTY_ROLES;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CASE_NOT_FOUND = Object.freeze({ error: "case_not_found" });
const ADVICE_NOT_READY = Object.freeze({ error: "advice_not_ready" });

type AdviceRow = {
  status: string;
  error_code: string | null;
  model_id: string | null;
  model_version: string | null;
  model_kind: string | null;
  model_score: number | null;
  intent_class: string | null;
  recommend_list: boolean | null;
  ttl_hours: number | null;
  explanation: unknown;
  summary_sha256: string;
  latency_ms: string | number;
  created_at: string | number;
};

const ADVICE_SQL = `SELECT status, error_code, model_id, model_version, model_kind,
  model_score, intent_class, recommend_list, ttl_hours, explanation,
  summary_sha256, latency_ms, created_at
  FROM case_advice WHERE case_id = $1
  ORDER BY created_at DESC, window_start DESC
  LIMIT 1`;

type CaseParams = { Params: { caseId: string } };

function modelOf(row: AdviceRow): { id: string; version: string; kind: string } | null {
  if (row.model_id === null || row.model_version === null || row.model_kind === null) return null;
  return { id: row.model_id, version: row.model_version, kind: row.model_kind };
}

function adviceBody(row: AdviceRow, ruleScore: number, thresholds: Thresholds): unknown {
  return {
    status: row.status,
    error_code: row.error_code,
    model: modelOf(row),
    summary_sha256: row.summary_sha256,
    latency_ms: Number(row.latency_ms),
    created_at: new Date(Number(row.created_at)).toISOString(),
    model_score: row.model_score,
    intent_class: row.intent_class,
    recommend_list: row.recommend_list,
    suggested_ttl_hours: row.ttl_hours,
    explanation: row.explanation,
    rule_score: ruleScore,
    thresholds,
  };
}

async function sendAdvice(db: Db, req: FastifyRequest<CaseParams>, reply: FastifyReply): Promise<unknown> {
  const id = req.params.caseId;
  // 比照 pending：只收小寫 UUID。不合就不查 DB，避免 uuid 型別錯誤變成 500。
  if (!UUID_RE.test(id)) return reply.code(404).send(CASE_NOT_FOUND);
  const found = await db.query<{ max_confidence: number }>(
    "SELECT max_confidence FROM blacklist_cases WHERE case_id = $1", [id],
  );
  const caseRow = found.rows[0];
  if (!caseRow) return reply.code(404).send(CASE_NOT_FOUND);
  const advice = await db.query<AdviceRow>(ADVICE_SQL, [id]);
  const row = advice.rows[0];
  if (!row) return reply.code(404).send(ADVICE_NOT_READY);
  const parsed = CaseAdviceResponseSchema.safeParse(
    adviceBody(row, caseRow.max_confidence, await loadThresholds(db, req.log)),
  );
  if (!parsed.success) {
    req.log.error({ method: req.method, url: pathOnly(req.url) }, "案件建議回應未過契約");
    return reply.code(500).send(SERVER_ERROR_BODY);
  }
  return parsed.data;
}

export function registerCaseAdviceRoutes(app: FastifyInstance, db: Db): void {
  app.get<CaseParams>(ADMIN_API_PATHS.caseAdvice, { config: { roles: OPERATOR } }, (req, reply) => sendAdvice(db, req, reply));
}
