import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { responseFixture } from "./caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { AiCaseChat } from "./AiCaseChat";
import type { ChatAuditOutcome, RecordChatAudit } from "./chatAudit";
import { chatStoreKey, createChatStore, type ChatStore, type StoredMsg } from "./chatStore";

const advice = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
const CASE_A = "case-fixture-a";
const CASE_B = "case-fixture-b";
const OK: ChatAuditOutcome = { ok: true, replay: false };
const TIMEOUT_TEXT = "稽核逾時，這則尚未記為已送出";

type Call = { action: string; signal?: AbortSignal; resolve: (r: ChatAuditOutcome) => void };

function manualAudit() {
  const calls: Call[] = [];
  const audit = vi.fn<RecordChatAudit>(
    (input, signal) => new Promise<ChatAuditOutcome>((resolve) => calls.push({ action: input.action, signal, resolve })),
  );
  return { audit, calls };
}

function memStore(user: string, data: Map<string, string>): ChatStore {
  return createChatStore(() => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }), user);
}

function stored(data: Map<string, string>, user: string, caseId: string): StoredMsg[] {
  const raw = data.get(chatStoreKey(user, caseId));
  return raw ? (JSON.parse(raw) as { messages: StoredMsg[] }).messages : [];
}
const users = (list: StoredMsg[]) => list.filter((m) => m.who === "user").map((m) => [m.text, m.audited]);

const panel = (p: { caseId?: string; userKey?: string; store?: ChatStore; audit: RecordChatAudit }) => (
  <AiCaseChat caseId={p.caseId ?? CASE_A} advice={advice()} store={p.store} userKey={p.userKey ?? "alice"} audit={p.audit} />
);

function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}
const sendBtn = () => screen.getByRole("button", { name: "送出" }) as HTMLButtonElement;
const hints = () => screen.queryAllByTestId("chat-unaudited");
const resendBtns = () => screen.queryAllByRole("button", { name: "重送稽核" });
const texts = () => screen.queryAllByTestId(/^chat-msg-/).map((b) => b.textContent ?? "");
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
/**
 * F5-3a R7：不用 waitFor。此檔假造 setTimeout，testing-library 會把 Vitest 的假 setTimeout 視為 fake timers，
 * waitFor 會在內部等待計時器前進而卡住（實測 7 項全部 5 秒逾時）。
 * 改用 advanceTimersByTimeAsync(0)：不前進時間，但會依序排空所有已排入的微任務與計時器回呼，比單次 act 穩定。
 */
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("F5-3a 面板：opened＋message_sent 整串 10 秒期限（總召裁示；規格紅測試 4、5）", () => {
  it("(1)／4. opened 卡住 → 第 10 秒逾時：文案、signal abort、送出鎖放開、該則未稽核可重送", async () => {
    const m = manualAudit();
    render(panel({ audit: m.audit }));
    ask("q-open-hang");
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    await tick(9_999);
    expect(sendBtn().disabled).toBe(true);
    expect(hints()).toHaveLength(0);
    await tick(1);
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(TIMEOUT_TEXT);
    expect(m.calls[0]!.signal?.aborted).toBe(true);
    expect(sendBtn().disabled).toBe(false);
    expect(hints()).toHaveLength(1);
    expect(resendBtns()).toHaveLength(1);
  });

  it("(2) opened 第 6 秒成功、message_sent 卡住 → 整串第 10 秒逾時（不是第 16 秒）", async () => {
    const m = manualAudit();
    render(panel({ audit: m.audit }));
    ask("q-sent-hang");
    await flush();
    await tick(6_000);
    m.calls[0]!.resolve(OK);
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened", "chat.message_sent"]);
    await tick(3_999);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sendBtn().disabled).toBe(true);
    await tick(1);
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(TIMEOUT_TEXT);
    expect(m.calls[1]!.signal?.aborted).toBe(true);
    expect(sendBtn().disabled).toBe(false);
    expect(hints()).toHaveLength(1);
    expect(resendBtns()).toHaveLength(1);
  });

});

describe("F5-3a 面板：逾時後晚到的回應不採用、可重送（兩段都等結束才斷言）", () => {
  it("(3a)／5. opened 逾時後才成功回來 → 不送 message_sent、不加回覆、仍未稽核可重送", async () => {
    const m = manualAudit();
    const data = new Map<string, string>();
    render(panel({ audit: m.audit, store: memStore("alice", data) }));
    ask("q-late-open");
    await flush();
    await tick(10_000);
    await flush();
    m.calls[0]!.resolve(OK);
    await flush();
    await tick(1_000);
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    expect(hints()).toHaveLength(1);
    expect(resendBtns()).toHaveLength(1);
    expect(users(stored(data, "alice", CASE_A))).toEqual([["q-late-open", false]]);
    expect(sendBtn().disabled).toBe(false);
  });

  it("(3b) message_sent 逾時後才成功回來 → 不加回覆、仍未稽核可重送、送出鎖已放開", async () => {
    const m = manualAudit();
    const data = new Map<string, string>();
    render(panel({ audit: m.audit, store: memStore("alice", data) }));
    ask("q-late-sent");
    await flush();
    m.calls[0]!.resolve(OK);
    await flush();
    await tick(10_000);
    await flush();
    m.calls[1]!.resolve(OK);
    await flush();
    await tick(1_000);
    expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    expect(hints()).toHaveLength(1);
    expect(resendBtns()).toHaveLength(1);
    expect(users(stored(data, "alice", CASE_A))).toEqual([["q-late-sent", false]]);
    expect(sendBtn().disabled).toBe(false);
  });

  it("逾時後按重送：沿用同一 auditRequestId，重新起算整串期限，成功後已稽核", async () => {
    const m = manualAudit();
    render(panel({ audit: m.audit }));
    ask("q-resend-after-timeout");
    await flush();
    await tick(10_000);
    await flush();
    fireEvent.click(resendBtns()[0]!);
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened", "chat.opened"]);
    m.calls[1]!.resolve(OK);
    await flush();
    m.calls[2]!.resolve(OK);
    await flush();
    expect(hints()).toHaveLength(0);
    expect(screen.queryAllByTestId("chat-msg-ai")).toHaveLength(1);
    const ids = m.audit.mock.calls.filter((c) => c[0].action === "chat.message_sent").map((c) => c[0].clientRequestId);
    expect(ids).toHaveLength(1);
  });
});

describe("F5-3a 換身分／換案件（F5-2 R4、資安 L2、領航 R3）", () => {
  it("重送等待中換身分：晚到結果寫回原使用者的鍵，新身分畫面不變；換身分後送出鎖持續到稽核回應", async () => {
    const m = manualAudit();
    const data = new Map<string, string>();
    const view = render(panel({ audit: m.audit, store: memStore("alice", data), userKey: "alice" }));
    ask("q-resend-switch-user");
    await flush();
    m.calls[0]!.resolve(OK);
    await flush();
    m.calls[1]!.resolve({ ok: false, status: 500, message: "x" });
    await flush();
    expect(resendBtns()).toHaveLength(1);
    fireEvent.click(resendBtns()[0]!);
    await flush();
    expect(m.calls).toHaveLength(3);
    m.calls[2]!.resolve(OK);
    await flush();
    expect(m.calls).toHaveLength(4);
    view.rerender(panel({ audit: m.audit, store: memStore("bob", data), userKey: "bob" }));
    await flush();
    // 換身分後鎖仍持續：新身分按送出不會發出稽核
    ask("bob-question");
    await flush();
    expect(m.calls).toHaveLength(4);
    m.calls[3]!.resolve(OK);
    await flush();
    expect(users(stored(data, "alice", CASE_A))).toEqual([["q-resend-switch-user", true]]);
    expect(stored(data, "bob", CASE_A)).toEqual([]);
    expect(texts().some((t) => t.includes("q-resend-switch-user"))).toBe(false);
  });

  it("重送等待中換案件：晚到結果只寫回原案件的鍵，新案件畫面不變", async () => {
    const m = manualAudit();
    const data = new Map<string, string>();
    const store = memStore("alice", data);
    const view = render(panel({ audit: m.audit, store }));
    ask("q-resend-switch-case");
    await flush();
    m.calls[0]!.resolve(OK);
    await flush();
    m.calls[1]!.resolve({ ok: false, status: 500, message: "x" });
    await flush();
    fireEvent.click(resendBtns()[0]!);
    await flush();
    m.calls[2]!.resolve(OK);
    await flush();
    view.rerender(panel({ audit: m.audit, store, caseId: CASE_B }));
    await flush();
    await flush();
    m.calls[3]!.resolve(OK);
    await flush();
    expect(users(stored(data, "alice", CASE_A))).toEqual([["q-resend-switch-case", true]]);
    expect(stored(data, "alice", CASE_B)).toEqual([]);
    expect(texts()).toEqual([]);
  });
});
