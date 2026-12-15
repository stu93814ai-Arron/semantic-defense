import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { responseFixture } from "./caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { AiCaseChat } from "./AiCaseChat";
import type { ChatAuditOutcome, RecordChatAudit } from "./chatAudit";
import { createChatStore, type ChatStore } from "./chatStore";

const advice = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
const CASE_A = "case-fixture-a";
const CASE_B = "case-fixture-b";
const OK: ChatAuditOutcome = { ok: true, replay: false };

function memStore(user: string | null, data: Map<string, string>): ChatStore {
  return createChatStore(() => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }), user);
}
const okAudit = () => vi.fn<RecordChatAudit>(async () => OK);
const panel = (p: { caseId?: string; userKey?: string; store: ChatStore; audit: RecordChatAudit }) => (
  <AiCaseChat caseId={p.caseId ?? CASE_A} advice={advice()} store={p.store} userKey={p.userKey ?? "alice"} audit={p.audit} />
);
const box = () => screen.getByRole("textbox", { name: "詢問此案件" }) as HTMLTextAreaElement | HTMLInputElement;
async function flush() {
  await act(async () => {});
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("F5-3b-1 資安 L1：換身分或換案件時清掉輸入框草稿", () => {
  it("alice 輸入草稿後換成 bob → bob 的輸入框是空的", async () => {
    const data = new Map<string, string>();
    const audit = okAudit();
    const view = render(panel({ store: memStore("alice", data), userKey: "alice", audit }));
    await flush();
    fireEvent.change(box(), { target: { value: "alice-draft-secret" } });
    expect(box().value).toBe("alice-draft-secret");
    view.rerender(panel({ store: memStore("bob", data), userKey: "bob", audit }));
    await flush();
    expect(box().value).toBe("");
  });

  it("alice 輸入草稿後登出（沒有身分）→ 輸入框是空的", async () => {
    const data = new Map<string, string>();
    const audit = okAudit();
    const view = render(panel({ store: memStore("alice", data), userKey: "alice", audit }));
    await flush();
    fireEvent.change(box(), { target: { value: "alice-draft-secret" } });
    view.rerender(<AiCaseChat caseId={CASE_A} advice={advice()} store={memStore(null, data)} audit={audit} />);
    await flush();
    expect(box().value).toBe("");
  });

  it("同一使用者在 A 案輸入草稿後換到 B 案 → 輸入框是空的", async () => {
    const data = new Map<string, string>();
    const audit = okAudit();
    const store = memStore("alice", data);
    const view = render(panel({ caseId: CASE_A, store, audit }));
    await flush();
    fireEvent.change(box(), { target: { value: "case-a-draft" } });
    view.rerender(panel({ caseId: CASE_B, store, audit }));
    await flush();
    expect(box().value).toBe("");
  });

  it("沒有換身分也沒有換案件時重新渲染 → 草稿保留", async () => {
    const data = new Map<string, string>();
    const audit = okAudit();
    const store = memStore("alice", data);
    const view = render(panel({ store, audit }));
    await flush();
    fireEvent.change(box(), { target: { value: "keep-me" } });
    view.rerender(panel({ store, audit }));
    await flush();
    expect(box().value).toBe("keep-me");
  });
});
