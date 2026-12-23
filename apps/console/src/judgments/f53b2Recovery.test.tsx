import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { RecordChatAudit } from "./chatAudit";
import { chatStoreKey } from "./chatStore";
import {
  AUDIT_OK as OK,
  CHAT_CASE_A as CASE_A,
  askChat as ask,
  chatInputBox as box,
  chatPanel as panel,
  deferredAudit as manualAudit,
  flushChat as flush,
  memoryChatStore as memStore,
  setupChatTestEnv,
  storedMessages as stored,
} from "../../test/helpers/chatHarness";

const CONV = "11111111-1111-4111-8111-111111111111";
const RID = "22222222-2222-4222-8222-222222222222";
const AT = "2026-12-08T00:00:00.000Z";

setupChatTestEnv({ fakeTimers: true });

describe("F5-3b-2 資安 #196 Low：caseId 為 null 時換身分仍清掉草稿", () => {
  it("alice 輸入草稿後切到 caseId=null 且換成 bob → 輸入框草稿必須清空", async () => {
    const data = new Map<string, string>();
    const audit = vi.fn<RecordChatAudit>(async () => OK);
    const view = render(panel({ caseId: CASE_A, store: memStore("alice", data), userKey: "alice", audit }));
    await flush();
    fireEvent.change(box(), { target: { value: "alice-null-case-secret" } });
    expect(box().value).toBe("alice-null-case-secret");
    view.rerender(panel({ caseId: null, store: memStore("bob", data), userKey: "bob", audit }));
    await flush();
    expect(box().value).toBe("");
  });
});

describe("F5-3b-2 R3：重整或切回後，未確認的本機訊息於顯示層呈 fail-closed 復原態", () => {
  it("(a) 預存 auditRequestId＋audited: undefined 重掛載顯示「未確認，可重試」與重送鈕，重送沿用同 clientRequestId", async () => {
    const data = new Map<string, string>();
    data.set(
      chatStoreKey("alice", CASE_A),
      JSON.stringify({ conversationId: CONV, messages: [{ id: "u1", who: "user", text: "reload-pending", at: AT, auditRequestId: RID }] }),
    );
    const m = manualAudit();
    render(panel({ store: memStore("alice", data), audit: m.audit }));
    await flush();

    const hint = screen.getByTestId("chat-unaudited");
    expect(hint.textContent).toContain("未確認，可重試");
    const btn = screen.getByRole("button", { name: "重送稽核" });
    fireEvent.click(btn);
    await flush();

    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    m.calls[0]!.resolve(OK);
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened", "chat.message_sent"]);
    expect(m.calls[1]!.clientRequestId).toBe(RID);

    m.calls[1]!.resolve(OK);
    await flush();
    expect(screen.queryByTestId("chat-unaudited")).toBeNull();
    expect(screen.getAllByTestId("chat-msg-ai")).toHaveLength(1);
    expect(stored(data, "alice", CASE_A)[0]?.audited).toBe(true);
  });

  it("(b) X14 場景：opened 未回時換身分，切回原身分後顯示「未確認，可重試」並可沿用原 auditRequestId 重送成功", async () => {
    const data = new Map<string, string>();
    const m = manualAudit();
    const view = render(panel({ store: memStore("alice", data), userKey: "alice", audit: m.audit }));
    ask("x14-recover");
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);

    view.rerender(panel({ store: memStore("bob", data), userKey: "bob", audit: m.audit }));
    await flush();
    m.calls[0]!.resolve(OK);
    await flush();
    await flush();
    const origRid = stored(data, "alice", CASE_A)[0]?.auditRequestId;
    expect(typeof origRid).toBe("string");

    view.rerender(panel({ store: memStore("alice", data), userKey: "alice", audit: m.audit }));
    await flush();
    expect(screen.getByTestId("chat-unaudited").textContent).toContain("未確認，可重試");

    fireEvent.click(screen.getByRole("button", { name: "重送稽核" }));
    await flush();
    m.calls[1]!.resolve(OK);
    await flush();
    expect(m.calls[2]!.action).toBe("chat.message_sent");
    expect(m.calls[2]!.clientRequestId).toBe(origRid);
    m.calls[2]!.resolve(OK);
    await flush();
    expect(screen.queryByTestId("chat-unaudited")).toBeNull();
    expect(stored(data, "alice", CASE_A)[0]?.audited).toBe(true);
  });

});

describe("F5-3b-2 m5 守門：本頁進行中請求不誤判為未確認態", () => {
  it("(c) 同一頁送出進行中（opened 與 message_sent 皆 pending）不顯示「未確認，可重試」與重送鈕（殺 m5）", async () => {
    const data = new Map<string, string>();
    const m = manualAudit();
    render(panel({ store: memStore("alice", data), audit: m.audit }));
    ask("in-flight-question");
    await flush();

    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    expect(screen.queryByTestId("chat-unaudited")).toBeNull();
    expect(screen.queryByRole("button", { name: "重送稽核" })).toBeNull();

    m.calls[0]!.resolve(OK);
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened", "chat.message_sent"]);
    expect(screen.queryByTestId("chat-unaudited")).toBeNull();
    expect(screen.queryByRole("button", { name: "重送稽核" })).toBeNull();

    m.calls[1]!.resolve(OK);
    await flush();
    expect(screen.queryByTestId("chat-unaudited")).toBeNull();
  });
});
