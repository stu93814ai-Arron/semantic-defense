import { createHash } from "node:crypto";
import {
  FLOW_WINDOW_MS, isReservedForIngest, judgeFlows, parseCidr,
  type FlowMetadataEvent, type MonitorCaseSummary,
} from "@semantic-defense/contracts";
import { flowEventsReady, type FlowEventRow } from "@semantic-defense/flow-store/read";
import type { Db } from "./db.js";
import { buildMonitorWindowSummary, summarySha256 } from "./intent/summary.js";
import { loadThresholds } from "./thresholds.js";

/**
 * S6：規則分數落在 [0.30, 成案門檻) 的窗，由模型獨立評估是否開待審。
 * 本檔不匯入自動上榜路徑。候選只讀近 30 分鐘 flow_events，不寫 case_hits。
 */

export const MODEL_PENDING_PER_TICK = 20;
export const MODEL_PENDING_FLOOR = 0.30;
export const MODEL_PENDING_LOOKBACK_MS = 30 * 60_000;

export type ModelPendingCandidate = {
  sensorId: string;
  appId: string;
  srcIp: string;
  hostIp: string;
  windowStart: number;
  ruleScore: number;
  summary: MonitorCaseSummary;
  sha: string;
};

type GroupKey = { sensorId: string; appId: string; srcIp: string; windowStart: number };
type KeyRow = { sensor_id: string; app_id: string; src_ip: string; ts_ms: string | number };

const KEY_SQL = `SELECT sensor_id, app_id, src_ip, ts_ms FROM flow_events
  WHERE received_at >= $1 AND received_at <= $2 AND ts_ms IS NOT NULL`;
const GROUP_SQL = `SELECT * FROM flow_events WHERE sensor_id = $1 AND app_id = $2 AND src_ip = $3
  AND ts_ms >= $4 AND ts_ms < $5`;
const ALLOW_SQL = `SELECT 1 FROM allowlist_entries
  WHERE (expires_at IS NULL OR expires_at > $1) AND $2::inet <<= cidr::inet LIMIT 1`;
const BLOCK_SQL = `SELECT 1 FROM blocklist_entries
  WHERE ip = $1 AND ended_at IS NULL AND revoked_at IS NULL AND expires_at > $2 LIMIT 1`;
const OPEN_SQL = "SELECT 1 FROM blacklist_cases WHERE ip = $1 AND state = 'open' LIMIT 1";
const EVAL_SQL = `SELECT 1 FROM audit_events WHERE action = 'intent.model_eval'
  AND detail->>'window_start' = $1 AND detail->>'summary_sha256' = $2 LIMIT 1`;
const OPENED_SQL = `SELECT 1 FROM audit_events a
  JOIN blacklist_cases c ON c.case_id = (a.detail->>'case_id')::uuid
  WHERE a.action = 'blacklist.model_open' AND c.ip = $1 AND a.detail->>'window_start' = $2 LIMIT 1`;

/** 無案件列時摘要用的決定性 case_id。不含明文以外的額外欄位。 */
export function pendingSummaryId(sensorId: string, appId: string, srcIp: string, windowStart: number): string {
  const hex = createHash("sha256").update(`${sensorId}\n${appId}\n${srcIp}\n${windowStart}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function hostKey(raw: string): string | null {
  const parsed = parseCidr(raw);
  if (!parsed || parsed.prefix !== (parsed.version === 4 ? 32 : 128)) return null;
  if (isReservedForIngest(parsed.address)) return null;
  return `${parsed.address}/${parsed.prefix}`;
}

function windowOf(tsMs: number): number {
  return Math.floor(tsMs / FLOW_WINDOW_MS) * FLOW_WINDOW_MS;
}

function keyId(row: GroupKey): string {
  return JSON.stringify([row.sensorId, row.appId, row.srcIp, row.windowStart]);
}

function toFlow(row: FlowEventRow): FlowMetadataEvent {
  return {
    flow_id: row.flow_id, app_id: row.app_id, ts: row.ts, src_ip: row.src_ip, dst_ip: row.dst_ip,
    src_port: row.src_port, dst_port: row.dst_port, protocol: row.protocol as FlowMetadataEvent["protocol"],
    bytes_in: Number(row.bytes_in), bytes_out: Number(row.bytes_out),
    packets: Number(row.packets), duration_ms: Number(row.duration_ms),
  };
}

function addressOf(hostIp: string): string {
  const cut = hostIp.indexOf("/");
  return cut === -1 ? hostIp : hostIp.slice(0, cut);
}

async function seen(db: Db, sql: string, params: unknown[]): Promise<boolean> {
  return (await db.query(sql, params)).rows.length > 0;
}

async function blockedOut(db: Db, hostIp: string, windowStart: number, now: number): Promise<boolean> {
  if (await seen(db, ALLOW_SQL, [now, addressOf(hostIp)])) return true;
  if (await seen(db, BLOCK_SQL, [hostIp, now])) return true;
  if (await seen(db, OPEN_SQL, [hostIp])) return true;
  return seen(db, OPENED_SQL, [hostIp, new Date(windowStart).toISOString()]);
}

async function recentKeys(db: Db, now: number): Promise<GroupKey[]> {
  const found = await db.query<KeyRow>(KEY_SQL, [now - MODEL_PENDING_LOOKBACK_MS, now]);
  const keys = new Map<string, GroupKey>();
  for (const row of found.rows) {
    const item = {
      sensorId: row.sensor_id, appId: row.app_id, srcIp: row.src_ip, windowStart: windowOf(Number(row.ts_ms)),
    };
    keys.set(keyId(item), item);
  }
  return [...keys.values()];
}

async function scoreGroup(db: Db, key: GroupKey, thresholds: { case: number; auto: number }): Promise<number | null> {
  const rows = (await db.query<FlowEventRow>(GROUP_SQL, [
    key.sensorId, key.appId, key.srcIp, key.windowStart, key.windowStart + FLOW_WINDOW_MS,
  ])).rows;
  const verdict = judgeFlows(rows.map(toFlow), thresholds)[0];
  if (!verdict) return null;
  if (verdict.confidence < MODEL_PENDING_FLOOR || verdict.confidence >= thresholds.case) return null;
  return verdict.confidence;
}

async function summarize(db: Db, key: GroupKey, hostIp: string, ruleScore: number): Promise<ModelPendingCandidate | null> {
  const caseId = pendingSummaryId(key.sensorId, key.appId, key.srcIp, key.windowStart);
  const built = await buildMonitorWindowSummary(db, {
    caseId, ip: hostIp, windowStart: key.windowStart, sensorId: key.sensorId, appId: key.appId,
  });
  if (!built.ok) return null;
  const sha = summarySha256(built.summary);
  const windowIso = new Date(key.windowStart).toISOString();
  if (await seen(db, EVAL_SQL, [windowIso, sha])) return null;
  return {
    sensorId: key.sensorId, appId: key.appId, srcIp: key.srcIp, hostIp,
    windowStart: key.windowStart, ruleScore, summary: built.summary, sha,
  };
}

function byScore(left: ModelPendingCandidate, right: ModelPendingCandidate): number {
  return right.ruleScore - left.ruleScore || right.windowStart - left.windowStart;
}

async function consider(db: Db, key: GroupKey, now: number, thresholds: { case: number; auto: number }): Promise<ModelPendingCandidate | null> {
  const hostIp = hostKey(key.srcIp);
  if (hostIp === null || await blockedOut(db, hostIp, key.windowStart, now)) return null;
  const ruleScore = await scoreGroup(db, key, thresholds);
  if (ruleScore === null) return null;
  return summarize(db, key, hostIp, ruleScore);
}

export { runModelPendingStep } from "./model-pending-run.js";

/** 近 30 分鐘、分數在評估帶內、尚未排除的窗。高分在前，最多 20 筆。不寫 case_hits。 */
export async function listModelPendingCandidates(db: Db, now: number): Promise<ModelPendingCandidate[]> {
  if (!(await flowEventsReady(db))) return [];
  const thresholds = await loadThresholds(db);
  const found: ModelPendingCandidate[] = [];
  for (const key of await recentKeys(db, now)) {
    const row = await consider(db, key, now, thresholds);
    if (row) found.push(row);
  }
  return found.sort(byScore).slice(0, MODEL_PENDING_PER_TICK);
}
