import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MODEL_FIXTURE, nonOkFixture, responseFixture } from "./caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { AiCaseChat } from "./AiCaseChat";
import { CHAT_INPUT_MAX } from "./aiChatReply";

const here = dirname(fileURLToPath(import.meta.url));
const advice = (raw: unknown = responseFixture()): CaseAdvice => parseCaseAdvice(raw) as CaseAdvice;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(caseId: string | null = "case-fixture-1", a: CaseAdvice | null = advice()) {
  render(<AiCaseChat caseId={caseId} advice={a} />);
}

function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}

const bubbles = () => screen.queryAllByTestId(/^chat-msg-/);

describe("AiCaseChat：帶入案件、送出後一問一答（假回覆）", () => {
  it("顯示已帶入案件；送出後多一則使用者訊息與一則 AI 回覆，回覆重申不能代為封鎖／核准", () => {
    show();
    expect(screen.getByTestId("case-chat").textContent).toContain("已帶入案件 case-fixture-1");
    expect(bubbles()).toHaveLength(0);
    ask("question-fixture");
    const [user, ai, ...rest] = bubbles();
    expect(rest).toHaveLength(0);
    expect(user?.getAttribute("data-testid")).toBe("chat-msg-user");
    expect(user?.textContent).toContain("question-fixture");
    expect(ai?.getAttribute("data-testid")).toBe("chat-msg-ai");
    expect(ai?.textContent).toContain("不能代為封鎖／核准");
    ask("second-fixture");
    expect(bubbles()).toHaveLength(4);
    expect(screen.getByTestId("case-chat").textContent).not.toMatch(/AI 自動/);
  });

  it("不呼叫任何模型端點（不 fetch），也不開核准／駁回確認對話框", () => {
    show();
    ask("q");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("原始碼不匯入 reviewSource、api 或 CaseDecision（核准／駁回留在 F2 層）", () => {
    const src = readFileSync(join(here, "AiCaseChat.tsx"), "utf8") + readFileSync(join(here, "aiChatReply.ts"), "utf8");
    const imports = src.match(/^import[^;]*;/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.join("\n")).not.toMatch(/reviewSource|\.\.\/api|CaseDecision|adminApi/);
    expect(src).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|dangerouslySetInnerHTML/);
  });

  it("空白訊息不送出", () => {
    show();
    ask("   ");
    expect(bubbles()).toHaveLength(0);
  });
});

describe("AiCaseChat：沒有合法案件不送出", () => {
  it.each([
    ["沒有 caseId", null, advice()],
    ["沒有案件資料", "case-fixture-1", null],
  ])("%s：顯示明確提示，送出鍵停用、按了也不產生訊息", (_l, caseId, a) => {
    show(caseId, a);
    expect(screen.getByTestId("case-chat").textContent).toMatch(/沒有可詢問的案件/);
    const send = screen.getByRole("button", { name: "送出" });
    expect(send).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: "q" } });
    fireEvent.submit(send.closest("form") as HTMLFormElement);
    expect(bubbles()).toHaveLength(0);
  });
});

describe("AiCaseChat：假模型標示與輸入安全", () => {
  it.each(["ok", "timeout", "invalid", "unavailable"] as const)("kind=fake（%s）：面板有「假模型」徽章，無 hidden／aria-hidden、無關閉鍵", (status) => {
    show("case-fixture-1", advice(status === "ok" ? responseFixture() : nonOkFixture(status)));
    const badge = screen.getByTestId("chat-fake-model-badge");
    expect(badge.textContent).toMatch(/假模型/);
    expect(badge.closest("[hidden],[aria-hidden='true']")).toBeNull();
    expect(badge.querySelector("button")).toBeNull();
    expect(screen.getByTestId("case-chat").contains(badge)).toBe(true);
  });

  it("kind 非 fake：不標示假模型", () => {
    show("case-fixture-1", advice(responseFixture({}, { model: { ...MODEL_FIXTURE, kind: "local" } })));
    expect(screen.queryByTestId("chat-fake-model-badge")).toBeNull();
    expect(screen.getByTestId("case-chat").textContent).not.toMatch(/假模型/);
  });

  it("使用者輸入只以純文字呈現，並限制長度", () => {
    show();
    const box = screen.getByRole("textbox", { name: "詢問此案件" });
    expect(box.getAttribute("maxlength")).toBe(String(CHAT_INPUT_MAX));
    ask("<img src=x onerror=alert(1)>");
    const user = screen.getByTestId("chat-msg-user");
    expect(user.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(user.querySelector("img")).toBeNull();
    cleanup();
    show();
    ask("長".repeat(CHAT_INPUT_MAX + 50));
    const text = screen.getByTestId("chat-msg-user").querySelector("[data-testid='chat-text']")?.textContent ?? "";
    expect([...text]).toHaveLength(CHAT_INPUT_MAX);
  });
});
