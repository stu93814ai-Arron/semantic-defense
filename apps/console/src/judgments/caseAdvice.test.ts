import { describe, expect, it } from "vitest";
import { INTENT_CLASSES, INTENT_LABELS, parseCaseAdvice } from "./caseAdvice";
import { MODEL_FIXTURE, nonOkFixture, responseFixture } from "./caseAdvice.fixture";

describe("parseCaseAdvice：O2 欄位對應（唯一處）", () => {
  it("ok：規則分數與模型分數分開保存，不合併", () => {
    expect(parseCaseAdvice(responseFixture())).toEqual({
      ruleScore: 0.87,
      status: "ok",
      model: MODEL_FIXTURE,
      output: {
        modelScore: 0.64,
        intentClass: "port_scan",
        recommendList: true,
        ttlHours: 12,
        explanation: ["explanation-one-fixture", "explanation-two-fixture"],
      },
    });
  });

  it("explanation 與 suggested_ttl_hours 可為 null（不建議列入時期限必為 null）", () => {
    const r = parseCaseAdvice(responseFixture({}, {}, { explanation: null, recommend_list: false, suggested_ttl_hours: null }));
    expect(r?.output).toMatchObject({ explanation: null, ttlHours: null, recommendList: false });
  });

  it.each(["timeout", "invalid", "unavailable"] as const)("%s：只留規則分數與模型標記，沒有 output", (status) => {
    const r = parseCaseAdvice(nonOkFixture(status));
    expect(r).toEqual({ ruleScore: 0.87, status, model: MODEL_FIXTURE });
  });

  it.each(["disabled", "pending"])("%s：沒有模型也可，只留規則分數", (status) => {
    expect(parseCaseAdvice({ rule_score: 0.2, advice: { status } })).toEqual({ ruleScore: 0.2, status });
  });

  it.each([
    ["非物件", "text"],
    ["null", null],
    ["陣列", []],
    ["缺規則分數", { advice: { status: "disabled" } }],
    ["規則分數超出 0–1", responseFixture({ rule_score: 1.2 })],
    ["規則分數 NaN", responseFixture({ rule_score: Number.NaN })],
  ])("沒有可用的規則分數就不採用：%s", (_n, input) => {
    expect(parseCaseAdvice(input)).toBeNull();
  });

  it.each([
    ["缺 advice", { rule_score: 0.5 }],
    ["未知狀態", responseFixture({}, { status: "weird" })],
    ["ok 但缺 model", responseFixture({}, { model: undefined })],
    ["model.kind 未知", responseFixture({}, { model: { ...MODEL_FIXTURE, kind: "other" } })],
    ["ok 但 output 為 null", responseFixture({}, { output: null })],
    ["模型分數 > 1", responseFixture({}, {}, { model_score: 1.5 })],
    ["意圖分類不在封閉集合", responseFixture({}, {}, { intent_class: "ransomware" })],
    ["recommend_list 非布林", responseFixture({}, {}, { recommend_list: "yes" })],
    ["建議 true 但期限 null", responseFixture({}, {}, { suggested_ttl_hours: null })],
    ["建議 false 但有期限", responseFixture({}, {}, { recommend_list: false, suggested_ttl_hours: 3 })],
    ["期限超出 1–24", responseFixture({}, {}, { suggested_ttl_hours: 25 })],
    ["期限非整數", responseFixture({}, {}, { suggested_ttl_hours: 1.5 })],
    ["benign 卻建議列入", responseFixture({}, {}, { intent_class: "benign" })],
    ["說明為空陣列", responseFixture({}, {}, { explanation: [] })],
    ["說明超過 4 條", responseFixture({}, {}, { explanation: ["a", "b", "c", "d", "e"] })],
    ["說明單條超過 120 字", responseFixture({}, {}, { explanation: ["x".repeat(121)] })],
    ["說明含非字串", responseFixture({}, {}, { explanation: ["a", 3] })],
  ])("建議畸形整份作廢，只留規則分數（fail-closed）：%s", (_n, input) => {
    const r = parseCaseAdvice(input);
    expect(r?.ruleScore).toBe((input as { rule_score?: number }).rule_score);
    expect(r?.status).toBe("invalid");
    expect(r?.output).toBeUndefined();
  });

  it("每個封閉集合的意圖分類都有顯示名稱", () => {
    expect(Object.keys(INTENT_LABELS).sort()).toEqual([...INTENT_CLASSES].sort());
    expect(Object.values(INTENT_LABELS).every((l) => l.length > 0)).toBe(true);
  });

  it("不從分數推導任何建議：輸出沒有 recommendList 時不補值", () => {
    const r = parseCaseAdvice(responseFixture({}, {}, { recommend_list: undefined, model_score: 0.99 }));
    expect(r?.output).toBeUndefined();
  });

});

describe("parseCaseAdvice：建議作廢時仍保留合法 model", () => {
  it("建議作廢但 model 本身合法時仍保留 model（含 kind=fake）", () => {
    const r = parseCaseAdvice(responseFixture({}, {}, { model_score: 3 }));
    expect(r).toEqual({ ruleScore: 0.87, status: "invalid", model: MODEL_FIXTURE });
    expect(r?.model?.kind).toBe("fake");
    expect(r?.output).toBeUndefined();
  });

  it("建議作廢且 model 畸形時不保留 model", () => {
    const r = parseCaseAdvice(responseFixture({}, { model: { ...MODEL_FIXTURE, kind: "other" } }, { model_score: 3 }));
    expect(r).toEqual({ ruleScore: 0.87, status: "invalid" });
  });
});
