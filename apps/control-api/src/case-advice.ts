import { CaseAdviceSchema, type CaseAdvice, type MonitorCaseSummary } from "@semantic-defense/contracts";
import { writeAudit } from "./audit.js";
import type { Db } from "./db.js";
import {
  INTENT_CHANNEL_TIMEOUT, type ChannelBusy, type IntentChannelPool,
} from "./intent/channels.js";
import { executeIntent, INTENT_TIMEOUT_MS, type IntentCall, type IntentRunResult } from "./intent/execute.js";
import type { IntentModel, IntentModelIdentity } from "./intent/model.js";
import { buildMonitorCaseSummary, summarySha256 } from "./intent/summary.js";

/** 每個 tick 最多碰這麼多筆候選。成功、失敗、摘要建不起來都計入。已有終態的目前窗不進候選。 */
export const ADVICE_PER_TICK = 20;

const ACTOR = "system:intent";
const BUSY_REASON = "channel_busy";
const SUMMARY_LOG = "意圖建議摘要未建立";
const FAIL_LOG = "意圖建議步驟失敗";
const CASE_FAIL_LOG = "意圖建議案件失敗";
const FAKE_IDENTITY: IntentModelIdentity = { id: "fake-intent", version: "1", kind: "fake" };

export type AdviceLog = {
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
};

export type AdviceStepOpts = {
  model: IntentModel;
  pool: IntentChannelPool;
  now: () => number;
  log: AdviceLog;
};

export type AdviceWrite = {
  caseId: string;
  windowStart: number;
  advice: CaseAdvice;
  reason: typeof BUSY_REASON | null;
  at: number;
};

type Advised =
  | { kind: "run"; run: IntentRunResult }
  | { kind: "busy" }
  | { kind: "timeout"; latency: number };

const INSERT_SQL = `INSERT INTO case_advice (
  case_id, window_start, status, error_code, model_id, model_version, model_kind,
  model_score, intent_class, recommend_list, ttl_hours, explanation,
  summary_sha256, latency_ms, created_at
) VALUES (
  $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15
) ON CONFLICT (case_id, window_start) DO NOTHING RETURNING case_id`;

/** 模型沒帶身分時用假模型。不讀 advise 回傳。 */
export function adviceIdentity(model: IntentModel): IntentModelIdentity {
  return model.identity ?? FAKE_IDENTITY;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function failedAdvice(
  status: "timeout" | "invalid" | "unavailable", sha: string, latency: number, at: number,
): CaseAdvice {
  return CaseAdviceSchema.parse({
    status, error_code: status, model: null, summary_sha256: sha, latency_ms: latency, created_at: iso(at),
    model_score: null, intent_class: null, recommend_list: null, suggested_ttl_hours: null, explanation: null,
  });
}

/** 執行器結果對到一列建議。失敗時模型欄位都是 null。 */
export function adviceFromRun(run: IntentRunResult, model: IntentModel, sha: string, at: number): CaseAdvice {
  if (run.status !== "ok") return failedAdvice(run.status, sha, run.latency_ms, at);
  return CaseAdviceSchema.parse({
    status: "ok", error_code: null, model: adviceIdentity(model), summary_sha256: sha,
    latency_ms: run.latency_ms, created_at: iso(at), model_score: run.output.model_score,
    intent_class: run.output.intent_class, recommend_list: run.output.recommend_list,
    suggested_ttl_hours: run.output.suggested_ttl_hours, explanation: run.output.explanation,
  });
}

/** 通道滿載。列上記 unavailable；真正原因只進稽核。 */
export function busyAdvice(sha: string, at: number): CaseAdvice {
  return failedAdvice("unavailable", sha, 0, at);
}

function insertParams(row: AdviceWrite): unknown[] {
  const advice = row.advice;
  const model = advice.model;
  return [
    row.caseId, row.windowStart, advice.status, advice.error_code,
    model?.id ?? null, model?.version ?? null, model?.kind ?? null,
    advice.model_score, advice.intent_class, advice.recommend_list, advice.suggested_ttl_hours,
    advice.explanation === null ? null : JSON.stringify(advice.explanation),
    advice.summary_sha256, advice.latency_ms, row.at,
  ];
}

function detailOf(row: AdviceWrite): Record<string, unknown> {
  const advice = row.advice;
  const detail: Record<string, unknown> = {
    case_id: row.caseId,
    status: advice.status,
    model_kind: advice.model?.kind ?? null,
    model_id: advice.model?.id ?? null,
    model_score: advice.model_score,
    intent_class: advice.intent_class,
    summary_sha256: advice.summary_sha256,
  };
  if (row.reason !== null) detail.reason = row.reason;
  return detail;
}

/** 建議列與稽核同一短交易。衝突時不覆寫、不補稽核（先寫入的終態留下）。 */
export async function insertCaseAdvice(db: Db, row: AdviceWrite): Promise<boolean> {
  return db.tx(async (q) => {
    const inserted = await q.query<{ case_id: string }>(INSERT_SQL, insertParams(row));
    if (!inserted.rows[0]) return false;
    await writeAudit(q, {
      action: "intent.advice", actor: ACTOR, sensor_id: null, at: row.at, detail: detailOf(row),
    });
    return true;
  });
}

function isBusy(value: unknown): value is ChannelBusy {
  if (typeof value !== "object" || value === null || !("reason" in value)) return false;
  return value.reason === "channel_busy";
}

function latencySince(start: number): number {
  const ms = Date.now() - start;
  return ms > 0 ? Math.trunc(ms) : 0;
}

async function advise(
  model: IntentModel, pool: IntentChannelPool, summary: MonitorCaseSummary, started: number,
): Promise<Advised> {
  let call: IntentCall | undefined;
  const channel = pool.withChannel(
    "analysis",
    (signal) => {
      call = executeIntent(model, summary, undefined, { signal });
      return call.settled;
    },
    { timeoutMs: INTENT_TIMEOUT_MS },
  );
  const guarded = channel.then((value) => value, (err: unknown) => {
    if (err instanceof Error && err.message === INTENT_CHANNEL_TIMEOUT) return undefined;
    throw err;
  });
  await Promise.resolve();
  if (!call) {
    const out = await guarded;
    if (isBusy(out)) return { kind: "busy" };
    return { kind: "timeout", latency: latencySince(started) };
  }
  void guarded.then(() => undefined, () => undefined);
  const run = await call;
  if (run.status === "timeout") return { kind: "timeout", latency: latencySince(started) };
  return { kind: "run", run };
}

/**
 * 目前窗跟摘要一樣：命中窗裡信心最高，同分取較晚（總召 12/9 07:14）。
 * 該窗已有建議列就排除，不讀進來、不占上限。沒有命中窗的留下，摘要失敗仍會計入。
 * 新窗對不到舊列，案件會再進來。這段複寫 pickWindow；若日後分歧，ON CONFLICT 仍不覆寫舊列。
 */
const CANDIDATE_SQL = `WITH scored AS (
  SELECT c.case_id, h.window_start, max(h.confidence) AS score
  FROM blacklist_cases c
  JOIN case_hits h ON h.src_ip = c.ip
    AND h.first_seen_at >= c.created_at
    AND h.first_seen_at < COALESCE(c.resolved_at, c.expires_at)
  WHERE c.state = 'open'
  GROUP BY c.case_id, h.window_start
), picked AS (
  SELECT DISTINCT ON (case_id) case_id, window_start FROM scored
  ORDER BY case_id, score DESC, window_start DESC
)
SELECT c.case_id FROM blacklist_cases c
LEFT JOIN picked p ON p.case_id = c.case_id
LEFT JOIN case_advice a ON a.case_id = c.case_id AND a.window_start = p.window_start
LEFT JOIN case_advice_attempts att ON att.case_id = c.case_id
WHERE c.state = 'open' AND a.case_id IS NULL
ORDER BY att.attempted_at ASC NULLS FIRST, c.case_id`;

async function candidates(db: Db): Promise<string[]> {
  const found = await db.query<{ case_id: string }>(CANDIDATE_SQL);
  return found.rows.map((row) => row.case_id);
}

async function markAttempt(db: Db, caseId: string, at: number): Promise<void> {
  await db.query(
    `INSERT INTO case_advice_attempts (case_id, attempted_at) VALUES ($1, $2)
     ON CONFLICT (case_id) DO UPDATE SET attempted_at = EXCLUDED.attempted_at`,
    [caseId, at],
  );
}

async function alreadyAdvised(db: Db, caseId: string, windowStart: number): Promise<boolean> {
  const found = await db.query(
    "SELECT 1 FROM case_advice WHERE case_id = $1 AND window_start = $2",
    [caseId, windowStart],
  );
  return found.rows.length > 0;
}

async function persist(
  db: Db, model: IntentModel, row: { caseId: string; windowStart: number; sha: string; at: number }, result: Advised,
): Promise<void> {
  const base = { caseId: row.caseId, windowStart: row.windowStart, at: row.at };
  if (result.kind === "busy") {
    await insertCaseAdvice(db, { ...base, advice: busyAdvice(row.sha, row.at), reason: BUSY_REASON });
    return;
  }
  if (result.kind === "timeout") {
    await insertCaseAdvice(db, {
      ...base, advice: failedAdvice("timeout", row.sha, result.latency, row.at), reason: null,
    });
    return;
  }
  await insertCaseAdvice(db, {
    ...base, advice: adviceFromRun(result.run, model, row.sha, row.at), reason: null,
  });
}

async function handleCase(db: Db, opts: AdviceStepOpts, caseId: string): Promise<"used" | "skip"> {
  const at = opts.now();
  await markAttempt(db, caseId, at);
  const built = await buildMonitorCaseSummary(db, caseId);
  if (!built.ok) {
    opts.log.warn({ case_id: caseId, reason: built.reason }, SUMMARY_LOG);
    return "used";
  }
  const windowStart = Date.parse(built.summary.window_start);
  if (await alreadyAdvised(db, caseId, windowStart)) return "used";
  const sha = summarySha256(built.summary);
  const started = Date.now();
  const result = await advise(opts.model, opts.pool, built.summary, started);
  await persist(db, opts.model, { caseId, windowStart, sha, at }, result);
  return "used";
}

async function oneCase(db: Db, opts: AdviceStepOpts, caseId: string): Promise<"used" | "skip"> {
  try {
    return await handleCase(db, opts, caseId);
  } catch {
    opts.log.error({ case_id: caseId }, CASE_FAIL_LOG);
    return "used";
  }
}

async function walk(db: Db, opts: AdviceStepOpts): Promise<void> {
  const ids = await candidates(db);
  let used = 0;
  for (const caseId of ids) {
    if (used >= ADVICE_PER_TICK) return;
    const outcome = await oneCase(db, opts, caseId);
    if (outcome === "used") used += 1;
  }
}

/**
 * 判定 tick 之後的建議步驟。模型呼叫在交易外。
 * 摘要建不起來不寫列、不呼叫模型，只記原因碼與 case_id，並計入本輪名額。
 * 每個案件先記 attempted_at。案件例外只留一句固定日誌，並繼續下一個。
 * 步驟本身的例外另留一句，不含案件內容。
 */
export async function runCaseAdviceStep(db: Db, opts: AdviceStepOpts): Promise<void> {
  try {
    await walk(db, opts);
  } catch {
    opts.log.error({}, FAIL_LOG);
  }
}
