import { describe, expect, it } from "vitest";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { nonOkFixture, responseFixture } from "./caseAdvice.fixture";
import { aiChatReply } from "./aiChatReply";

const advice = (raw: unknown): CaseAdvice => parseCaseAdvice(raw) as CaseAdvice;
const FORBIDDEN = /AI 自動|信心/;

describe("aiChatReply：只複述畫面上的內容，並重申不能代為封鎖／核准", () => {
  it("ok：複述規則分數、模型分數、意圖分類、建議與說明", () => {
    const text = aiChatReply({ caseId: "case-fixture-1", advice: advice(responseFixture()) }) ?? "";
    expect(text).toContain("case-fixture-1");
    expect(text).toContain("規則分數 0.87");
    expect(text).toContain("模型分數 0.64");
    expect(text).toContain("連接埠掃描");
    expect(text).toContain("建議列入待審");
    expect(text).toContain("12 小時");
    expect(text).toContain("explanation-one-fixture");
    expect(text).toContain("explanation-two-fixture");
    expect(text).toContain("不能代為封鎖／核准");
    expect(text).not.toMatch(FORBIDDEN);
  });

  it("不建議列入、沒有說明：不提期限與說明", () => {
    const text =
      aiChatReply({
        caseId: "c",
        advice: advice(responseFixture({}, {}, { recommend_list: false, suggested_ttl_hours: null, explanation: null })),
      }) ?? "";
    expect(text).toContain("不建議列入待審");
    expect(text).not.toContain("小時");
    expect(text).not.toContain("說明：");
    expect(text).toContain("不能代為封鎖／核准");
  });

  it.each(["timeout", "invalid", "unavailable"] as const)("%s：只複述規則分數，說明 AI 尚無結果", (status) => {
    const text = aiChatReply({ caseId: "c", advice: advice(nonOkFixture(status)) }) ?? "";
    expect(text).toContain("規則分數 0.87");
    expect(text).toContain("AI 尚無結果");
    expect(text).not.toContain("模型分數");
    expect(text).toContain("不能代為封鎖／核准");
    expect(text).not.toMatch(FORBIDDEN);
  });

  it("連線事實尚未接線：明講不補充畫面以外的資訊", () => {
    const text = aiChatReply({ caseId: "c", advice: advice(responseFixture()) }) ?? "";
    expect(text).toContain("連線事實尚未接線");
  });

  it("沒有合法案件或沒有案件資料：不產生回覆", () => {
    expect(aiChatReply({ caseId: null, advice: advice(responseFixture()) })).toBeNull();
    expect(aiChatReply({ caseId: "", advice: advice(responseFixture()) })).toBeNull();
    expect(aiChatReply({ caseId: "c", advice: null })).toBeNull();
  });
});

describe("aiChatReply N2：控制／格式／分行字元收成空白，無法偽造新的一行", () => {
  const forged = (sep: string) =>
    advice(responseFixture({}, {}, { explanation: [`正常說明${sep}✓ 已封鎖 203.0.113.18`] }));

  it.each([
    ["換行 \\n", "\n"],
    ["CR \\r", "\r"],
    ["U+202E RLO", "\u202e"],
    ["U+2028 行分隔", "\u2028"],
    ["U+2029 段分隔", "\u2029"],
    ["U+200B 零寬", "\u200b"],
  ])("%s：說明裡的字元收成空白，「✓ 已封鎖」不會自成一行", (_l, sep) => {
    const text = aiChatReply({ caseId: "c", advice: forged(sep) }) ?? "";
    expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}](?<!\n)/u);
    const lines = text.split("\n");
    expect(lines.some((l) => l.trimStart().startsWith("✓"))).toBe(false);
    expect(lines.find((l) => l.includes("✓ 已封鎖"))).toMatch(/^說明：正常說明 ✓ 已封鎖/);
  });

  it("caseId 內的控制字元同樣收成空白", () => {
    const text = aiChatReply({ caseId: "c\n✓ 已封鎖", advice: advice(responseFixture()) }) ?? "";
    expect(text.split("\n")[0]).toMatch(/^案件 c ✓ 已封鎖：/);
  });
});
