import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor, fireEvent, render, screen } from "@testing-library/react";
import { responseFixture } from "./caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { AiCaseChat } from "./AiCaseChat";
import type { ChatAuditOutcome, RecordChatAudit } from "./chatAudit";
import { chatStoreKey, createChatStore, type ChatStore, type StoredMsg } from "./chatStore";

const advice = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
const CASE_A = "case-fixture-a";
const OK: ChatAuditOutcome = { ok: true, replay: false };
type Call = { action: string; id: string; resolve: (r: ChatAuditOutcome) => void };
function manualAudit() {
  const calls: Call[] = [];
  const audit = vi.fn<RecordChatAudit>((input) => new Promise<ChatAuditOutcome>((resolve) => calls.push({ action: input.action, id: input.clientRequestId, resolve })));
  return { audit, calls };
}
const memStore = (user: string, data: Map<string, string>): ChatStore =>
  createChatStore(() => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }), user);
const stored = (data: Map<string, string>, user: string, caseId: string): StoredMsg[] => {
  const raw = data.get(chatStoreKey(user, caseId));
  return raw ? (JSON.parse(raw) as { messages: StoredMsg[] }).messages : [];
};
const panel = (p: { caseId?: string; userKey?: string; store?: ChatStore; audit: RecordChatAudit }) => (
  <AiCaseChat caseId={p.caseId ?? CASE_A} advice={advice()} store={p.store} userKey={p.userKey ?? "alice"} audit={p.audit} />
);
function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}
async function settle() {
  await act(async () => {});
  await waitFor(() => {
    expect(document.body.isConnected).toBe(true);
  });
}

beforeEach(() => { vi.stubGlobal("fetch", vi.fn()); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("L3 資安 X04：finish 從目前的 store 重讀", () => {
  it("新身分已有自己的對話時，alice 晚到結果不把 bob 的內容併進 alice 的鍵", async () => {
    const data = new Map<string, string>(); const m = manualAudit();
    const bob = memStore("bob", data);
    bob.save({ caseId: CASE_A, conversationId: "22222222-2222-4222-8222-222222222222", messages: [{ id: "b-1", who: "user", text: "bob-private", at: new Date().toISOString() } as StoredMsg] });
    const v = render(panel({ store: memStore("alice", data), audit: m.audit }));
    ask("alice-q"); await settle(); m.calls[0]!.resolve(OK); await settle();
    v.rerender(panel({ store: memStore("bob", data), userKey: "bob", audit: m.audit })); await settle();
    m.calls[1]!.resolve(OK); await settle();
    expect(JSON.stringify(stored(data, "alice", CASE_A))).not.toContain("bob-private");
    expect(JSON.stringify(stored(data, "bob", CASE_A))).not.toContain("alice-q");
  });
});
