/**
 * 暫用假資料（O2 契約由 A 組 S1 落地前）：只供 console 測試使用，不當示範資料顯示，也不放進 packages/contracts。
 * 欄位名依 O2；內容為中性字串。S1 合併後改用 packages/contracts 的 fixtures。
 */
type Rec = Record<string, unknown>;

export const MODEL_FIXTURE = { id: "model-id-fixture", version: "1.0", kind: "fake" } as const;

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

/** status=ok 的回應；adviceOver／rootOver 可覆寫各層欄位。 */
export function responseFixture(rootOver: Rec = {}, adviceOver: Rec = {}, outputOver: Rec = {}): Rec {
  return {
    rule_score: 0.87,
    advice: { status: "ok", model: { ...MODEL_FIXTURE }, output: outputFixture(outputOver), ...adviceOver },
    ...rootOver,
  };
}

/** 非 ok 狀態：output 必為 null，model 仍有（伺服端蓋章）。 */
export function nonOkFixture(status: "timeout" | "invalid" | "unavailable"): Rec {
  return responseFixture({}, { status, output: null });
}
