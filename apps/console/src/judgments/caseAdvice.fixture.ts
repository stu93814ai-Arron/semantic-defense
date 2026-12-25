import { CASE_ADVICE_FIXTURES } from "@semantic-defense/contracts/browser";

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

function failedBody(status: "timeout" | "invalid" | "unavailable") {
  if (status === "timeout") return CASE_ADVICE_FIXTURES.timeout;
  if (status === "invalid") return CASE_ADVICE_FIXTURES.invalid;
  return CASE_ADVICE_FIXTURES.unavailable;
}

/** 非 ok 狀態：契約要求模型與輸出欄位皆為 null。規則分數沿用 console 測試的 0.87。 */
export function nonOkFixture(status: "timeout" | "invalid" | "unavailable"): Rec {
  return { ...failedBody(status), rule_score: 0.87 };
}
