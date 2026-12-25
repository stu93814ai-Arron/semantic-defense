import { CASE_SOURCE_MAX_ITEMS, FLOW_WINDOW_MS, type CaseSourceResponse } from "@semantic-defense/contracts";
import type { Queryable } from "./db.js";

/**
 * 讀案件窗內的 tls_sni／tls_server_cert_sha256（總召 2026-12-25 15:15 裁示）。
 * 視窗與命中鍵比照摘要：信心最高的 window_start，同分取較晚；只取該窗命中的 (sensor_id, app_id)。
 * src_ip 用 sd_flow_src_inet 比對。已結案仍依 case_id 查。
 * NULL 與空字串丟棄；去重後字典序排序，超過上限取前 50 筆。沒有值的鍵不出現。
 * 兩欄不齊或沒有 flow_events 表時兩鍵都省略。不寫日誌。
 */

const SNI_COL = "tls_sni";
const CERT_COL = "tls_server_cert_sha256";

type CaseRow = {
  case_id: string; ip: string; created_at: string | number;
  expires_at: string | number; resolved_at: string | number | null;
};
type HitRow = { sensor_id: string; app_id: string; window_start: string | number; confidence: number | string };
type TlsRow = { sensor_id: string; app_id: string; host?: string | null; fp?: string | null };

function pairKey(sensorId: string, appId: string): string {
  return JSON.stringify([sensorId, appId]);
}

function hostOf(ip: string): string {
  const cut = ip.indexOf("/");
  return cut === -1 ? ip : ip.slice(0, cut);
}

function until(row: CaseRow): number {
  return Number(row.resolved_at === null ? row.expires_at : row.resolved_at);
}

function chosenWindow(hits: HitRow[]): number | null {
  const best = new Map<number, number>();
  for (const hit of hits) {
    const start = Number(hit.window_start);
    const score = Number(hit.confidence);
    const prev = best.get(start);
    if (prev === undefined || score > prev) best.set(start, score);
  }
  let start: number | null = null;
  let score = Number.NEGATIVE_INFINITY;
  for (const [win, confidence] of best) {
    if (start === null || confidence > score || (confidence === score && win > start)) {
      start = win;
      score = confidence;
    }
  }
  return start;
}

function keysOf(hits: HitRow[], windowStart: number): Set<string> {
  const keys = new Set<string>();
  for (const hit of hits) {
    if (Number(hit.window_start) === windowStart) keys.add(pairKey(hit.sensor_id, hit.app_id));
  }
  return keys;
}

function take(values: Iterable<string>): string[] | undefined {
  const sorted = [...new Set(values)].sort();
  if (sorted.length === 0) return undefined;
  return sorted.slice(0, CASE_SOURCE_MAX_ITEMS);
}

function collect(rows: TlsRow[], keys: ReadonlySet<string>): { hosts: string[]; certs: string[] } {
  const hosts: string[] = [];
  const certs: string[] = [];
  for (const row of rows) {
    if (!keys.has(pairKey(row.sensor_id, row.app_id))) continue;
    if (typeof row.host === "string" && row.host.length > 0) hosts.push(row.host);
    if (typeof row.fp === "string" && row.fp.length > 0) certs.push(row.fp);
  }
  return { hosts, certs };
}

async function columnsReady(q: Queryable): Promise<boolean> {
  const found = await q.query<{ n: string | number }>(
    `SELECT COUNT(*) AS n FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'flow_events'
       AND column_name IN ($1, $2)`,
    [SNI_COL, CERT_COL],
  );
  return Number(found.rows[0]?.n ?? 0) === 2;
}

async function tableReady(q: Queryable): Promise<boolean> {
  const found = await q.query<{ ok: boolean }>("SELECT to_regclass('flow_events') IS NOT NULL AS ok");
  return found.rows[0]?.ok === true;
}

function windowSql(withTls: boolean): string {
  const tls = withTls ? `, ${SNI_COL} AS host, ${CERT_COL} AS fp` : "";
  return `SELECT sensor_id, app_id${tls}
    FROM flow_events WHERE ts_ms >= $1 AND ts_ms < $2
      AND sd_flow_src_inet(src_ip) = sd_flow_src_inet($3)`;
}

async function loadCase(q: Queryable, caseId: string): Promise<CaseRow | null> {
  const found = await q.query<CaseRow>(
    "SELECT case_id, ip, created_at, expires_at, resolved_at FROM blacklist_cases WHERE case_id = $1",
    [caseId],
  );
  return found.rows[0] ?? null;
}

async function loadHits(q: Queryable, row: CaseRow): Promise<HitRow[]> {
  const found = await q.query<HitRow>(
    `SELECT sensor_id, app_id, window_start, confidence FROM case_hits
     WHERE src_ip = $1 AND first_seen_at >= $2 AND first_seen_at < $3`,
    [row.ip, Number(row.created_at), until(row)],
  );
  return found.rows;
}

function bodyOf(caseId: string, hosts: string[], certs: string[]): CaseSourceResponse {
  const body: CaseSourceResponse = { case_id: caseId };
  const tls_sni = take(hosts);
  const tls_server_cert_sha256 = take(certs);
  if (tls_sni) body.tls_sni = tls_sni;
  if (tls_server_cert_sha256) body.tls_server_cert_sha256 = tls_server_cert_sha256;
  return body;
}

/** 找不到案件回 null。其餘一律回可省略 TLS 鍵的本文，不回 null 欄位。 */
export async function readCaseSource(q: Queryable, caseId: string): Promise<CaseSourceResponse | null> {
  const found = await loadCase(q, caseId);
  if (!found) return null;
  const hits = await loadHits(q, found);
  const windowStart = chosenWindow(hits);
  if (windowStart === null || !(await tableReady(q))) return { case_id: found.case_id };
  const ready = await columnsReady(q);
  const rows = await q.query<TlsRow>(windowSql(ready), [windowStart, windowStart + FLOW_WINDOW_MS, hostOf(found.ip)]);
  if (!ready) return { case_id: found.case_id };
  const got = collect(rows.rows, keysOf(hits, windowStart));
  return bodyOf(found.case_id, got.hosts, got.certs);
}
