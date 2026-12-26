import {
  CASE_FACTS_MAX_ITEMS, FLOW_WINDOW_MS, medianOf, type CaseFactsResponse,
} from "@semantic-defense/contracts";
import {
  chosenWindow, hostOf, keysOf, loadCase, loadHits, pairKey, tableReady,
} from "./case-window.js";
import type { Queryable } from "./db.js";

/**
 * 讀案件窗內連線事實（軟體大總召 2026-12-26 12:35，ask-jntz3a）。
 * 視窗與命中鍵比照來源資訊。只讀流量統計欄，不讀 TLS 欄。
 * 沒有表、沒有窗或沒有命中流時只回 case_id 與 src_ip。間隔只在流數 ≥ 2 時出現。
 */

type FactRow = {
  sensor_id: string; app_id: string; dst_ip: string; dst_port: number | string;
  bytes_in: number | string; bytes_out: number | string; packets: number | string; ts_ms: number | string;
};

const FACT_SQL = `SELECT sensor_id, app_id, dst_ip, dst_port, bytes_in, bytes_out, packets, ts_ms
  FROM flow_events WHERE ts_ms >= $1 AND ts_ms < $2
    AND sd_flow_src_inet(src_ip) = sd_flow_src_inet($3)`;

function n(value: number | string): number {
  return Number(value);
}

function matched(rows: FactRow[], keys: ReadonlySet<string>): FactRow[] {
  return rows.filter((row) => keys.has(pairKey(row.sensor_id, row.app_id)));
}

function capIps(values: Iterable<string>): string[] {
  return [...new Set(values)].sort().slice(0, CASE_FACTS_MAX_ITEMS);
}

function capPorts(values: Iterable<number>): number[] {
  return [...new Set(values)].sort((a, b) => a - b).slice(0, CASE_FACTS_MAX_ITEMS);
}

function gapsOf(times: number[]): Pick<CaseFactsResponse, "interval_median_ms" | "interval_min_ms" | "interval_max_ms"> | undefined {
  if (times.length < 2) return undefined;
  const sorted = [...times].sort((a, b) => a - b);
  const diffs = sorted.slice(1).map((ts, i) => ts - (sorted.at(i) ?? 0));
  const ordered = [...diffs].sort((a, b) => a - b);
  return {
    interval_median_ms: Math.round(medianOf(diffs)),
    interval_min_ms: ordered.at(0) ?? 0,
    interval_max_ms: ordered.at(-1) ?? 0,
  };
}

function statsOf(rows: FactRow[], windowStart: number): Omit<CaseFactsResponse, "case_id" | "src_ip"> {
  const ips = rows.map((row) => row.dst_ip);
  const ports = rows.map((row) => n(row.dst_port));
  const body: Omit<CaseFactsResponse, "case_id" | "src_ip"> = {
    window_start: new Date(windowStart).toISOString(),
    window_end: new Date(windowStart + FLOW_WINDOW_MS).toISOString(),
    flow_count: rows.length,
    packet_count: rows.reduce((sum, row) => sum + n(row.packets), 0),
    bytes_out: rows.reduce((sum, row) => sum + n(row.bytes_out), 0),
    bytes_in: rows.reduce((sum, row) => sum + n(row.bytes_in), 0),
    dst_ips: capIps(ips),
    dst_ports: capPorts(ports),
    distinct_dst_ips: new Set(ips).size,
    distinct_dst_ports: new Set(ports).size,
    distinct_apps: new Set(rows.map((row) => row.app_id)).size,
  };
  const gaps = gapsOf(rows.map((row) => n(row.ts_ms)));
  return gaps ? { ...body, ...gaps } : body;
}

/** 找不到案件回 null。沒有窗內流時只回 case_id 與 src_ip。 */
export async function readCaseFacts(q: Queryable, caseId: string): Promise<CaseFactsResponse | null> {
  const found = await loadCase(q, caseId);
  if (!found) return null;
  const src_ip = hostOf(found.ip);
  const base: CaseFactsResponse = { case_id: found.case_id, src_ip };
  const hits = await loadHits(q, found);
  const windowStart = chosenWindow(hits);
  if (windowStart === null || !(await tableReady(q))) return base;
  const rows = await q.query<FactRow>(FACT_SQL, [windowStart, windowStart + FLOW_WINDOW_MS, src_ip]);
  const got = matched(rows.rows, keysOf(hits, windowStart));
  if (got.length === 0) return base;
  return { ...base, ...statsOf(got, windowStart) };
}
