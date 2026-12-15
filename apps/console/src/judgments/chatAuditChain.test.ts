import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_AUDIT_TIMEOUT_MS, withChatAuditDeadline, type ChatAuditOutcome, type RecordChatAudit } from "./chatAudit";

const TIMEOUT: ChatAuditOutcome = { ok: false, status: 0, message: "稽核逾時，這則尚未記為已送出" };
const input = (action: "chat.opened" | "chat.message_sent") => ({
  conversationId: "11111111-1111-4111-8111-111111111111",
  action,
  clientRequestId: "22222222-2222-4222-8222-222222222222",
});

afterEach(() => {
  vi.useRealTimers();
});

describe("F5-3a 整串逾時：opened＋message_sent 共用一個 10 秒期限（總召 12/14 13:32）", () => {
  it("(1) opened 一直不回 → 從整串開始算 10 秒回逾時", async () => {
    vi.useFakeTimers();
    const inner = vi.fn<RecordChatAudit>(() => new Promise(() => {}));
    const chain = withChatAuditDeadline(inner);
    const p = chain.record(input("chat.opened"));
    await vi.advanceTimersByTimeAsync(CHAT_AUDIT_TIMEOUT_MS - 1);
    expect(chain.expired()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual(TIMEOUT);
    expect(chain.expired()).toBe(true);
  });

  it("(2) opened 在第 6 秒成功、message_sent 卡住 → 整串第 10 秒（不是 message_sent 開始後 10 秒）逾時", async () => {
    vi.useFakeTimers();
    const inner = vi.fn<RecordChatAudit>((i) =>
      i.action === "chat.opened"
        ? new Promise((r) => setTimeout(() => r({ ok: true, replay: false }), 6_000))
        : new Promise(() => {}),
    );
    const chain = withChatAuditDeadline(inner);
    const po = chain.record(input("chat.opened"));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await po).toEqual({ ok: true, replay: false });
    let sent: ChatAuditOutcome | undefined;
    void chain.record(input("chat.message_sent")).then((r) => (sent = r));
    await vi.advanceTimersByTimeAsync(3_999);
    expect(sent).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(TIMEOUT);
  });

  it("(3) 期限過後才回來的結果不採用：opened 晚到、message_sent 晚到都回逾時", async () => {
    vi.useFakeTimers();
    let lateOpen!: (r: ChatAuditOutcome) => void;
    let lateSent!: (r: ChatAuditOutcome) => void;
    const inner = vi.fn<RecordChatAudit>((i) => new Promise((r) => (i.action === "chat.opened" ? (lateOpen = r) : (lateSent = r))));
    const a = withChatAuditDeadline(inner);
    const po = a.record(input("chat.opened"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await po).toEqual(TIMEOUT);
    lateOpen({ ok: true, replay: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(await po).toEqual(TIMEOUT);

    const b = withChatAuditDeadline(inner);
    const ps = b.record(input("chat.message_sent"));
    await vi.advanceTimersByTimeAsync(10_000);
    lateSent({ ok: true, replay: false });
    expect(await ps).toEqual(TIMEOUT);
  });

  it("期限前完成就清掉計時器；期限過後不再送出新的稽核請求", async () => {
    vi.useFakeTimers();
    const inner = vi.fn<RecordChatAudit>().mockResolvedValue({ ok: true, replay: false });
    const chain = withChatAuditDeadline(inner);
    const po = chain.record(input("chat.opened"));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await po).toEqual({ ok: true, replay: false });
    chain.dispose();
    expect(vi.getTimerCount()).toBe(0);
    const hanging = vi.fn<RecordChatAudit>(() => new Promise(() => {}));
    const slow = withChatAuditDeadline(hanging);
    void slow.record(input("chat.opened"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await slow.record(input("chat.message_sent"))).toEqual(TIMEOUT);
    expect(hanging).toHaveBeenCalledTimes(1); // 領航 R1：期限過後不再發出任何請求（殺 M10）
  });
});
