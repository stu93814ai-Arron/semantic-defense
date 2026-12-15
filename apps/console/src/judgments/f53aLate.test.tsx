import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor, fireEvent, render, screen } from "@testing-library/react";
import { responseFixture } from "./caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { AiCaseChat } from "./AiCaseChat";
import type { ChatAuditOutcome, RecordChatAudit } from "./chatAudit";
import { chatStoreKey, createChatStore, type ChatStore, type StoredMsg } from "./chatStore";

const advice = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
const CASE_A = "case-fixture-a";
const CASE_B = "case-fixture-b";
const OK: ChatAuditOutcome = { ok: true, replay: false };

type Call = { action: string; resolve: (r: ChatAuditOutcome) => void };

/** 每個稽核請求都掛著，由測試決定何時、以什麼結果回來。 */
function manualAudit() {
  const calls: Call[] = [];
  const audit = vi.fn<RecordChatAudit>(
    (input) => new Promise<ChatAuditOutcome>((resolve) => calls.push({ action: input.action, resolve })),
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

const panel = (p: { caseId?: string; userKey?: string; store?: ChatStore; audit: RecordChatAudit }) => (
  <AiCaseChat caseId={p.caseId ?? CASE_A} advice={advice()} store={p.store} userKey={p.userKey ?? "alice"} audit={p.audit} />
);

function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}
const texts = () => screen.queryAllByTestId(/^chat-msg-/).map((b) => b.textContent ?? "");
/**
 * F5-3a R7：排空已排入的微任務，但以 waitFor 收尾，等到 React 更新提交後才繼續。
 * act 只清一輪微任務，連續 await 的鏈較長時可能還沒提交；waitFor 會重試直到回呼通過。
 */
async function settleAll() {
  await act(async () => {});
  await waitFor(() => {
    expect(document.body.isConnected).toBe(true);
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("F5-3a N1：晚到回應先重讀 store、以訊息 id 合併（§F5-3 紅測試 1–3）", () => {
  it("1. 第一問稽核未回 → 卸載 → 重掛載送第二問成功 → 第一問才成功回來：store 同時有兩問與兩則回覆，畫面是重掛載後的第二問", async () => {
    const data = new Map<string, string>();
    const m = manualAudit();
    const first = render(panel({ store: memStore("alice", data), audit: m.audit }));
    ask("q1");
    await settleAll();
    m.calls[0]!.resolve(OK); // opened
    await settleAll();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened", "chat.message_sent"]);
    first.unmount();
    render(panel({ store: memStore("alice", data), audit: m.audit }));
    ask("q2");
    await settleAll();
    m.calls[2]!.resolve(OK);
    await settleAll();
    m.calls[3]!.resolve(OK);
    await settleAll();
    expect(stored(data, "alice", CASE_A).filter((x) => x.who === "user").map((x) => x.text)).toEqual(["q1", "q2"]);
    m.calls[1]!.resolve(OK); // 第一問 message_sent 晚到成功
    await settleAll();
    const all = stored(data, "alice", CASE_A);
    expect(all.map((x) => x.who)).toEqual(["user", "ai", "user", "ai"]);
    expect(all.filter((x) => x.who === "user").map((x) => [x.text, x.audited])).toEqual([["q1", true], ["q2", true]]);
    expect(texts().some((t) => t.includes("q2"))).toBe(true);
  });

  it("2. 同上，但第一問晚到的是失敗 → 第一問維持未稽核，第二問不受影響", async () => {
    const data = new Map<string, string>();
    const m = manualAudit();
    const first = render(panel({ store: memStore("alice", data), audit: m.audit }));
    ask("q1");
    await settleAll();
    m.calls[0]!.resolve(OK);
    await settleAll();
    first.unmount();
    render(panel({ store: memStore("alice", data), audit: m.audit }));
    ask("q2");
    await settleAll();
    m.calls[2]!.resolve(OK);
    await settleAll();
    m.calls[3]!.resolve(OK);
    await settleAll();
    m.calls[1]!.resolve({ ok: false, status: 500, message: "x" });
    await settleAll();
    const users = stored(data, "alice", CASE_A).filter((x) => x.who === "user");
    expect(users.map((x) => [x.text, x.audited])).toEqual([["q1", false], ["q2", true]]);
    expect(stored(data, "alice", CASE_A).map((x) => x.who)).toEqual(["user", "user", "ai"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("3. 稽核進行中切到另一案件 → 晚到結果只寫回原案件的鍵，新案件畫面不變", async () => {
    const data = new Map<string, string>();
    const m = manualAudit();
    const store = memStore("alice", data);
    const view = render(panel({ store, audit: m.audit }));
    ask("qa");
    await settleAll();
    m.calls[0]!.resolve(OK);
    await settleAll();
    view.rerender(panel({ store, audit: m.audit, caseId: CASE_B }));
    await settleAll();
    m.calls[1]!.resolve(OK);
    await settleAll();
    expect(stored(data, "alice", CASE_A).map((x) => x.who)).toEqual(["user", "ai"]);
    expect(stored(data, "alice", CASE_B)).toEqual([]);
    expect(texts()).toEqual([]);
  });
});
