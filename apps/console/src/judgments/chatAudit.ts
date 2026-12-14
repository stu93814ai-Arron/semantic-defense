/**
 * F4 聊天稽核接點：全程式碼唯一呼叫 POST ADMIN_API_PATHS.chatAudit 的地方（測試以檔案掃描釘住）。
 * 本文以 contracts 的 ChatAuditRequestSchema 驗過再送，只含 conversationId／caseId／action／clientRequestId，
 * 絕不送對話內容。失敗一律回 { ok:false } 與固定前端文案（不採用後端字串、不靜默吞掉），由呼叫端顯示。
 * fetch 與 baseUrl 可注入以便測試。
 * F5-3a（資安 F5-2 L1）：整個請求（含讀本文 res.json()）以 AbortController 限時 timeoutMs（預設 10 秒）；
 * 逾時回固定文案並 abort，之後才回來的結果一律不採用；完成時清掉計時器。
 */
import {
  ADMIN_API_PATHS,
  ChatAuditRequestSchema,
  ChatAuditResponseSchema,
  type ChatAuditRequest,
} from "@semantic-defense/contracts/browser";
import { adminApiBaseUrl, type FetchLike } from "../review/adminApi";

export type ChatAuditOutcome = { ok: true; replay: boolean } | { ok: false; status: number; message: string };
export type RecordChatAudit = (input: ChatAuditRequest) => Promise<ChatAuditOutcome>;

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

async function send(fetchImpl: FetchLike, url: string, body: ChatAuditRequest, signal: AbortSignal): Promise<ChatAuditOutcome> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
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

type AuditOpts = { fetch?: FetchLike; baseUrl?: string; timeoutMs?: number };

export function createRecordChatAudit(opts: AuditOpts = {}): RecordChatAudit {
  const fetchImpl = opts.fetch ?? ((...a: Parameters<FetchLike>) => fetch(...a));
  const timeoutMs = opts.timeoutMs ?? CHAT_AUDIT_TIMEOUT_MS;
  return async (input) => {
    const parsed = ChatAuditRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, status: 0, message: "稽核資料格式不符，未送出" };
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<ChatAuditOutcome>((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort();
        resolve(TIMEOUT);
      }, timeoutMs);
    });
    const url = (opts.baseUrl ?? adminApiBaseUrl()) + ADMIN_API_PATHS.chatAudit;
    try {
      return await Promise.race([send(fetchImpl, url, parsed.data, ctrl.signal), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export const recordChatAudit: RecordChatAudit = createRecordChatAudit();
