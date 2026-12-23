import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  AUDIT_OK as OK,
  CHAT_CASE_A as CASE_A,
  askChat as ask,
  chatPanel as panel,
  deferredAudit as manualAudit,
  flushChat as flush,
  memoryChatStore as memStore,
  storedMessages as stored,
  setupChatTestEnv,
} from "../../test/helpers/chatHarness";

setupChatTestEnv({ fakeTimers: true });

describe("K12（W1a #175）：chat.message_sent 等待中換身分", () => {
  it("message_sent 尚在 pending 時 alice → bob：晚到成功不得寫入或畫到 bob，結果寫回 alice", async () => {
    const m = manualAudit();
    const data = new Map<string, string>();
    const view = render(panel({ store: memStore("alice", data), userKey: "alice", audit: m.audit }));
    ask("q-k12-late-sent");
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened"]);
    m.calls[0]!.resolve(OK);
    await flush();
    expect(m.calls.map((c) => c.action)).toEqual(["chat.opened", "chat.message_sent"]);
    view.rerender(panel({ store: memStore("bob", data), userKey: "bob", audit: m.audit }));
    await flush();
    m.calls[1]!.resolve(OK);
    await flush();
    await flush();
    expect(stored(data, "bob", CASE_A)).toEqual([]);
    expect(screen.queryByText("q-k12-late-sent")).toBeNull();
    const alice = stored(data, "alice", CASE_A);
    expect(alice.map((x) => [x.who, x.text, x.audited])).toEqual([
      ["user", "q-k12-late-sent", true],
      ["ai", expect.any(String), undefined],
    ]);
  });
});
