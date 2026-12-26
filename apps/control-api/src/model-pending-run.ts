import { randomUUID } from "node:crypto";
import { CaseAdviceSchema, type CaseAdvice, type IntentModelOutput } from "@semantic-defense/contracts";
import { writeAudit } from "./audit.js";
import type { Db, Queryable } from "./db.js";
import { executeIntent, INTENT_TIMEOUT_MS, type IntentCall, type IntentRunResult } from "./intent/execute.js";
import type { IntentChannelPool } from "./intent/channels.js";
import type { IntentModel, IntentModelIdentity } from "./intent/model.js";
import {
  listModelPendingCandidates, MODEL_PENDING_PER_TICK, type ModelPendingCandidate,
} from "./model-pending.js";

/** 模型分數達此值且分類不是 benign 才開待審。規則分數仍單獨存放。 */
export const MODEL_OPEN_SCORE = 0.50;
const CASE_TTL_MS = 86_400_000;
const ACTOR = "system:intent";
const FAKE: IntentModelIdentity = { id: "fake-intent", version: "1", kind: "fake" };
const FAIL_LOG = "意圖待審步驟失敗";
const ITEM_LOG = "意圖待審候選失敗";

export type PendingLog = { warn(obj: object, msg?: string): void; error(obj: object, msg?: string): void };
export type PendingStepOpts = { model: IntentModel; pool: IntentChannelPool; now: () => number; log: PendingLog };

const ALLOW_SQL = `SELECT 1 FROM allowlist_entries
  WHERE (expires_at IS NULL OR expires_at > $1) AND $2::inet <<= cidr::inet LIMIT 1`;
const BLOCK_SQL = `SELECT 1 FROM blocklist_entries
  WHERE ip = $1 AND ended_at IS NULL AND revoked_at IS NULL AND expires_at > $2 LIMIT 1`;
const OPEN_SQL = "SELECT 1 FROM blacklist_cases WHERE ip = $1 AND state = 'open' LIMIT 1";
const OPENED_SQL = `SELECT 1 FROM audit_events a
  JOIN blacklist_cases c ON c.case_id = (a.detail->>'case_id')::uuid
  WHERE a.action = 'blacklist.model_open' AND c.ip = $1 AND a.detail->>'window_start' = $2 LIMIT 1`;
const ADVICE_SQL = `INSERT INTO case_advice (
  case_id, window_start, status, error_code, model_id, model_version, model_kind,
  model_score, intent_class, recommend_list, ttl_hours, explanation,
  summary_sha256, latency_ms, created_at
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)`;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function hostAddr(hostIp: string): string {
  const cut = hostIp.indexOf("/");
  return cut === -1 ? hostIp : hostIp.slice(0, cut);
}

function identityOf(model: IntentModel): IntentModelIdentity {
  return model.identity ?? FAKE;
}

function okAdvice(run: Extract<IntentRunResult, { status: "ok" }>, model: IntentModel, sha: string, at: number): CaseAdvice {
  const out: IntentModelOutput = run.output;
  return CaseAdviceSchema.parse({
    status: "ok", error_code: null, model: identityOf(model), summary_sha256: sha,
    latency_ms: run.latency_ms, created_at: iso(at), model_score: out.model_score,
    intent_class: out.intent_class, recommend_list: out.recommend_list,
    suggested_ttl_hours: out.suggested_ttl_hours, explanation: out.explanation,
  });
}

function evalDetail(cand: ModelPendingCandidate, run: IntentRunResult): Record<string, unknown> {
  return {
    window_start: iso(cand.windowStart), summary_sha256: cand.sha, status: run.status,
    rule_score: cand.ruleScore,
    model_score: run.status === "ok" ? run.output.model_score : null,
    intent_class: run.status === "ok" ? run.output.intent_class : null,
  };
}

async function seen(q: Queryable, sql: string, params: unknown[]): Promise<boolean> {
  return (await q.query(sql, params)).rows.length > 0;
}

async function blockedInTx(q: Queryable, cand: ModelPendingCandidate, at: number): Promise<boolean> {
  if (await seen(q, ALLOW_SQL, [at, hostAddr(cand.hostIp)])) return true;
  if (await seen(q, BLOCK_SQL, [cand.hostIp, at])) return true;
  if (await seen(q, OPEN_SQL, [cand.hostIp])) return true;
  return seen(q, OPENED_SQL, [cand.hostIp, iso(cand.windowStart)]);
}

async function writeEval(db: Db, cand: ModelPendingCandidate, run: IntentRunResult, at: number): Promise<void> {
  await writeAudit(db, {
    action: "intent.model_eval", actor: ACTOR, sensor_id: null, at, detail: evalDetail(cand, run),
  });
}

async function insertAdvice(q: Queryable, caseId: string, cand: ModelPendingCandidate, advice: CaseAdvice, at: number): Promise<void> {
  const model = advice.model;
  await q.query(ADVICE_SQL, [
    caseId, cand.windowStart, advice.status, advice.error_code,
    model?.id ?? null, model?.version ?? null, model?.kind ?? null,
    advice.model_score, advice.intent_class, advice.recommend_list, advice.suggested_ttl_hours,
    advice.explanation === null ? null : JSON.stringify(advice.explanation),
    advice.summary_sha256, advice.latency_ms, at,
  ]);
}

async function insertOpenRows(
  q: Queryable, cand: ModelPendingCandidate, advice: CaseAdvice, at: number,
): Promise<void> {
  const caseId = randomUUID();
  const inserted = await q.query<{ case_id: string }>(
    `INSERT INTO blacklist_cases (case_id, ip, state, max_confidence, hit_count, has_late, created_at, expires_at, last_hit_at)
     VALUES ($1, $2, 'open', $3, 1, FALSE, $4, $5, $4)
     ON CONFLICT (ip) WHERE state = 'open' DO NOTHING RETURNING case_id`,
    [caseId, cand.hostIp, cand.ruleScore, at, at + CASE_TTL_MS],
  );
  if (!inserted.rows[0]) return;
  await q.query(
    `INSERT INTO case_hits (src_ip, sensor_id, app_id, window_start, confidence, ontime_confidence, first_seen_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $5, $6, $6) ON CONFLICT DO NOTHING`,
    [cand.hostIp, cand.sensorId, cand.appId, cand.windowStart, cand.ruleScore, at],
  );
  await insertAdvice(q, caseId, cand, advice, at);
  await writeAudit(q, {
    action: "blacklist.model_open", actor: ACTOR, sensor_id: null, at,
    detail: {
      case_id: caseId, window_start: iso(cand.windowStart), summary_sha256: cand.sha,
      rule_score: cand.ruleScore, model_score: advice.model_score, intent_class: advice.intent_class,
    },
  });
}

async function openPending(
  db: Db, cand: ModelPendingCandidate, run: Extract<IntentRunResult, { status: "ok" }>, model: IntentModel, at: number,
): Promise<void> {
  const advice = okAdvice(run, model, cand.sha, at);
  await db.tx(async (q) => {
    await q.query(
      "UPDATE blacklist_cases SET state = 'expired', resolved_at = expires_at WHERE ip = $1 AND state = 'open' AND expires_at <= $2",
      [cand.hostIp, at],
    );
    if (await blockedInTx(q, cand, at)) return;
    await insertOpenRows(q, cand, advice, at);
  });
}

function shouldOpen(run: IntentRunResult): run is Extract<IntentRunResult, { status: "ok" }> {
  return run.status === "ok" && run.output.model_score >= MODEL_OPEN_SCORE && run.output.intent_class !== "benign";
}

async function runOnAnalysis(
  model: IntentModel, pool: IntentChannelPool, cand: ModelPendingCandidate,
): Promise<IntentRunResult | "busy"> {
  const got = pool.acquire("analysis");
  if (!got.ok) return "busy";
  const ac = new AbortController();
  const timer = setTimeout(() => { ac.abort(); }, INTENT_TIMEOUT_MS);
  const call: IntentCall = executeIntent(model, cand.summary, undefined, { signal: ac.signal });
  try {
    return await call;
  } finally {
    clearTimeout(timer);
    void call.settled.then(() => { got.lease.release(); }, () => { got.lease.release(); });
  }
}

async function handleOne(db: Db, opts: PendingStepOpts, cand: ModelPendingCandidate): Promise<void> {
  const at = opts.now();
  const run = await runOnAnalysis(opts.model, opts.pool, cand);
  if (run === "busy") return;
  await writeEval(db, cand, run, at);
  if (shouldOpen(run)) await openPending(db, cand, run, opts.model, at);
}

async function walk(db: Db, opts: PendingStepOpts): Promise<void> {
  const rows = await listModelPendingCandidates(db, opts.now());
  let used = 0;
  for (const cand of rows) {
    if (used >= MODEL_PENDING_PER_TICK) return;
    used += 1;
    try {
      await handleOne(db, opts, cand);
    } catch {
      opts.log.error({}, ITEM_LOG);
    }
  }
}

/** 建議步驟之後的 S6。模型呼叫在交易外；開案短交易內重查白名單、黑名單與既有待審。 */
export async function runModelPendingStep(db: Db, opts: PendingStepOpts): Promise<void> {
  try {
    await walk(db, opts);
  } catch {
    opts.log.error({}, FAIL_LOG);
  }
}
