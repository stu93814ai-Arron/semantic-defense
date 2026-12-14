import { describe, expect, it } from "vitest";
import { CHAT_MAX_MESSAGES, CHAT_STORE_KEY_PREFIX, CHAT_STORED_TEXT_MAX, chatStoreKey, createChatStore, type StoredMsg } from "./chatStore";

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
const USER = "operator-fixture";
const msg = (i: number, who: "user" | "ai" = "user"): StoredMsg => ({
  id: `m${i}`,
  who,
  text: `text-${i}`,
  at: "2026-12-08T00:00:00Z",
});

describe("chatStore：本機保存、按案件隔離、重掛載仍在", () => {
  it("鍵名為 sd.chat.v2:u=<user>:c=<caseId>，存入後換一個 store 實例（等同重整）仍讀得回", () => {
    const m = memory();
    const a = createChatStore(() => m.storage, USER);
    expect(a.save({ caseId: "case-a", conversationId: CONV, messages: [msg(1), msg(2, "ai")] })).toEqual({ ok: true });
    expect([...m.data.keys()]).toEqual([`${CHAT_STORE_KEY_PREFIX}u=operator-fixture:c=case-a`]);
    const b = createChatStore(() => m.storage, USER);
    const r = b.load("case-a");
    expect(r.ok && r.conversation?.messages.map((x) => x.id)).toEqual(["m1", "m2"]);
    expect(r.ok && r.conversation?.conversationId).toBe(CONV);
  });

  it("按 caseId 隔離：另一案讀不到", () => {
    const m = memory();
    const s = createChatStore(() => m.storage, USER);
    s.save({ caseId: "case-a", conversationId: CONV, messages: [msg(1)] });
    expect(s.load("case-b")).toEqual({ ok: true, conversation: null });
  });

  it("N4：每案上限為固定常數，超過時丟掉最舊的", () => {
    expect(CHAT_MAX_MESSAGES).toBe(100);
    const m = memory();
    const s = createChatStore(() => m.storage, USER);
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
    }), USER);
    expect(s.save({ caseId: "c", conversationId: CONV, messages: [msg(1)] })).toEqual({ ok: false, reason: "write_failed" });
  });

  it("JSON 壞掉或欄位不符：load 回 corrupt，不拋", () => {
    for (const raw of ["{not json", JSON.stringify({ conversationId: CONV, messages: [{ id: 1 }] }), JSON.stringify([])]) {
      const s = createChatStore(() => ({ getItem: () => raw, setItem: () => undefined }), USER);
      expect(s.load("c")).toEqual({ ok: false, reason: "corrupt" });
    }
  });
});

describe("F5-1 chatStore：依使用者分開（總召 12/8 17:17 裁示）", () => {
  it("使用者 A 存的對話，B 在同一 storage 讀不到；A 回來還在", () => {
    const m = memory();
    createChatStore(() => m.storage, "alice").save({ caseId: "c", conversationId: CONV, messages: [msg(1)] });
    expect(createChatStore(() => m.storage, "bob").load("c")).toEqual({ ok: true, conversation: null });
    const r = createChatStore(() => m.storage, "alice").load("c");
    expect(r.ok && r.conversation?.messages.map((x) => x.id)).toEqual(["m1"]);
  });

  it("兩段都 URL 編碼：帳號含 :c= 也不會和另一組碰撞", () => {
    expect(chatStoreKey("a:c=b", "x")).toBe("sd.chat.v2:u=a%3Ac%3Db:c=x");
    expect(chatStoreKey("a:c=b", "x")).not.toBe(chatStoreKey("a", "b:c=x"));
    expect(chatStoreKey("a", "b:c=x")).toBe("sd.chat.v2:u=a:c=b%3Ac%3Dx");
  });

  it("帳號正規化（NFKC → trim → 小寫）：Operator1、operator1 、全形 Ｏｐｅｒａｔｏｒ１ 對到同一個鍵", () => {
    const k = chatStoreKey("operator1", "c");
    expect(chatStoreKey("Operator1", "c")).toBe(k);
    expect(chatStoreKey(" operator1 ", "c")).toBe(k);
    expect(chatStoreKey("Ｏｐｅｒａｔｏｒ１", "c")).toBe(k);
  });

  it("只有舊 sd.chat.v1:<caseId> 時讀不到對話，舊鍵內容不變（不遷移、不刪除）", () => {
    const m = memory();
    const old = JSON.stringify({ conversationId: CONV, messages: [msg(1)] });
    m.data.set("sd.chat.v1:c", old);
    const s = createChatStore(() => m.storage, USER);
    expect(s.load("c")).toEqual({ ok: true, conversation: null });
    s.save({ caseId: "c", conversationId: CONV, messages: [msg(2)] });
    expect(m.data.get("sd.chat.v1:c")).toBe(old);
  });

  it("沒有使用者（null、空白）：load／save 回 no_user，完全不碰 getItem／setItem", () => {
    for (const user of [null, "   "]) {
      let touched = 0;
      const s = createChatStore(() => ({ getItem: () => (touched++, null), setItem: () => void touched++ }), user);
      expect(s.load("c")).toEqual({ ok: false, reason: "no_user" });
      expect(s.save({ caseId: "c", conversationId: CONV, messages: [msg(1)] })).toEqual({ ok: false, reason: "no_user" });
      expect(touched).toBe(0);
    }
  });
});

describe("F5-1 chatStore：載入消毒 N2（資安 Q3 採 (c)）", () => {
  const loadRaw = (body: unknown) => createChatStore(() => ({ getItem: () => JSON.stringify(body), setItem: () => undefined }), USER).load("c");
  const texts = (r: ReturnType<typeof loadRaw>) => (r.ok ? (r.conversation?.messages.map((x) => x.text) ?? []) : null);

  it("控制字元、bidi（U+202E）、U+2028、U+200B、NEL、\\r、\\n 一律壓成空白", () => {
    const evil = "a\u202Eb\u2028c\u200Bd\u0085e\rf\ng\n✓ 已封鎖";
    const r = loadRaw({ conversationId: CONV, messages: [{ ...msg(1), text: evil }, { ...msg(2, "ai"), text: evil }] });
    for (const t of texts(r) ?? ["missing"]) {
      expect(t).not.toMatch(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/);
      expect(t).toBe("a b c d e f g ✓ 已封鎖");
    }
  });

  it("單則超長：以字碼點截到上限，結尾不是半個 surrogate", () => {
    const r = loadRaw({ conversationId: CONV, messages: [{ ...msg(1), text: "😀".repeat(CHAT_STORED_TEXT_MAX + 3) }] });
    const t = texts(r)?.[0] ?? "";
    expect([...t]).toHaveLength(CHAT_STORED_TEXT_MAX);
    expect(t.endsWith("😀")).toBe(true);
  });

  it("壞 id（空、重複、非字串、怪字元）或壞 at：只丟該則，其餘保留", () => {
    const messages = [msg(1), { ...msg(2), id: "" }, { ...msg(3), id: "m1" }, { ...msg(4), id: 4 }, { ...msg(5), id: "m5\n✓" }, { ...msg(6), at: "not-a-date" }, { ...msg(7), at: 7 }, msg(8)];
    const r = loadRaw({ conversationId: CONV, messages });
    expect(r.ok && r.conversation?.messages.map((x) => x.id)).toEqual(["m1", "m8"]);
  });

  it("conversationId 不是 UUID：整份 corrupt", () => {
    for (const conversationId of ["not-a-uuid", `${CONV}\n`, ""]) {
      expect(loadRaw({ conversationId, messages: [msg(1)] })).toEqual({ ok: false, reason: "corrupt" });
    }
  });

  it("儲存時也壓平並限長，存進去和讀出來一致", () => {
    const m = memory();
    const s = createChatStore(() => m.storage, USER);
    s.save({ caseId: "c", conversationId: CONV, messages: [{ ...msg(1), text: "x\ny\u202Ez" }] });
    expect(m.data.get(chatStoreKey(USER, "c"))).toContain('"text":"x y z"');
  });
});

describe("F5-2 chatStore：使用者那則的稽核狀態欄位", () => {
  const RID = "55555555-5555-4555-8555-555555555555";
  const loadRaw = (messages: unknown[]) =>
    createChatStore(() => ({ getItem: () => JSON.stringify({ conversationId: CONV, messages }), setItem: () => undefined }), USER).load("c");

  it("合法 UUID 的 auditRequestId 與布林 audited 原樣讀回；存回去也保留", () => {
    const m = memory();
    const s = createChatStore(() => m.storage, USER);
    s.save({ caseId: "c", conversationId: CONV, messages: [{ ...msg(1), auditRequestId: RID, audited: false }] });
    const r = s.load("c");
    expect(r.ok && r.conversation?.messages[0]).toEqual({ ...msg(1), auditRequestId: RID, audited: false });
  });

  it("auditRequestId 不是 UUID、audited 不是布林、或出現在 AI 則：忽略這兩欄（狀態不明），訊息本身保留", () => {
    const r = loadRaw([
      { ...msg(1), auditRequestId: "not-a-uuid", audited: false },
      { ...msg(2), auditRequestId: RID, audited: "false" },
      { ...msg(3, "ai"), auditRequestId: RID, audited: false },
      { ...msg(4), audited: false },
    ]);
    expect(r.ok && r.conversation?.messages).toEqual([msg(1), msg(2), msg(3, "ai"), msg(4)]);
  });
});

describe("W1a chatStore：可省略的 openRequestId（B 組條件 1）", () => {
  const OPEN = "66666666-6666-4666-8666-666666666666";
  const loadRaw = (body: unknown) =>
    createChatStore(() => ({ getItem: () => JSON.stringify(body), setItem: () => undefined }), USER).load("c");
  const legacy = { caseId: "c", conversationId: CONV, messages: [msg(1)] };

  it("舊 v2 沒有 openRequestId 仍可載入，且結果不含該欄", () => {
    expect(loadRaw({ conversationId: CONV, messages: [msg(1)] })).toEqual({ ok: true, conversation: legacy });
  });

  it("沒有 openRequestId 時寫入的 JSON 不含該欄", () => {
    const m = memory();
    const s = createChatStore(() => m.storage, USER);
    expect(s.save({ caseId: "c", conversationId: CONV, messages: [msg(1)] })).toEqual({ ok: true });
    const raw = JSON.parse(m.data.get(chatStoreKey(USER, "c")) ?? "{}") as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(["conversationId", "messages"]);
  });

  it("openRequestId 不是 UUID 時丟掉該欄，整份仍可載入（不因此 corrupt）", () => {
    for (const openRequestId of ["not-a-uuid", "", 12, null]) {
      expect(loadRaw({ conversationId: CONV, messages: [msg(1)], openRequestId })).toEqual({ ok: true, conversation: legacy });
    }
  });

  // base 上 save／parse 還沒保留 UUID。實作後 it.fails 改回 it()。
  it.fails("openRequestId 是 UUID 時保留，存回去也寫入", () => {
    const m = memory();
    const s = createChatStore(() => m.storage, USER);
    expect(s.save({ caseId: "c", conversationId: CONV, messages: [msg(1)], openRequestId: OPEN })).toEqual({ ok: true });
    expect(JSON.parse(m.data.get(chatStoreKey(USER, "c")) ?? "{}")).toEqual({
      conversationId: CONV, messages: [msg(1)], openRequestId: OPEN,
    });
    expect(s.load("c")).toEqual({ ok: true, conversation: { ...legacy, openRequestId: OPEN } });
  });
});
