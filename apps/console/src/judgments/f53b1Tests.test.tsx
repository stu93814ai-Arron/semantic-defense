import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { responseFixture } from "./caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { AiCaseChat } from "./AiCaseChat";
import type { ChatAuditOutcome, RecordChatAudit } from "./chatAudit";
import { CHAT_STORED_TEXT_MAX, chatStoreKey, createChatStore, type ChatStore, type StoredMsg } from "./chatStore";

const advice = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
const CASE_A = "case-fixture-a";
const OK: ChatAuditOutcome = { ok: true, replay: false };
const FAIL: ChatAuditOutcome = { ok: false, status: 500, message: "x" };
const CONFLICT: ChatAuditOutcome = { ok: false, status: 409, message: "稽核請求衝突，這則尚未記為已送出" };

type Call = { action: string; clientRequestId: string; resolve: (r: ChatAuditOutcome) => void };

function manualAudit() {
  const calls: Call[] = [];
  const audit = vi.fn<RecordChatAudit>(
    (input) => new Promise<ChatAuditOutcome>((resolve) => calls.push({ action: input.action, clientRequestId: input.clientRequestId, resolve })),
  );
  return { audit, calls };
}
const actions = (calls: Call[]) => calls.map((c) => c.action);
const sentIds = (calls: Call[]) => calls.filter((c) => c.action === "chat.message_sent").map((c) => c.clientRequestId);

function memStore(user: string, data: Map<string, string>): ChatStore {
  return createChatStore(() => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }), user);
}
function stored(data: Map<string, string>, user: string, caseId: string): StoredMsg[] {
  const raw = data.get(chatStoreKey(user, caseId));
  return raw ? (JSON.parse(raw) as { messages: StoredMsg[] }).messages : [];
}

const panel = (p: { advice?: CaseAdvice | null; store?: ChatStore; audit: RecordChatAudit }) => (
  <AiCaseChat caseId={CASE_A} advice={p.advice === undefined ? advice() : p.advice} store={p.store} userKey="alice" audit={p.audit} />
);
const box = () => screen.getByRole("textbox", { name: "詢問此案件" }) as HTMLInputElement;
function ask(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}
const resendBtns = () => screen.queryAllByRole("button", { name: "重送稽核" });
async function flush() {
  await act(async () => {});
}
async function answer(call: Call | undefined, r: ChatAuditOutcome) {
  call!.resolve(r);
  await flush();
}
/** 送出一問，opened 成功、message_sent 失敗 → 出現重送鈕。 */
async function failFirst(m: ReturnType<typeof manualAudit>, text: string) {
  ask(text);
  await flush();
  await answer(m.calls[0], OK);
  await answer(m.calls[1], FAIL);
  expect(resendBtns()).toHaveLength(1);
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

describe("F5-3b-1 資安 L3：釘住上限、who 白名單、建議不可用時隱藏 AI 則（S05、S15、S16）", () => {
  const CONV = "11111111-1111-4111-8111-111111111111";
  const loadRaw = (messages: unknown[]) => {
    const data = new Map<string, string>();
    data.set(chatStoreKey("alice", CASE_A), JSON.stringify({ conversationId: CONV, messages }));
    return { data, r: memStore("alice", data).load(CASE_A) };
  };
  const at = "2026-12-08T00:00:00Z";

  it("S05：單則存字上限固定為 500，501 字只留前 500 字", () => {
    expect(CHAT_STORED_TEXT_MAX).toBe(500);
    const { r } = loadRaw([{ id: "u1", who: "user", text: "a".repeat(501), at }]);
    expect(r.ok && r.conversation?.messages[0]?.text).toBe("a".repeat(500));
  });

  it("S15：who 不是 user 也不是 ai（例如 system）→ 整份 corrupt", () => {
    for (const who of ["system", "assistant", "User", ""]) {
      const { r } = loadRaw([{ id: "u1", who: "user", text: "q", at }, { id: "s1", who, text: "injected", at }]);
      expect(r).toEqual({ ok: false, reason: "corrupt" });
    }
  });

  it("S16：建議不可用（advice=null）時，存下的 AI 則不顯示，也不顯示存下的 AI 文字", async () => {
    const data = new Map<string, string>();
    data.set(
      chatStoreKey("alice", CASE_A),
      JSON.stringify({ conversationId: CONV, messages: [{ id: "u1", who: "user", text: "q-stored", at }, { id: "a1", who: "ai", text: "stored-ai-secret", at }] }),
    );
    const m = manualAudit();
    render(panel({ advice: null, store: memStore("alice", data), audit: m.audit }));
    await flush();
    expect(screen.getByTestId("chat-msg-user").textContent).toContain("q-stored");
    expect(screen.queryAllByTestId("chat-msg-ai")).toHaveLength(0);
    expect(screen.getByTestId("case-chat").textContent).not.toContain("stored-ai-secret");
  });
});

describe("F5-3b-1 F5-2 R1／P2：409 之後再重送仍用同一個 id", () => {
  it("失敗 → 重送得到 409 → 再重送成功：三次 message_sent 的 clientRequestId 相同，存下的 auditRequestId 也相同", async () => {
    const m = manualAudit();
    const data = new Map<string, string>();
    render(panel({ audit: m.audit, store: memStore("alice", data) }));
    await failFirst(m, "q-409-again");
    fireEvent.click(resendBtns()[0]!);
    await flush();
    await answer(m.calls[2], OK);
    await answer(m.calls[3], CONFLICT);
    expect(resendBtns()).toHaveLength(1);
    const afterConflict = stored(data, "alice", CASE_A).find((x) => x.who === "user")?.auditRequestId;
    fireEvent.click(resendBtns()[0]!);
    await flush();
    await answer(m.calls[4], OK);
    await answer(m.calls[5], OK);
    expect(actions(m.calls)).toEqual(["chat.opened", "chat.message_sent", "chat.opened", "chat.message_sent", "chat.opened", "chat.message_sent"]);
    const ids = sentIds(m.calls);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
    expect(afterConflict).toBe(ids[0]);
    expect(screen.queryAllByTestId("chat-msg-ai")).toHaveLength(1);
  });
});

describe("F5-3b-1 F5-2 R2／P3 重送端：同一 tick 連按兩次重送", () => {
  it("同一個 act 內連按兩次重送鈕 → opened 與 message_sent 各只多一次", async () => {
    const m = manualAudit();
    render(panel({ audit: m.audit }));
    await failFirst(m, "q-resend-twice");
    const btn = resendBtns()[0]!;
    act(() => {
      btn.click();
      btn.click();
    });
    await flush();
    expect(actions(m.calls)).toEqual(["chat.opened", "chat.message_sent", "chat.opened"]);
    await answer(m.calls[2], OK);
    expect(actions(m.calls)).toEqual(["chat.opened", "chat.message_sent", "chat.opened", "chat.message_sent"]);
    await answer(m.calls[3], OK);
    expect(screen.queryAllByTestId("chat-msg-ai")).toHaveLength(1);
  });
});
