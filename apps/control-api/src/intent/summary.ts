import { createHash } from "node:crypto";
import {
  FLOW_WINDOW_MS, judgeFlows, medianOf, parseMonitorCaseSummary,
  type FlowMetadataEvent, type MonitorCaseSummary,
} from "@semantic-defense/contracts";
import type { Queryable } from "../db.js";
import { isGlobalUnicast } from "../net-scope.js";
import { readCaseWindow, type TlsTallies, type WindowFactRow } from "../tls-window-counts.js";

/**
 * 案件摘要建構器（S3、O5b）。只輸出已通過 parseMonitorCaseSummary 的摘要，或固定失敗。
 * 不寫日誌、不回原始列。
 *
 * 選窗：該案命中裡信心最高的 window_start；同分取較晚者。窗的信心是該窗各列 confidence 的最大，
 * 不用 ontime_confidence。window_end = window_start + FLOW_WINDOW_MS。
 * 命中歸屬：case_hits.src_ip 等於案件 IP，且 first_seen_at ∈ [created_at, resolved_at ?? expires_at)。
 *
 * (sensor, app) 先合併再判定：n 是各組筆數的和，u 是埠的聯集。
 * h、confidence、reasons 來自這批合併後流量的 judgeFlows，與摘要分布共用 medianOf。
 * app_count、sensor_count 仍是組數，不因合併而變成 1。
 * top_dst_ports：count 遞減，同 count 取較小埠；長度 min(u, 5)。
 * port_ranges：0–1023、1024–49151、49152–65535，三段相加等於 n。
 * bytes_out／packets 的 median：奇數取正中；偶數取兩個中間值的平均後無條件進位（契約仍是整數）。
 * src_scope：isGlobalUnicast(案件 IP) 為 public，其餘（含 RFC1918、ULA、CGNAT、198.18/15）為 private。
 * summarySha256：驗證後對鍵排序的 JSON 取 SHA-256 hex；只回雜湊。
 * SNI／憑證只進三個可省略計數（總召 12/2 15:02 裁示）：沒有 SNI 的流比例、相異 SNI 數、相異指紋數。
 * 原文與指紋不進本目錄。沒有流、沒有表，或兩欄不齊時不計算，不產生 NaN／Infinity；省略等於沒有這些欄位。
 */

export type SummaryResult =
  | { ok: true; summary: MonitorCaseSummary }
  | { ok: false; reason: "case_not_found" | "no_window" | "schema_mismatch" };

const CASE_NOT_FOUND: SummaryResult = Object.freeze({ ok: false, reason: "case_not_found" });
const NO_WINDOW: SummaryResult = Object.freeze({ ok: false, reason: "no_window" });
const SCHEMA_MISMATCH: SummaryResult = Object.freeze({ ok: false, reason: "schema_mismatch" });

const HEX = "0123456789abcdef";
const WELL_KNOWN_MAX = 1023;
const REGISTERED_MAX = 49151;
const GROUP_TS_APP = "summary";
const GROUP_SRC = "64.0.113.1";
const STUB_FLOW = "00000000-0000-4000-8000-000000000001";

type Hit = { sensor_id: string; app_id: string; window_start: number; confidence: number };
type CaseRow = {
  case_id: string; ip: string; created_at: string | number;
  expires_at: string | number; resolved_at: string | number | null;
};
type Fact = { app_id: string; sensor_id: string; dst_port: number; bytes_out: number; packets: number; duration_ms: number };
type CountFields = {
  sni_missing_ratio: number;
  sni_distinct_count: number;
  cert_fp_distinct_count: number;
};

function hex(text: string | undefined, size: number): boolean {
  if (text === undefined || text.length !== size) return false;
  return [...text.toLowerCase()].every((ch) => HEX.includes(ch));
}

function isUuid(value: string): boolean {
  const [a, b, c, d, e, extra] = value.split("-");
  if (extra !== undefined) return false;
  return hex(a, 8) && hex(b, 4) && hex(c, 4) && hex(d, 4) && hex(e, 12);
}

function addressOf(caseIp: string): string {
  const [head] = caseIp.split("/");
  return head ?? caseIp;
}

function scopeOf(caseIp: string): "private" | "public" {
  return isGlobalUnicast(caseIp) ? "public" : "private";
}

function upperBound(row: CaseRow): number {
  return Number(row.resolved_at === null ? row.expires_at : row.resolved_at);
}

function maxByWindow(hits: Hit[]): Map<number, number> {
  const best = new Map<number, number>();
  for (const hit of hits) {
    const prev = best.get(hit.window_start);
    if (prev === undefined || hit.confidence > prev) best.set(hit.window_start, hit.confidence);
  }
  return best;
}

function pickWindow(hits: Hit[]): number | null {
  let start: number | null = null;
  let score = Number.NEGATIVE_INFINITY;
  for (const [win, confidence] of maxByWindow(hits)) {
    const laterTie = confidence === score && start !== null && win > start;
    if (start === null || confidence > score || laterTie) {
      start = win;
      score = confidence;
    }
  }
  return start;
}

function pairKey(sensorId: string, appId: string): string {
  return JSON.stringify([sensorId, appId]);
}

function keysFor(hits: Hit[], windowStart: number): Set<string> {
  const keys = new Set<string>();
  for (const hit of hits) {
    if (hit.window_start === windowStart) keys.add(pairKey(hit.sensor_id, hit.app_id));
  }
  return keys;
}

function tally(facts: Fact[]): { well_known: number; registered: number; dynamic: number } {
  const ranges = { well_known: 0, registered: 0, dynamic: 0 };
  for (const fact of facts) {
    if (fact.dst_port <= WELL_KNOWN_MAX) ranges.well_known += 1;
    else if (fact.dst_port <= REGISTERED_MAX) ranges.registered += 1;
    else ranges.dynamic += 1;
  }
  return ranges;
}

function topPorts(facts: Fact[], unique: number): { port: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const fact of facts) counts.set(fact.dst_port, (counts.get(fact.dst_port) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, Math.min(unique, 5))
    .map(([port, count]) => ({ port, count }));
}

function distOf(values: number[]): { min: number; median: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b);
  return { min: sorted.at(0) ?? 0, median: Math.ceil(medianOf(values)), max: sorted.at(-1) ?? 0 };
}

function countFields(t: TlsTallies | null): CountFields | undefined {
  if (t === null || t.rows <= 0 || t.hosts > 10000 || t.certs > 10000) return undefined;
  const ratio = t.missing / t.rows;
  if (!Number.isFinite(ratio)) return undefined;
  return {
    sni_missing_ratio: ratio,
    sni_distinct_count: t.hosts,
    cert_fp_distinct_count: t.certs,
  };
}

function toEvent(fact: Fact, ts: string): FlowMetadataEvent {
  return {
    flow_id: STUB_FLOW, app_id: GROUP_TS_APP, ts, src_ip: GROUP_SRC, dst_ip: GROUP_SRC,
    src_port: 1, dst_port: fact.dst_port, protocol: "tcp", bytes_in: 0,
    bytes_out: fact.bytes_out, packets: fact.packets, duration_ms: fact.duration_ms,
  };
}

function assemble(caseId: string, windowStart: number, facts: Fact[], scope: "private" | "public", tallies: TlsTallies | null): unknown {
  const ts = new Date(windowStart).toISOString();
  const [verdict] = judgeFlows(facts.map((fact) => toEvent(fact, ts)));
  if (!verdict) return null;
  return {
    case_id: caseId, window_start: ts, window_end: new Date(windowStart + FLOW_WINDOW_MS).toISOString(),
    n: verdict.n, u: verdict.u, s: verdict.s, h: verdict.h, confidence: verdict.confidence, reasons: verdict.reasons,
    top_dst_ports: topPorts(facts, verdict.u), port_ranges: tally(facts),
    app_count: new Set(facts.map((fact) => fact.app_id)).size,
    sensor_count: new Set(facts.map((fact) => fact.sensor_id)).size,
    bytes_out: distOf(facts.map((fact) => fact.bytes_out)),
    packets: distOf(facts.map((fact) => fact.packets)),
    src_scope: scope,
    ...countFields(tallies),
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value !== null && typeof value === "object") return objectJson(value as Record<string, unknown>);
  return JSON.stringify(value) ?? "null";
}

function objectJson(value: Record<string, unknown>): string {
  const body = Object.entries(value)
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(",");
  return `{${body}}`;
}

/** 驗證後摘要的決定性序列化雜湊。不合法就丟固定錯誤，不附摘要內容。 */
export function summarySha256(summary: MonitorCaseSummary): string {
  const parsed = parseMonitorCaseSummary(summary);
  if (!parsed.ok) throw new Error("schema_mismatch");
  return createHash("sha256").update(canonicalJson(parsed.value)).digest("hex");
}

function accepted(summary: unknown): SummaryResult {
  const parsed = parseMonitorCaseSummary(summary);
  if (!parsed.ok) return SCHEMA_MISMATCH;
  return { ok: true, summary: parsed.value };
}

async function loadCase(q: Queryable, caseId: string): Promise<CaseRow | null> {
  if (!isUuid(caseId)) return null;
  const found = await q.query<CaseRow>(
    "SELECT case_id, ip, created_at, expires_at, resolved_at FROM blacklist_cases WHERE case_id = $1",
    [caseId],
  );
  return found.rows[0] ?? null;
}

async function loadHits(q: Queryable, row: CaseRow): Promise<Hit[]> {
  const found = await q.query<{ sensor_id: string; app_id: string; window_start: string | number; confidence: number | string }>(
    `SELECT sensor_id, app_id, window_start, confidence FROM case_hits
     WHERE src_ip = $1 AND first_seen_at >= $2 AND first_seen_at < $3
     ORDER BY window_start, sensor_id, app_id`,
    [row.ip, Number(row.created_at), upperBound(row)],
  );
  return found.rows.map((hit) => ({
    sensor_id: hit.sensor_id, app_id: hit.app_id,
    window_start: Number(hit.window_start), confidence: Number(hit.confidence),
  }));
}

function toFact(row: WindowFactRow): Fact {
  return {
    app_id: row.app_id, sensor_id: row.sensor_id, dst_port: Number(row.dst_port),
    bytes_out: Number(row.bytes_out), packets: Number(row.packets), duration_ms: Number(row.duration_ms),
  };
}

async function flowsReady(q: Queryable): Promise<boolean> {
  const found = await q.query<{ ok: boolean }>("SELECT to_regclass('flow_events') IS NOT NULL AS ok");
  return found.rows[0]?.ok === true;
}

async function loadFacts(q: Queryable, caseIp: string, windowStart: number, hits: Hit[]): Promise<{ facts: Fact[]; tallies: TlsTallies | null }> {
  if (!(await flowsReady(q))) return { facts: [], tallies: null };
  const loaded = await readCaseWindow(
    q, addressOf(caseIp), windowStart, windowStart + FLOW_WINDOW_MS, keysFor(hits, windowStart),
  );
  return { facts: loaded.rows.map(toFact), tallies: loaded.tallies };
}

/** 組某案件的監看摘要。找不到案件、沒有命中窗、或結果不合法，都回固定失敗，不附原始資料。 */
export async function buildMonitorCaseSummary(q: Queryable, caseId: string): Promise<SummaryResult> {
  const found = await loadCase(q, caseId);
  if (!found) return CASE_NOT_FOUND;
  const hits = await loadHits(q, found);
  const windowStart = pickWindow(hits);
  if (windowStart === null) return NO_WINDOW;
  const loaded = await loadFacts(q, found.ip, windowStart, hits);
  return accepted(assemble(found.case_id, windowStart, loaded.facts, scopeOf(found.ip), loaded.tallies));
}

export type WindowSummaryInput = {
  caseId: string; ip: string; windowStart: number; sensorId: string; appId: string;
};

/** 尚無案件列時，依指定窗與 (sensor, app) 組摘要。失敗形狀與案件摘要相同，不附原始資料。 */
export async function buildMonitorWindowSummary(q: Queryable, input: WindowSummaryInput): Promise<SummaryResult> {
  if (!(await flowsReady(q))) return SCHEMA_MISMATCH;
  const keys = new Set([pairKey(input.sensorId, input.appId)]);
  const loaded = await readCaseWindow(
    q, addressOf(input.ip), input.windowStart, input.windowStart + FLOW_WINDOW_MS, keys,
  );
  const facts = loaded.rows.map(toFact);
  if (facts.length === 0) return NO_WINDOW;
  return accepted(assemble(input.caseId, input.windowStart, facts, scopeOf(input.ip), loaded.tallies));
}
