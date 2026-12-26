import { z } from "zod";
import { FLOW_WINDOW_MS } from "./flow-verdict.js";
import { SingleIp } from "./primitives.js";

/**
 * 案件連線事實（軟體大總召 2026-12-26 12:35，ask-jntz3a）。
 * operator 專用。窗內統計可省略；沒有資料時鍵不出現（不回 null）。
 * dst_ips／dst_ports 去重後排序，1–CASE_FACTS_MAX_ITEMS 筆。不含 TLS 欄。
 */
export const CASE_FACTS_PATH = "/api/cases/:caseId/facts" as const;
export const CASE_FACTS_MAX_ITEMS = 50;

const IsoUtc = z.iso.datetime();
const NonNeg = z.number().int().min(0);
const Pos = z.number().int().min(1);
const DstPort = z.number().int().min(0).max(65535);

const CORE = [
  "window_start", "window_end", "flow_count", "packet_count", "bytes_out", "bytes_in",
  "dst_ips", "dst_ports", "distinct_dst_ips", "distinct_dst_ports", "distinct_apps",
] as const;
const GAPS = ["interval_median_ms", "interval_min_ms", "interval_max_ms"] as const;

export const CaseFactsResponseSchema = z.strictObject({
  case_id: z.uuid(),
  src_ip: SingleIp,
  window_start: IsoUtc.optional(),
  window_end: IsoUtc.optional(),
  flow_count: Pos.optional(),
  packet_count: NonNeg.optional(),
  bytes_out: NonNeg.optional(),
  bytes_in: NonNeg.optional(),
  dst_ips: z.array(SingleIp).min(1).max(CASE_FACTS_MAX_ITEMS).optional(),
  dst_ports: z.array(DstPort).min(1).max(CASE_FACTS_MAX_ITEMS).optional(),
  distinct_dst_ips: Pos.optional(),
  distinct_dst_ports: Pos.optional(),
  distinct_apps: Pos.optional(),
  interval_median_ms: NonNeg.optional(),
  interval_min_ms: NonNeg.optional(),
  interval_max_ms: NonNeg.optional(),
}).superRefine(checkFacts);
export type CaseFactsResponse = z.infer<typeof CaseFactsResponseSchema>;

type Facts = z.infer<typeof CaseFactsResponseSchema>;

function filled(v: Facts, keys: readonly string[]): number {
  return keys.filter((key) => v[key as keyof Facts] !== undefined).length;
}

function issue(ctx: z.RefinementCtx, message: string): void {
  ctx.addIssue({ code: "custom", message });
}

function windowOk(v: Facts): boolean {
  return Date.parse(v.window_end!) - Date.parse(v.window_start!) === FLOW_WINDOW_MS;
}

function gapsOk(v: Facts): boolean {
  const n = filled(v, GAPS);
  if ((v.flow_count ?? 0) < 2) return n === 0;
  if (n !== GAPS.length) return false;
  return v.interval_min_ms! <= v.interval_median_ms! && v.interval_median_ms! <= v.interval_max_ms!;
}

function capsOk(v: Facts): boolean {
  const ips = v.dst_ips!;
  const ports = v.dst_ports!;
  if (ips.length !== Math.min(v.distinct_dst_ips!, CASE_FACTS_MAX_ITEMS)) return false;
  return ports.length === Math.min(v.distinct_dst_ports!, CASE_FACTS_MAX_ITEMS);
}

function checkFacts(v: Facts, ctx: z.RefinementCtx): void {
  const core = filled(v, CORE);
  if (core === 0) {
    if (filled(v, GAPS) !== 0) issue(ctx, "interval_without_window");
    return;
  }
  if (core !== CORE.length) return issue(ctx, "facts_incomplete");
  if (!windowOk(v)) issue(ctx, "window_5m");
  if (!gapsOk(v)) issue(ctx, "interval_bounds");
  if (!capsOk(v)) issue(ctx, "dst_cap");
}
