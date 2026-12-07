import { describe, expect, it } from "vitest";
import { CHAT_MAX_MESSAGES, CHAT_STORE_KEY_PREFIX, createChatStore, type StoredMsg } from "./chatStore";

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    storage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    },
  };
}

const CONV = "11111111-1111-4111-8111-111111111111";
const msg = (i: number, who: "user" | "ai" = "user"): StoredMsg => ({
  id: `m${i}`,
  who,
  text: `text-${i}`,
  at: "2026-12-08T00:00:00Z",
});

describe("chatStore：本機保存、按案件隔離、重掛載仍在", () => {
  it("鍵名為 sd.chat.v1:<caseId>，存入後換一個 store 實例（等同重整）仍讀得回", () => {
    const m = memory();
    const a = createChatStore(() => m.storage);
    expect(a.save({ caseId: "case-a", conversationId: CONV, messages: [msg(1), msg(2, "ai")] })).toEqual({ ok: true });
    expect([...m.data.keys()]).toEqual([`${CHAT_STORE_KEY_PREFIX}case-a`]);
    const b = createChatStore(() => m.storage);
    const r = b.load("case-a");
    expect(r.ok && r.conversation?.messages.map((x) => x.id)).toEqual(["m1", "m2"]);
    expect(r.ok && r.conversation?.conversationId).toBe(CONV);
  });

  it("按 caseId 隔離：另一案讀不到", () => {
    const m = memory();
    const s = createChatStore(() => m.storage);
    s.save({ caseId: "case-a", conversationId: CONV, messages: [msg(1)] });
    expect(s.load("case-b")).toEqual({ ok: true, conversation: null });
  });

  it("N4：每案上限為固定常數，超過時丟掉最舊的", () => {
    expect(CHAT_MAX_MESSAGES).toBe(100);
    const m = memory();
    const s = createChatStore(() => m.storage);
    const many = Array.from({ length: CHAT_MAX_MESSAGES + 5 }, (_, i) => msg(i));
    s.save({ caseId: "c", conversationId: CONV, messages: many });
    const r = s.load("c");
    const ids = r.ok ? (r.conversation?.messages.map((x) => x.id) ?? []) : [];
    expect(ids).toHaveLength(CHAT_MAX_MESSAGES);
    expect(ids[0]).toBe("m5");
    expect(ids.at(-1)).toBe(`m${CHAT_MAX_MESSAGES + 4}`);
  });
});

describe("chatStore：storage 不可用或資料壞掉時可測、不拋例外", () => {
  it("取得 storage 就拋錯（例如隱私模式）：load／save 回 unavailable", () => {
    const s = createChatStore(() => {
      throw new Error("SecurityError");
    });
    expect(s.load("c")).toEqual({ ok: false, reason: "unavailable" });
    expect(s.save({ caseId: "c", conversationId: CONV, messages: [msg(1)] })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("storage 為 null：回 unavailable", () => {
    const s = createChatStore(() => null);
    expect(s.load("c")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("setItem 拋錯（容量滿）：save 回 write_failed，不拋", () => {
    const s = createChatStore(() => ({
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    }));
    expect(s.save({ caseId: "c", conversationId: CONV, messages: [msg(1)] })).toEqual({ ok: false, reason: "write_failed" });
  });

  it("JSON 壞掉或欄位不符：load 回 corrupt，不拋", () => {
    for (const raw of ["{not json", JSON.stringify({ conversationId: CONV, messages: [{ id: 1 }] }), JSON.stringify([])]) {
      const s = createChatStore(() => ({ getItem: () => raw, setItem: () => undefined }));
      expect(s.load("c")).toEqual({ ok: false, reason: "corrupt" });
    }
  });
});
