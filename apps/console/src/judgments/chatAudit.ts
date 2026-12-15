/**
 * F4 聊天稽核接點：全程式碼唯一呼叫 POST ADMIN_API_PATHS.chatAudit 的地方（測試以檔案掃描釘住）。
 * 本文以 contracts 的 ChatAuditRequestSchema 驗過再送，只含 conversationId／caseId／action／clientRequestId，
 * 絕不送對話內容。失敗一律回 { ok:false } 與固定前端文案（不採用後端字串、不靜默吞掉），由呼叫端顯示。
 * fetch 與 baseUrl 可注入以便測試。
 * F5-3a（資安 F5-2 L1、總召 12/14 13:32）：逾時不在單一步驟計時，而是由 withChatAuditDeadline 讓 opened＋message_sent
 * 整串共用一個 10 秒期限；期限到以 AbortController abort（fetch 與讀本文 res.json() 都在 signal 範圍內），
 * 回固定文案，之後才回來的結果一律不採用；完成時清掉計時器。
 */
import {
  ADMIN_API_PATHS,
  ChatAuditRequestSchema,
  ChatAuditResponseSchema,
  type ChatAuditRequest,
} from "@semantic-defense/contracts/browser";
import { adminApiBaseUrl, type FetchLike } from "../review/adminApi";

export type ChatAuditOutcome = { ok: true; replay: boolean } | { ok: false; status: number; message: string };
export type RecordChatAudit = (input: ChatAuditRequest, signal?: AbortSignal) => Promise<ChatAuditOutcome>;

const UNREACHABLE = "稽核服務無法連線，這則尚未記為已送出";
export const CHAT_AUDIT_TIMEOUT_MS = 10_000;
const TIMEOUT: ChatAuditOutcome = { ok: false, status: 0, message: "稽核逾時，這則尚未記為已送出" };

function statusMessage(status: number): string {
  if (status === 401) return "未登入，無法寫入稽核";
  if (status === 403) return "沒有權限寫入聊天稽核";
  if (status === 404) return "找不到稽核對象，這則尚未記為已送出";
  if (status === 409) return "稽核請求衝突，這則尚未記為已送出";
  if (status === 429) return "稽核寫入太頻繁，請稍後再送";
  if (status >= 400 && status < 500) return "稽核請求被拒，這則尚未記為已送出";
  return UNREACHABLE;
}

async function send(
  fetchImpl: FetchLike, url: string, body: ChatAuditRequest, signal?: AbortSignal,
): Promise<ChatAuditOutcome> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { ok: false, status: 0, message: UNREACHABLE };
  }
  if (typeof res?.ok !== "boolean") return { ok: false, status: 0, message: UNREACHABLE };
  if (!res.ok) return { ok: false, status: res.status, message: statusMessage(res.status) };
  const json: unknown = await res.json().catch(() => null);
  const ok = ChatAuditResponseSchema.safeParse(json);
  return ok.success ? { ok: true, replay: ok.data.replay } : { ok: false, status: res.status, message: "稽核回應格式不符" };
}

type AuditOpts = { fetch?: FetchLike; baseUrl?: string };

export function createRecordChatAudit(opts: AuditOpts = {}): RecordChatAudit {
  const fetchImpl = opts.fetch ?? ((...a: Parameters<FetchLike>) => fetch(...a));
  return async (input, signal) => {
    const parsed = ChatAuditRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, status: 0, message: "稽核資料格式不符，未送出" };
    const url = (opts.baseUrl ?? adminApiBaseUrl()) + ADMIN_API_PATHS.chatAudit;
    return send(fetchImpl, url, parsed.data, signal);
  };
}

export const recordChatAudit: RecordChatAudit = createRecordChatAudit();

export type ChatAuditChain = { record: RecordChatAudit; expired: () => boolean; dispose: () => void };

/**
 * F5-3a 整串期限（總召 12/14 13:32）：opened＋message_sent 共用從建立時起算的一個 timeoutMs。
 * 期限到時，進行中的那一步以逾時結果結束；之後才回來的結果不採用；期限過後不再送出新的請求。
 */
export function withChatAuditDeadline(inner: RecordChatAudit, timeoutMs: number = CHAT_AUDIT_TIMEOUT_MS): ChatAuditChain {
  let expired = false;
  const ctrl = new AbortController();
  let fire: () => void = () => {};
  const deadline = new Promise<ChatAuditOutcome>((resolve) => {
    fire = () => {
      expired = true;
      ctrl.abort();
      resolve(TIMEOUT);
    };
  });
  const timer = setTimeout(() => fire(), timeoutMs);
  const record: RecordChatAudit = async (req) => {
    if (expired) return TIMEOUT;
    const result = await Promise.race([inner(req, ctrl.signal).catch((): ChatAuditOutcome => TIMEOUT), deadline]);
    return expired ? TIMEOUT : result;
  };
  return {
    record,
    expired: () => expired,
    dispose: () => clearTimeout(timer),
  };
}
