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

type Call = { action: string; resolve: (r: ChatAuditOutcome) => void };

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

const panel = (p: { caseId?: string; userKey?: string; store: ChatStore; audit: RecordChatAudit }) => (
  <AiCaseChat caseId={p.caseId ?? CASE_A} advice={advice()} store={p.store} userKey={p.userKey ?? "alice"} audit={p.audit} />
);
function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}
async function flush() {
  await act(async () => {});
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

describe("F5-3b-1 領航 R1 後半：opened 還沒回來時換身分或換案件（資安 X14，領航裁定採丟棄並釘住現狀）", () => {
  it("opened 等待中 alice → bob，opened 成功回來 → 不送 message_sent；bob 的鍵沒被寫入；alice 那則 audited 仍是 undefined", async () => {
    const m = manualAudit();
    const data = new Map<string, string>();
    const view = render(panel({ store: memStore("alice", data), userKey: "alice", audit: m.audit }));
    ask("q-opened-switch-user");
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    view.rerender(panel({ store: memStore("bob", data), userKey: "bob", audit: m.audit }));
    await flush();
    m.calls[0]!.resolve(OK);
    await flush();
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    expect(stored(data, "bob", CASE_A)).toEqual([]);
    const alice = stored(data, "alice", CASE_A);
    expect(alice.map((x) => [x.who, x.text])).toEqual([["user", "q-opened-switch-user"]]);
    expect(alice[0]).toHaveProperty("auditRequestId");
    expect(alice[0]?.audited).toBeUndefined();
    expect("audited" in (alice[0] ?? {})).toBe(false);
    expect(screen.queryAllByTestId("chat-msg-user")).toHaveLength(0);
  });

  it("opened 等待中同一使用者從 A 案換到 B 案，opened 失敗回來 → 不送 message_sent；B 案的鍵沒被寫入；A 案那則 audited 仍是 undefined", async () => {
    const m = manualAudit();
    const data = new Map<string, string>();
    const store = memStore("alice", data);
    const view = render(panel({ caseId: CASE_A, store, audit: m.audit }));
    ask("q-opened-switch-case");
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    view.rerender(panel({ caseId: CASE_B, store, audit: m.audit }));
    await flush();
    m.calls[0]!.resolve({ ok: false, status: 500, message: "x" });
    await flush();
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    expect(stored(data, "alice", CASE_B)).toEqual([]);
    const a = stored(data, "alice", CASE_A);
    expect(a.map((x) => [x.who, x.text])).toEqual([["user", "q-opened-switch-case"]]);
    expect(a[0]?.audited).toBeUndefined();
    expect("audited" in (a[0] ?? {})).toBe(false);
  });
});
