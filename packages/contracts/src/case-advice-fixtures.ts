/** 供 console 匯入的建議回應假資料。只有 A 組維護。每筆都過 CaseAdviceResponseSchema。 */

const SHA = "0123456789abcdef".repeat(4);
const AT = "2026-12-02T06:00:00Z";
const THRESHOLDS = Object.freeze({ case: 0.5, auto: 0.9 });
const MODEL = Object.freeze({ id: "fake-intent", version: "0", kind: "fake" as const });
const FULL = Object.freeze([
  "觀測到連接埠掃描",
  "短時間連向多個連接埠",
  "節奏不像一般瀏覽",
  "建議先列入觀察",
]);

interface Fixture {
  status: "ok" | "timeout" | "invalid" | "unavailable";
  error_code: "timeout" | "invalid" | "unavailable" | null;
  model: { readonly id: string; readonly version: string; readonly kind: "fake" } | null;
  summary_sha256: string;
  latency_ms: number;
  created_at: string;
  model_score: number | null;
  intent_class: string | null;
  recommend_list: boolean | null;
  suggested_ttl_hours: number | null;
  explanation: readonly string[] | null;
  rule_score: number;
  thresholds: { readonly case: number; readonly auto: number };
}

function ok(over: Partial<Fixture>): Fixture {
  return {
    status: "ok",
    error_code: null,
    model: MODEL,
    summary_sha256: SHA,
    latency_ms: 12,
    created_at: AT,
    model_score: 0.62,
    intent_class: "port_scan",
    recommend_list: true,
    suggested_ttl_hours: 12,
    explanation: FULL,
    rule_score: 0.42,
    thresholds: THRESHOLDS,
    ...over,
  };
}

function failed(status: "timeout" | "invalid" | "unavailable"): Fixture {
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
    rule_score: 0.42,
    thresholds: THRESHOLDS,
  };
}

export const CASE_ADVICE_FIXTURES = Object.freeze({
  okFakeFull: Object.freeze(ok({})),
  okExplanationNull: Object.freeze(ok({ explanation: null, intent_class: "unknown", suggested_ttl_hours: 8 })),
  okTtlNull: Object.freeze(ok({
    intent_class: "benign",
    recommend_list: false,
    suggested_ttl_hours: null,
    explanation: Object.freeze(["這筆比較像正常連線"]),
    model_score: 0.2,
  })),
  timeout: Object.freeze(failed("timeout")),
  invalid: Object.freeze(failed("invalid")),
  unavailable: Object.freeze(failed("unavailable")),
});
