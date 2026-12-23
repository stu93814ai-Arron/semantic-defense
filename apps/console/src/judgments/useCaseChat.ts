/**
 * F4 案件聊天的狀態與送出流程（自 AiCaseChat 抽出）：載入本機對話、先存提問、等 recordChatAudit 成功才加回覆。
 * 稽核失敗只回報錯誤（不靜默），本機保存不受影響；送出中不可再送。不匯入 reviewSource／api（eslint 規則同樣適用）。
 * F5-1 M1：送出時記下當時的 store、caseId 與 conversationId；稽核回來時若已換身分或換案，不 setMsgs、不再寫入。
 * opened 回來後若已換 scope，不再送 message_sent。
 * F5-2（N3、N4）：送出前產生 clientRequestId 存在使用者那則（auditRequestId）。
 * 每次送出或重送都在同一個鎖內先送 chat.opened（clientRequestId 為對話的 openRequestId），成功（含 200 replay）才送 chat.message_sent（該則的 auditRequestId）。兩者不混用。
 * opened 失敗或例外則該則 audited=false、顯示錯誤、不送 message_sent、不加回覆。200 replay 視為成功。
 * 兩段稽核都算進行中，進行中不顯示「尚未記為已送出」。送出與重送共用同一個鎖。audited 只是畫面提示（Q8）。
 * 總召 12/14 13:31／13:32／13:35：不改後端狀態機；固定 openRequestId 重送 opened 依伺服器 200 replay。不送 chat.closed。
 * F5-1 N2（資安 Q3 採 (c)）：AI 那則一律依目前案件建議重新產生，不渲染存下的文字；沒有使用者時只留記憶體。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CaseAdvice } from "./caseAdvice";
import { aiChatReply, CHAT_INPUT_MAX } from "./aiChatReply";
import { withChatAuditDeadline, type ChatAuditChain, type ChatAuditOutcome, type RecordChatAudit } from "./chatAudit";
import type { ChatStore, LoadResult, SaveResult, StoredMsg } from "./chatStore";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STORE_WARN = "本機無法保存對話，重新整理後會消失。";
const NO_USER_WARN = "尚未取得登入身分，對話只留在這個畫面、不保存在本機，重新整理後會消失。";
const AUDIT_FAIL = "稽核寫入失敗，這則尚未記為已送出";

function clip(text: string): string {
  const chars = [...text];
  return chars.length > CHAT_INPUT_MAX ? chars.slice(0, CHAT_INPUT_MAX).join("") : text;
}

/** F5-3a N1（領航 R2）：比正規化後的使用者鍵與案件，不比 store 物件。 */
function sameScope(a: { store: ChatStore; caseId: string | null }, b: typeof a): boolean {
  return a.store.userKey === b.store.userKey && a.caseId === b.caseId;
}

function warnFor(r: LoadResult | SaveResult): string | null {
  if (r.ok) return null;
  return r.reason === "no_user" ? NO_USER_WARN : STORE_WARN;
}

export type ResendState = "failed" | "unconfirmed" | null;

/** 可重送狀態：明確失敗為 failed；已存 auditRequestId 但 audited 未定且非本頁進行中為 unconfirmed（F5-3a R3）。 */
export function resendState(m: StoredMsg, pendingId: string | null = null): ResendState {
  if (m.who !== "user" || typeof m.auditRequestId !== "string") return null;
  if (m.audited === false) return "failed";
  if (m.audited === undefined && m.id !== pendingId) return "unconfirmed";
  return null;
}

/** 可重送：使用者那則、明確記為未稽核或未確認（非本頁進行中）且帶有 auditRequestId。 */
export function canResend(m: StoredMsg, pendingId: string | null = null): boolean {
  return resendState(m, pendingId) !== null;
}

/** 把 id 那則標成稽核結果；成功時在它後面插入 AI 回覆（純函式）。 */
export function applyAuditResult(msgs: StoredMsg[], id: string, ok: boolean, ai: StoredMsg): StoredMsg[] {
  const marked = msgs.map((m) => (m.id === id ? { ...m, audited: ok } : m));
  if (!ok) return marked;
  const i = marked.findIndex((m) => m.id === id);
  if (marked[i + 1]?.who === "ai") return marked; // 已有回覆就不重複插入
  return [...marked.slice(0, i + 1), ai, ...marked.slice(i + 1)];
}

/** 以 id 合併：store 裡找不到該則時，依原順序把它（與緊接的回覆）補回，其他訊息一律保留。 */
export function mergeAuditResult(stored: StoredMsg[], base: StoredMsg[], id: string, ok: boolean, ai: StoredMsg): StoredMsg[] {
  if (stored.some((m) => m.id === id)) return applyAuditResult(stored, id, ok, ai);
  const i = base.findIndex((m) => m.id === id);
  const own = applyAuditResult(base.slice(i, i + 1), id, ok, ai);
  const before = new Set(base.slice(0, i).map((m) => m.id));
  const at = stored.findIndex((m) => !before.has(m.id) && !own.some((o) => o.id === m.id));
  const pos = at < 0 ? stored.length : at;
  return [...stored.slice(0, pos), ...own, ...stored.slice(pos)];
}

type ChatAction = "chat.opened" | "chat.message_sent";

async function postAudit(
  audit: RecordChatAudit, cid: string, conversationId: string, action: ChatAction, clientRequestId: string,
): Promise<ChatAuditOutcome | undefined> {
  try {
    return await audit({ conversationId, ...(UUID.test(cid) ? { caseId: cid } : {}), action, clientRequestId });
  } catch {
    return undefined;
  }
}

const isOk = (r: ChatAuditOutcome | undefined): r is { ok: true; replay: boolean } => r?.ok === true;
const failMessage = (r: ChatAuditOutcome | undefined): string | null => (isOk(r) ? null : r && r.ok === false ? r.message : AUDIT_FAIL);

type SentOpen = { conv: string; open: string };
type Stay = { stay: true; outcome: ChatAuditOutcome | undefined } | { stay: false };

/** 同一個鎖內：先 opened（openRequestId），成功才 message_sent（該則 auditRequestId）。換 scope 就停。 */
async function auditSend(
  chain: ChatAuditChain, cid: string, sent: SentOpen, messageRequestId: string, stillHere: () => boolean, remember: () => void,
): Promise<Stay> {
  remember();
  const opened = await postAudit(chain.record, cid, sent.conv, "chat.opened", sent.open);
  // F5-1 M1：換了案件或身分就不再送 message_sent；已卸載也一樣，晚到的 opened 不接著送。
  if (!stillHere()) return { stay: false };
  if (!isOk(opened)) return { stay: true, outcome: opened };
  const recorded = await postAudit(chain.record, cid, sent.conv, "chat.message_sent", messageRequestId);
  // message_sent 已送出：即使之後卸載或換案，結果仍寫回原 store（N1）。
  return { stay: true, outcome: recorded };
}

function conversationIds(r: LoadResult): { conv: string; open: string } {
  const conversation = r.ok ? r.conversation : null;
  const storedOpen = conversation?.openRequestId;
  return {
    conv: conversation ? conversation.conversationId : crypto.randomUUID(),
    open: storedOpen && UUID.test(storedOpen) ? storedOpen : crypto.randomUUID(),
  };
}

const stamp = (who: StoredMsg["who"], text: string): StoredMsg => ({
  id: crypto.randomUUID(),
  who,
  text,
  at: new Date().toISOString(),
});

export function useCaseChat(caseId: string | null, advice: CaseAdvice | null, store: ChatStore, audit: RecordChatAudit) {
  const [draft, setDraft] = useState("");
  const [msgs, setMsgs] = useState<StoredMsg[]>([]);
  const [warn, setWarn] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const lock: Lock = { ref: sendingRef, set: setSending };
  const cancelled = useRef(false);
  const conv = useRef("");
  const scope = useCurrentScope({ store, caseId, conv });

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true; // 卸載時設 cancelled
    };
  }, []);

  useEffect(() => {
    setDraft(""); // 資安 L1（#196 Low）：無論 caseId 是否為空，換身分或換案件一律清掉未送出的草稿
    if (!caseId) return;
    const r = store.load(caseId);
    const ids = conversationIds(r);
    conv.current = ids.conv;
    scope.current = { store, caseId, conv: ids.conv, open: ids.open };
    setMsgs(r.ok && r.conversation ? r.conversation.messages : []);
    setWarn(warnFor(r));
    setError(null);
  }, [caseId, store]);

  const env: Env = { scope, cancelled, setWarn, setError, setMsgs };
  const settle = (sent: Sent, msg: StoredMsg, reply: string) => runSettle(env, audit, sent, msg, reply);

  function snapshot(base: StoredMsg[]): Sent {
    return { store, caseId: caseId as string, conv: conv.current, open: scope.current.open, base };
  }

  async function submit() {
    const question = clip(draft.trim());
    if (!question) return;
    await locked(lock, caseId, advice, async (reply) => {
      const user = { ...stamp("user", question), auditRequestId: crypto.randomUUID() };
      const withUser = [...msgs, user];
      setPendingId(user.id);
      setMsgs(withUser);
      setDraft("");
      const sent = snapshot(withUser); // 送出前記下 store（含 userKey）、caseId 與該則
      persist(scope, setWarn, store, sent.caseId, sent.conv, withUser, sent.open); // 本機保存不等稽核
      try {
        await settle(sent, user, reply);
      } finally {
        setPendingId((cur) => (cur === user.id ? null : cur));
      }
    });
  }

  async function resend(id: string) {
    if (sendingRef.current) return;
    const msg = msgs.find((m) => m.id === id);
    if (!msg || !canResend(msg, pendingId)) return;
    await locked(lock, caseId, advice, (reply) => settle(snapshot(msgs), msg, reply));
  }

  const shown = useMemo(() => {
    const reply = aiChatReply({ caseId, advice });
    return msgs.flatMap((m) => (m.who === "ai" ? (reply === null ? [] : [{ ...m, text: reply }]) : [m]));
  }, [msgs, caseId, advice]);

  return { draft, setDraft, msgs: shown, warn, error, sending, pendingId, submit, resend };
}

type Sent = { store: ChatStore; caseId: string; conv: string; open: string; base: StoredMsg[] };
type Scope = { store: ChatStore; caseId: string | null; conv: string; open: string };

/** 記錄畫面目前的 store／caseId／conversationId；在 commit 後、任何稽核回應前更新（useLayoutEffect）。open 由載入效果寫入，這裡保留。 */
function useCurrentScope({ store, caseId, conv }: { store: ChatStore; caseId: string | null; conv: RefObject<string> }) {
  const scope = useRef<Scope>({ store, caseId, conv: conv.current, open: "" });
  useLayoutEffect(() => {
    scope.current = { ...scope.current, store, caseId, conv: conv.current };
  });
  return scope;
}

type ScopeRef = { current: Scope };
type Env = {
  scope: ScopeRef;
  cancelled: { current: boolean };
  setWarn: (w: string | null) => void;
  setError: (e: string | null) => void;
  setMsgs: (m: StoredMsg[]) => void;
};

async function runSettle(env: Env, audit: RecordChatAudit, sent: Sent, msg: StoredMsg, reply: string) {
  const chain = withChatAuditDeadline(audit);
  try {
    const still = () => !env.cancelled.current && sameScope(env.scope.current, sent);
    const r = await auditSend(chain, sent.caseId, sent, msg.auditRequestId as string, still, () =>
      persist(env.scope, env.setWarn, sent.store, sent.caseId, sent.conv, sent.base, sent.open),
    );
    if (r.stay) finish(env, sent, msg, reply, r.outcome);
  } finally {
    chain.dispose();
  }
}

function persist(scope: ScopeRef, warn: (w: string | null) => void, target: ChatStore, cid: string, conversationId: string, next: StoredMsg[], openRequestId: string) {
  const r = target.save({ caseId: cid, conversationId, messages: next, ...(openRequestId ? { openRequestId } : {}) });
  if (!r.ok && sameScope(scope.current, { store: target, caseId: cid })) warn(warnFor(r));
}

/** 回應回來：先重讀 store，以訊息 id 合併；只有仍掛載且 caseId、userKey 都相同才更新畫面。換身分時寫回原使用者的鍵。 */
function finish(env: Env, sent: Sent, msg: StoredMsg, reply: string, outcome: ChatAuditOutcome | undefined) {
  const ok = isOk(outcome);
  const loaded = sent.store.load(sent.caseId);
  const current = loaded.ok && loaded.conversation ? loaded.conversation.messages : sent.base;
  const next = mergeAuditResult(current, sent.base, msg.id, ok, stamp("ai", reply));
  persist(env.scope, env.setWarn, sent.store, sent.caseId, sent.conv, next, sent.open);
  if (env.cancelled.current || !sameScope(env.scope.current, sent)) return;
  env.setError(failMessage(outcome));
  env.setMsgs(next);
}

type Lock = { ref: { current: boolean }; set: (v: boolean) => void };

async function locked(lock: Lock, caseId: string | null, advice: CaseAdvice | null, run: (reply: string) => Promise<void>) {
  const reply = aiChatReply({ caseId, advice });
  if (reply === null || !caseId || lock.ref.current) return;
  lock.ref.current = true;
  lock.set(true);
  try {
    await run(reply);
  } finally {
    lock.ref.current = false;
    lock.set(false);
  }
}
