import type { CaseFactsResponse } from "@semantic-defense/contracts/browser";

export const CASE_FACTS_ID = "11111111-1111-4111-8111-111111111111";

/** 完整 5 分鐘窗內連線事實（同日台北時間、多筆連線含間隔）。 */
export function fullCaseFacts(overrides: Partial<CaseFactsResponse> = {}): CaseFactsResponse {
  return {
    case_id: CASE_FACTS_ID,
    src_ip: "203.0.113.42",
    window_start: "2026-12-26T02:00:00Z",
    window_end: "2026-12-26T02:05:00Z",
    flow_count: 1234,
    packet_count: 56789,
    bytes_out: 1536,
    bytes_in: 2_621_440,
    dst_ips: ["198.51.100.1", "198.51.100.2", "2001:db8::1"],
    dst_ports: [80, 443],
    distinct_dst_ips: 3,
    distinct_dst_ports: 2,
    distinct_apps: 4,
    interval_median_ms: 420,
    interval_min_ms: 15,
    interval_max_ms: 1250,
    ...overrides,
  };
}

/** 僅回傳 { case_id, src_ip }（無窗內流量紀錄）。 */
export function noWindowCaseFacts(caseId = CASE_FACTS_ID, srcIp = "203.0.113.99"): CaseFactsResponse {
  return { case_id: caseId, src_ip: srcIp };
}

/** 單筆連線（flow_count = 1，無 interval_* 欄位）。 */
export function singleFlowCaseFacts(): CaseFactsResponse {
  return {
    case_id: CASE_FACTS_ID,
    src_ip: "198.51.100.77",
    window_start: "2026-12-26T15:58:00Z",
    window_end: "2026-12-26T16:03:00Z",
    flow_count: 1,
    packet_count: 12,
    bytes_out: 512,
    bytes_in: 0,
    dst_ips: ["10.0.0.1"],
    dst_ports: [443],
    distinct_dst_ips: 1,
    distinct_dst_ports: 1,
    distinct_apps: 1,
  };
}

/** 截斷清單（50 筆上限，distinct 總數大於 50）。 */
export function truncatedCaseFacts(): CaseFactsResponse {
  const dst_ips = Array.from({ length: 50 }, (_, i) => `10.1.0.${i + 1}`);
  const dst_ports = Array.from({ length: 50 }, (_, i) => 1000 + i);
  return {
    ...fullCaseFacts(),
    dst_ips,
    dst_ports,
    distinct_dst_ips: 73,
    distinct_dst_ports: 64,
    distinct_apps: 9,
  };
}
