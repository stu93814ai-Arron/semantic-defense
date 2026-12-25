import { describe, expect, it } from "vitest";
import { INTENT_CLASSES, INTENT_LABELS } from "../judgments/caseAdvice";
import type { PendingCandidate } from "./types";
import {
  explanationLines,
  formatAiStatus,
  hasAiAdvice,
  intentLabel,
  validIntent,
  validModelScore,
} from "./pendingAdvice";

const BASE: PendingCandidate = {
  ip: "203.0.113.10/32",
  confidence: 0.72,
  case_id: "11111111-1111-4111-8111-111111111111",
  created_at: "2026-12-25T08:00:00Z",
  hit_count: 3,
  last_hit_at: "2026-12-25T08:05:00Z",
};

describe("pendingAdvice：待審佇列 AI 建議資料輔助", () => {
  it("intentLabel 重用 INTENT_LABELS 對應 6 類手法，未知值原樣回傳且不受原型鍵影響", () => {
    expect(Object.keys(INTENT_LABELS).sort()).toEqual([...INTENT_CLASSES].sort());
    for (const [cls, label] of Object.entries(INTENT_LABELS)) {
      expect(intentLabel(cls)).toBe(label);
    }
    expect(intentLabel("custom_probe")).toBe("custom_probe");
    expect(intentLabel("toString")).toBe("toString");
    expect(intentLabel("constructor")).toBe("constructor");
  });

  it("validIntent 只接受非空字串", () => {
    expect(validIntent("port_scan")).toBe("port_scan");
    expect(validIntent("")).toBeUndefined();
    expect(validIntent("   ")).toBeUndefined();
    expect(validIntent(null)).toBeUndefined();
    expect(validIntent(123)).toBeUndefined();
  });

  it("validModelScore 僅接受 [0, 1] 有限數值，其餘 fail-closed 回 undefined", () => {
    expect(validModelScore(0)).toBe(0);
    expect(validModelScore(0.83)).toBe(0.83);
    expect(validModelScore(1)).toBe(1);
    for (const bad of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, undefined, "0.5"]) {
      expect(validModelScore(bad)).toBeUndefined();
    }
  });

  it("explanationLines 只保留非空字串陣列項目", () => {
    expect(explanationLines(["短時間掃描多埠", "來源重複連線"])).toEqual(["短時間掃描多埠", "來源重複連線"]);
    expect(explanationLines([])).toEqual([]);
    expect(explanationLines(undefined)).toEqual([]);
    expect(explanationLines(null as unknown as string[])).toEqual([]);
    expect(explanationLines(["有效", "", 42 as unknown as string])).toEqual(["有效"]);
  });

  it("hasAiAdvice 與 formatAiStatus 依 3 欄任一存在計數", () => {
    expect(hasAiAdvice(BASE)).toBe(false);
    expect(hasAiAdvice({ ...BASE, intent_class: "port_scan" })).toBe(true);
    expect(hasAiAdvice({ ...BASE, model_score: 0.91 })).toBe(true);
    expect(hasAiAdvice({ ...BASE, explanation: ["短時間掃描多埠"] })).toBe(true);

    expect(formatAiStatus([])).toBe("AI 尚未啟用");
    expect(formatAiStatus([BASE])).toBe("AI 尚未啟用");
    expect(
      formatAiStatus([
        { ...BASE, intent_class: "port_scan", model_score: 0.88, explanation: ["短時間掃描多埠"] },
        { ...BASE, case_id: "22222222-2222-4222-8222-222222222222", explanation: ["週期性連線異常"] },
        { ...BASE, case_id: "33333333-3333-4333-8333-333333333333" },
      ]),
    ).toBe("AI 建議已接線（2／3 筆）");
  });
});
