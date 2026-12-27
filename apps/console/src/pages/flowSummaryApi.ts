import { apiGet } from "../api";

export const FLOW_SUMMARY_ERROR = "鏡像流量狀態無法取得";

export type FlowSummary = {
  received: number;
  last_received_at: string | null;
};

export type FlowSummaryResult =
  | { status: "ok"; value: FlowSummary }
  | { status: "err"; message: string };

function isSummary(data: unknown): data is FlowSummary {
  if (!data || typeof data !== "object") return false;
  const row = data as { received?: unknown; last_received_at?: unknown };
  if (typeof row.received !== "number" || !Number.isFinite(row.received) || row.received < 0) {
    return false;
  }
  return row.last_received_at === null || typeof row.last_received_at === "string";
}

export function classifyFlowSummary(status: number, data: unknown): FlowSummaryResult {
  if (status !== 200 || !isSummary(data)) return { status: "err", message: FLOW_SUMMARY_ERROR };
  return { status: "ok", value: data };
}

export async function fetchFlowSummary(): Promise<FlowSummaryResult> {
  try {
    const r = await apiGet<unknown>("/api/flows/summary");
    return classifyFlowSummary(r.status, r.data);
  } catch {
    return { status: "err", message: FLOW_SUMMARY_ERROR };
  }
}
