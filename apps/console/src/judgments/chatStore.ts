/**
 * 案件聊天的本機保存（localStorage）。F5-1：鍵名 `sd.chat.v2:u=<使用者>:c=<caseId>`（兩段都 URL 編碼），
 * 依使用者與案件分開；沒有使用者時不讀不寫（回 no_user）。舊 `sd.chat.v1:*` 不遷移、不刪除、不顯示。
 * storage 取不到、寫入失敗或資料壞掉都回結果物件，不拋例外（呼叫端據以顯示提示）。
 * N2（資安 Q3 採 (c)）：讀寫時文字一律壓平（控制、格式、bidi、分行）並以字碼點限長；壞 id／at 只丟該則，
 * conversationId 不是 UUID 則整份 corrupt。存下的 AI 文字不會被渲染（由 useCaseChat 依目前建議重新產生）。
 * N4：每案最多 CHAT_MAX_MESSAGES 則，超過時丟掉最舊的。
 * F5-2：使用者那則可帶 auditRequestId（UUID）與 audited（布林）；不合格或出現在 AI 則時兩欄都忽略（狀態不明）。
 * audited 只是畫面提示（資安 Q8），不是稽核證明。
 * W1a：對話可省略 openRequestId。是 UUID 才保留並在有值時寫入；不是 UUID 就丟掉該欄，整份仍可載入。舊 v2 沒有這欄照常載入。
 */
import { CHAT_INPUT_MAX, flattenText } from "./aiChatReply";

export const CHAT_STORE_KEY_PREFIX = "sd.chat.v2:";
export const CHAT_MAX_MESSAGES = 100;
export const CHAT_STORED_TEXT_MAX = CHAT_INPUT_MAX;

export type StoredMsg = { id: string; who: "user" | "ai"; text: string; at: string; auditRequestId?: string; audited?: boolean };
export type Conversation = { caseId: string; conversationId: string; messages: StoredMsg[]; openRequestId?: string };
type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export type LoadResult =
  | { ok: true; conversation: Conversation | null }
  | { ok: false; reason: "unavailable" | "corrupt" | "no_user" };
export type SaveResult = { ok: true } | { ok: false; reason: "unavailable" | "write_failed" | "no_user" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MSG_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** 與後端 normalizeUsername 同規則（NFKC → trim → 小寫），但不從 control-api 匯入。 */
export function normalizeUserKey(user: string): string {
  return user.normalize("NFKC").trim().toLowerCase();
}

export function chatStoreKey(user: string, caseId: string): string {
  return `${CHAT_STORE_KEY_PREFIX}u=${encodeURIComponent(normalizeUserKey(user))}:c=${encodeURIComponent(caseId)}`;
}

function defaultStorage(): StorageLike | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function cleanText(text: string): string {
  const chars = [...flattenText(text)];
  return chars.length > CHAT_STORED_TEXT_MAX ? chars.slice(0, CHAT_STORED_TEXT_MAX).join("") : chars.join("");
}

function isShape(v: unknown): v is Record<string, unknown> & Pick<StoredMsg, "who" | "text"> {
  if (typeof v !== "object" || v === null) return false;
  const m = v as Record<string, unknown>;
  return (m.who === "user" || m.who === "ai") && typeof m.text === "string";
}

/** 對話的開啟請求 id：是 UUID 才保留，否則丟掉該欄（不讓整份變 corrupt）。 */
function keptOpenRequestId(v: Record<string, unknown>): string | undefined {
  const id = v.openRequestId;
  return typeof id === "string" && UUID.test(id) ? id : undefined;
}

/** 有 UUID 才寫入；沒有或不合格就不出現這個欄位，舊資料的形狀維持不變。 */
function chatPayload(conv: Conversation, messages: StoredMsg[]) {
  const { conversationId, openRequestId } = conv;
  return typeof openRequestId === "string" && UUID.test(openRequestId)
    ? { conversationId, messages, openRequestId }
    : { conversationId, messages };
}

/** 使用者那則的稽核狀態：兩欄都合格才保留，否則視為狀態不明。 */
function auditFields(m: Record<string, unknown>): Pick<StoredMsg, "auditRequestId" | "audited"> {
  const { who, auditRequestId, audited } = m;
  if (who !== "user" || typeof auditRequestId !== "string" || !UUID.test(auditRequestId)) return {};
  if (audited === undefined) return { auditRequestId }; // F5-3a N1：稽核進行中，保留 id 供晚到結果合併與重送
  return typeof audited === "boolean" ? { auditRequestId, audited } : {};
}

/** 壞 id（空、重複、非字串、怪字元）或壞 at 的那則丟掉，其餘壓平限長。 */
function cleanMessages(list: Array<Record<string, unknown> & Pick<StoredMsg, "who" | "text">>): StoredMsg[] {
  const seen = new Set<string>();
  const out: StoredMsg[] = [];
  for (const m of list) {
    const { id, at } = m;
    if (typeof id !== "string" || !MSG_ID.test(id) || seen.has(id)) continue;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    seen.add(id);
    out.push({ id, who: m.who, text: cleanText(m.text), at, ...auditFields(m) });
  }
  return out.slice(-CHAT_MAX_MESSAGES);
}

function parse(caseId: string, raw: string): Conversation | null {
  const v: unknown = JSON.parse(raw);
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const body = v as Record<string, unknown>;
  const { conversationId, messages } = body;
  if (typeof conversationId !== "string" || !UUID.test(conversationId)) return null;
  if (!Array.isArray(messages) || !messages.every(isShape)) return null;
  const openRequestId = keptOpenRequestId(body);
  return { caseId, conversationId, messages: cleanMessages(messages), ...(openRequestId ? { openRequestId } : {}) };
}

export function createChatStore(getStorage: () => StorageLike | null = defaultStorage, user: string | null = null) {
  const userKey = user === null ? "" : normalizeUserKey(user);
  function storage(): StorageLike | null {
    try {
      return getStorage();
    } catch {
      return null;
    }
  }
  return {
    /** F5-3a N1：正規化後的使用者鍵（沒有使用者時為空字串），供 sameScope 比對。 */
    userKey,
    load(caseId: string): LoadResult {
      const s = storage();
      if (!s) return { ok: false, reason: "unavailable" };
      if (!userKey) return { ok: false, reason: "no_user" };
      try {
        const raw = s.getItem(chatStoreKey(userKey, caseId));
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
      if (!userKey) return { ok: false, reason: "no_user" };
      const messages = conv.messages.slice(-CHAT_MAX_MESSAGES).map((m) => ({ ...m, text: cleanText(m.text) }));
      try {
        s.setItem(chatStoreKey(userKey, conv.caseId), JSON.stringify(chatPayload(conv, messages)));
        return { ok: true };
      } catch {
        return { ok: false, reason: "write_failed" };
      }
    },
  };
}

export type ChatStore = ReturnType<typeof createChatStore>;
