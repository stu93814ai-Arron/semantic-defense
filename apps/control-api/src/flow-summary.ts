/**
 * 已接收鏡像流量摘要（只讀）。只回筆數與最近接收時間，不含 IP、埠或 TLS 欄。
 * flow_events 尚未由 sensor-ingest 建立時視為 0 筆。
 */
import type { FastifyInstance } from "fastify";
import { flowEventsReady } from "@semantic-defense/flow-store/read";
import { DUTY_ROLES } from "./auth.js";
import type { Db } from "./db.js";

export type FlowSummary = { received: number; last_received_at: string | null };

const EMPTY: FlowSummary = { received: 0, last_received_at: null };

export async function readFlowSummary(db: Db): Promise<FlowSummary> {
  if (!(await flowEventsReady(db))) return EMPTY;
  const r = await db.query<{ n: string; last: string | null }>(
    "SELECT count(*)::text AS n, max(received_at)::text AS last FROM flow_events",
  );
  const row = r.rows[0];
  const received = Number(row?.n ?? 0);
  if (!Number.isFinite(received) || received <= 0 || row?.last == null) return EMPTY;
  return { received, last_received_at: new Date(Number(row.last)).toISOString() };
}

export function registerFlowSummaryRoute(app: FastifyInstance, db: Db): void {
  app.get("/api/flows/summary", { config: { roles: DUTY_ROLES } }, async () => readFlowSummary(db));
}
