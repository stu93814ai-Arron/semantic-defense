import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { chatStoreKey } from "./chatStore";
import {
  AUDIT_OK as OK,
  CHAT_CASE_A as CASE_A,
  askChat as ask,
  chatPanel as panel,
  deferredAudit as manualAudit,
  flushChat as flush,
  memoryChatStore as memStore,
  setupChatTestEnv,
} from "../../test/helpers/chatHarness";

const CONV = "11111111-1111-4111-8111-111111111111";
const RID = "33333333-3333-4333-8333-333333333333";
const AT = "2026-12-08T00:00:00.000Z";
const FAIL = { ok: false as const, status: 500, message: "x" };

setupChatTestEnv({ fakeTimers: true });

describe("F5-3b-2 R5：advice 為 null 時停用重送鈕並顯示說明（不隱藏按鈕）", () => {
  it("失敗態出現重送鈕後 advice 變 null → 重送鈕仍在且 disabled、顯示「尚無案件建議，暫無法重送」、點擊不送稽核", async () => {
    const data = new Map<string, string>();
    const store = memStore("alice", data);
    const m = manualAudit();
    const view = render(panel({ store, audit: m.audit }));
    ask("failed-then-no-advice");
    await flush();
    m.calls[0]!.resolve(OK);
    await flush();
    m.calls[1]!.resolve(FAIL);
    await flush();

    expect((screen.getByRole("button", { name: "重送稽核" }) as HTMLButtonElement).disabled).toBe(false);

    view.rerender(panel({ advice: null, store, audit: m.audit }));
    await flush();

    const hint = screen.getByTestId("chat-unaudited");
    expect(hint.textContent).toContain("尚未記為已送出");
    expect(hint.textContent).toContain("尚無案件建議，暫無法重送");
    const btn = screen.getByRole("button", { name: "重送稽核" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    const before = m.calls.length;
    fireEvent.click(btn);
    await flush();
    expect(m.calls.length).toBe(before);
  });

  it("未確認態出現重送鈕後 advice 變 null → 重送鈕仍在且 disabled、顯示「尚無案件建議，暫無法重送」、點擊不送稽核", async () => {
    const data = new Map<string, string>();
    data.set(
      chatStoreKey("alice", CASE_A),
      JSON.stringify({ conversationId: CONV, messages: [{ id: "u1", who: "user", text: "unconfirmed-no-advice", at: AT, auditRequestId: RID }] }),
    );
    const store = memStore("alice", data);
    const m = manualAudit();
    const view = render(panel({ store, audit: m.audit }));
    await flush();
    expect((screen.getByRole("button", { name: "重送稽核" }) as HTMLButtonElement).disabled).toBe(false);

    view.rerender(panel({ advice: null, store, audit: m.audit }));
    await flush();

    const hint = screen.getByTestId("chat-unaudited");
    expect(hint.textContent).toContain("未確認，可重試");
    expect(hint.textContent).toContain("尚無案件建議，暫無法重送");
    const btn = screen.getByRole("button", { name: "重送稽核" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    await flush();
    expect(m.calls).toHaveLength(0);
  });
});
