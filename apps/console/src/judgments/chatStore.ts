/**
 * F4 案件聊天的本機保存（localStorage）。鍵名 `sd.chat.v1:<caseId>`，按案件隔離，重整後仍在。
 * storage 取不到、寫入失敗或資料壞掉都回結果物件，不拋例外（呼叫端據以顯示提示）。
 * N4：每案最多 CHAT_MAX_MESSAGES 則，超過時丟掉最舊的。
 */
export const CHAT_STORE_KEY_PREFIX = "sd.chat.v1:";
export const CHAT_MAX_MESSAGES = 100;

export type StoredMsg = { id: string; who: "user" | "ai"; text: string; at: string };
export type Conversation = { caseId: string; conversationId: string; messages: StoredMsg[] };
type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export type LoadResult =
  | { ok: true; conversation: Conversation | null }
  | { ok: false; reason: "unavailable" | "corrupt" };
export type SaveResult = { ok: true } | { ok: false; reason: "unavailable" | "write_failed" };

function defaultStorage(): StorageLike | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function isMsg(v: unknown): v is StoredMsg {
  if (typeof v !== "object" || v === null) return false;
  const m = v as Record<string, unknown>;
  return typeof m.id === "string" && (m.who === "user" || m.who === "ai") && typeof m.text === "string" && typeof m.at === "string";
}

function parse(caseId: string, raw: string): Conversation | null {
  const v: unknown = JSON.parse(raw);
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const { conversationId, messages } = v as Record<string, unknown>;
  if (typeof conversationId !== "string" || !Array.isArray(messages) || !messages.every(isMsg)) return null;
  return { caseId, conversationId, messages: messages.slice(-CHAT_MAX_MESSAGES) };
}

export function createChatStore(getStorage: () => StorageLike | null = defaultStorage) {
  function storage(): StorageLike | null {
    try {
      return getStorage();
    } catch {
      return null;
    }
  }
  return {
    load(caseId: string): LoadResult {
      const s = storage();
      if (!s) return { ok: false, reason: "unavailable" };
      try {
        const raw = s.getItem(CHAT_STORE_KEY_PREFIX + caseId);
        if (raw === null) return { ok: true, conversation: null };
        const conversation = parse(caseId, raw);
        return conversation ? { ok: true, conversation } : { ok: false, reason: "corrupt" };
      } catch {
        return { ok: false, reason: "corrupt" };
      }
    },
    save(conv: Conversation): SaveResult {
      const s = storage();
      if (!s) return { ok: false, reason: "unavailable" };
      const body = { conversationId: conv.conversationId, messages: conv.messages.slice(-CHAT_MAX_MESSAGES) };
      try {
        s.setItem(CHAT_STORE_KEY_PREFIX + conv.caseId, JSON.stringify(body));
        return { ok: true };
      } catch {
        return { ok: false, reason: "write_failed" };
      }
    },
  };
}

export type ChatStore = ReturnType<typeof createChatStore>;
