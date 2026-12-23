/**
 * 暫用假資料：只供 console 測試使用，不當示範資料顯示。
 * 欄位名對齊 GET /api/cases/:caseId/advice 的扁平契約；內容為中性字串。
 */
type Rec = Record<string, unknown>;

export const MODEL_FIXTURE = { id: "model-id-fixture", version: "1.0", kind: "fake" } as const;

const SHA = "ab".repeat(32);
const AT = "2026-12-02T06:00:00Z";
const THRESHOLDS = { case: 0.5, auto: 0.9 };

export function outputFixture(patch: Rec = {}): Rec {
  return {
    model_score: 0.64,
    intent_class: "port_scan",
    recommend_list: true,
    suggested_ttl_hours: 12,
    explanation: ["explanation-one-fixture", "explanation-two-fixture"],
    ...patch,
  };
}

/** status=ok 的扁平回應；fieldOver／outputOver 可覆寫欄位。rootOver 覆寫最外層。 */
export function responseFixture(rootOver: Rec = {}, fieldOver: Rec = {}, outputOver: Rec = {}): Rec {
  return {
    status: "ok",
    error_code: null,
    model: { ...MODEL_FIXTURE },
    summary_sha256: SHA,
    latency_ms: 12,
    created_at: AT,
    ...outputFixture(),
    rule_score: 0.87,
    thresholds: THRESHOLDS,
    ...fieldOver,
    ...outputOver,
    ...rootOver,
  };
}

/** 非 ok 狀態：契約要求模型與輸出欄位皆為 null。 */
export function nonOkFixture(status: "timeout" | "invalid" | "unavailable"): Rec {
  return {
    status,
    error_code: status,
    model: null,
    summary_sha256: SHA,
    latency_ms: status === "timeout" ? 4000 : 3,
    created_at: AT,
    model_score: null,
    intent_class: null,
    recommend_list: null,
    suggested_ttl_hours: null,
    explanation: null,
    rule_score: 0.87,
    thresholds: THRESHOLDS,
  };
}
