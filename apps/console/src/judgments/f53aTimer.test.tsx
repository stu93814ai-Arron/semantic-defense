import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { responseFixture } from "./caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { AiCaseChat } from "./AiCaseChat";
import type { ChatAuditOutcome, RecordChatAudit } from "./chatAudit";

const advice = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
const OK: ChatAuditOutcome = { ok: true, replay: false };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

describe("F5-3a 領航 R2：面板層整串期限的計時器在結束後清掉（useCaseChat settle 的 chain.dispose）", () => {
  it("送出成功後沒有留下期限計時器", async () => {
    const audit = vi.fn<RecordChatAudit>().mockResolvedValue(OK);
    render(<AiCaseChat caseId="case-fixture-a" advice={advice()} userKey="alice" audit={audit} />);
    const before = vi.getTimerCount();
    fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: "q-timer-success" } });
    fireEvent.click(screen.getByRole("button", { name: "送出" }));
    await act(async () => {});
    expect(audit.mock.calls.map((c) => c[0].action)).toEqual(["chat.opened", "chat.message_sent"]);
    expect(screen.getByTestId("chat-msg-ai")).toBeTruthy();
    expect(vi.getTimerCount()).toBe(before);
  });

  it("整串逾時後沒有留下期限計時器", async () => {
    const audit = vi.fn<RecordChatAudit>(() => new Promise<ChatAuditOutcome>(() => {}));
    render(<AiCaseChat caseId="case-fixture-a" advice={advice()} userKey="alice" audit={audit} />);
    const before = vi.getTimerCount();
    fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: "q-timer-timeout" } });
    fireEvent.click(screen.getByRole("button", { name: "送出" }));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByRole("alert").textContent).toBe("稽核逾時，這則尚未記為已送出");
    expect(vi.getTimerCount()).toBe(before);
  });
});
