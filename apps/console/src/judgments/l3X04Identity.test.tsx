import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  AUDIT_OK as OK,
  CHAT_CASE_A as CASE_A,
  chatPanel as panel,
  deferredAudit as manualAudit,
  memoryChatStore as memStore,
  settleChat as settle,
  storedMessages as stored,
} from "../../test/helpers/chatHarness";
import type { StoredMsg } from "./chatStore";

function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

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
