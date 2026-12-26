import type { Queryable } from "./db.js";

/**
 * 案件窗與命中鍵（只讀）。信心最高的 window_start，同分取較晚。
 * 命中歸屬：case_hits.src_ip 等於案件 IP，且 first_seen_at ∈ [created_at, resolved_at ?? expires_at)。
 * 已結案仍依 case_id 查。不寫日誌。
 */

export type CaseRow = {
  case_id: string; ip: string; created_at: string | number;
  expires_at: string | number; resolved_at: string | number | null;
};
export type HitRow = { sensor_id: string; app_id: string; window_start: string | number; confidence: number | string };

export function pairKey(sensorId: string, appId: string): string {
  return JSON.stringify([sensorId, appId]);
}

export function hostOf(ip: string): string {
  const cut = ip.indexOf("/");
  return cut === -1 ? ip : ip.slice(0, cut);
}

function until(row: CaseRow): number {
  return Number(row.resolved_at === null ? row.expires_at : row.resolved_at);
}

export function chosenWindow(hits: HitRow[]): number | null {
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

export function keysOf(hits: HitRow[], windowStart: number): Set<string> {
  const keys = new Set<string>();
  for (const hit of hits) {
    if (Number(hit.window_start) === windowStart) keys.add(pairKey(hit.sensor_id, hit.app_id));
  }
  return keys;
}

export async function tableReady(q: Queryable): Promise<boolean> {
  const found = await q.query<{ ok: boolean }>("SELECT to_regclass('flow_events') IS NOT NULL AS ok");
  return found.rows[0]?.ok === true;
}

export async function loadCase(q: Queryable, caseId: string): Promise<CaseRow | null> {
  const found = await q.query<CaseRow>(
    "SELECT case_id, ip, created_at, expires_at, resolved_at FROM blacklist_cases WHERE case_id = $1",
    [caseId],
  );
  return found.rows[0] ?? null;
}

export async function loadHits(q: Queryable, row: CaseRow): Promise<HitRow[]> {
  const found = await q.query<HitRow>(
    `SELECT sensor_id, app_id, window_start, confidence FROM case_hits
     WHERE src_ip = $1 AND first_seen_at >= $2 AND first_seen_at < $3`,
    [row.ip, Number(row.created_at), until(row)],
  );
  return found.rows;
}
