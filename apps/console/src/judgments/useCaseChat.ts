/**
 * F4 案件聊天的狀態與送出流程（自 AiCaseChat 抽出）：載入本機對話、先存提問、等 recordChatAudit 成功才加回覆。
 * 稽核失敗只回報錯誤（不靜默），本機保存不受影響；送出中不可再送。不匯入 reviewSource／api（eslint 規則同樣適用）。
 * F5-1 M1：送出時記下當時的 store、caseId 與 conversationId；稽核回來時若已換身分或換案，不 setMsgs、不再寫入。
 * F5-2（N3、N4）：送出前產生 clientRequestId 存在使用者那則（auditRequestId）；成功 audited=true 並加回覆，失敗 audited=false。
 * 重送沿用同一 auditRequestId／conversationId／caseId；200 replay 視為成功；送出與重送共用同一個鎖。audited 只是畫面提示（Q8）。
 * F5-1 N2（資安 Q3 採 (c)）：AI 那則一律依目前案件建議重新產生，不渲染存下的文字；沒有使用者時只留記憶體。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CaseAdvice } from "./caseAdvice";
import { aiChatReply, CHAT_INPUT_MAX } from "./aiChatReply";
import type { ChatAuditOutcome, RecordChatAudit } from "./chatAudit";
import type { ChatStore, LoadResult, SaveResult, StoredMsg } from "./chatStore";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STORE_WARN = "本機無法保存對話，重新整理後會消失。";
const NO_USER_WARN = "尚未取得登入身分，對話只留在這個畫面、不保存在本機，重新整理後會消失。";
const AUDIT_FAIL = "稽核寫入失敗，這則尚未記為已送出";

function clip(text: string): string {
  const chars = [...text];
  return chars.length > CHAT_INPUT_MAX ? chars.slice(0, CHAT_INPUT_MAX).join("") : text;
}

function sameScope(a: { store: ChatStore; caseId: string | null; conv: string }, b: typeof a): boolean {
  return a.store === b.store && a.caseId === b.caseId && a.conv === b.conv;
}

function warnFor(r: LoadResult | SaveResult): string | null {
  if (r.ok) return null;
  return r.reason === "no_user" ? NO_USER_WARN : STORE_WARN;
}

/** 可重送：使用者那則、明確記為未稽核且帶有 auditRequestId（載入時已驗 UUID）。 */
export function canResend(m: StoredMsg): boolean {
  return m.who === "user" && m.audited === false && typeof m.auditRequestId === "string";
}

/** 把 id 那則標成稽核結果；成功時在它後面插入 AI 回覆（純函式）。 */
export function applyAuditResult(msgs: StoredMsg[], id: string, ok: boolean, ai: StoredMsg): StoredMsg[] {
  const marked = msgs.map((m) => (m.id === id ? { ...m, audited: ok } : m));
  if (!ok) return marked;
  const i = marked.findIndex((m) => m.id === id);
  return [...marked.slice(0, i + 1), ai, ...marked.slice(i + 1)];
}

async function callAudit(audit: RecordChatAudit, cid: string, conversationId: string, clientRequestId: string) {
  try {
    return await audit({ conversationId, ...(UUID.test(cid) ? { caseId: cid } : {}), action: "chat.message_sent", clientRequestId });
  } catch {
    return undefined;
  }
}

const isOk = (r: ChatAuditOutcome | undefined): r is { ok: true; replay: boolean } => r?.ok === true;
const failMessage = (r: ChatAuditOutcome | undefined): string | null => (isOk(r) ? null : r && r.ok === false ? r.message : AUDIT_FAIL);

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
  const sendingRef = useRef(false);
  const conv = useRef("");
  const scope = useCurrentScope({ store, caseId, conv });

  useEffect(() => {
    if (!caseId) return;
    const r = store.load(caseId);
    conv.current = r.ok && r.conversation ? r.conversation.conversationId : crypto.randomUUID();
    scope.current = { store, caseId, conv: conv.current };
    setMsgs(r.ok && r.conversation ? r.conversation.messages : []);
    setWarn(warnFor(r));
    setError(null);
  }, [caseId, store]);

  function persist(target: ChatStore, cid: string, conversationId: string, next: StoredMsg[]) {
    const r = target.save({ caseId: cid, conversationId, messages: next });
    if (!r.ok && sameScope(scope.current, { store: target, caseId: cid, conv: conversationId })) setWarn(warnFor(r));
  }

  /** 稽核一則（送出或重送）：回來時若已換身分／換案（M1）就不畫、不寫；否則依結果標記並視需要加回覆。 */
  async function settle(base: StoredMsg[], msg: StoredMsg, reply: string) {
    const cid = caseId as string;
    const sent = { store, caseId: cid, conv: conv.current };
    const r = await callAudit(audit, cid, sent.conv, msg.auditRequestId as string);
    if (!sameScope(scope.current, sent)) return;
    setError(failMessage(r));
    const next = applyAuditResult(base, msg.id, isOk(r), stamp("ai", reply));
    setMsgs(next);
    persist(sent.store, cid, sent.conv, next);
  }

  async function locked(run: (reply: string) => Promise<void>) {
    const reply = aiChatReply({ caseId, advice });
    if (reply === null || !caseId || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await run(reply);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  async function submit() {
    const question = clip(draft.trim());
    if (!question) return;
    await locked(async (reply) => {
      const user = { ...stamp("user", question), auditRequestId: crypto.randomUUID() };
      const withUser = [...msgs, user];
      setMsgs(withUser);
      setDraft("");
      persist(store, caseId as string, conv.current, withUser); // 本機保存不等稽核
      await settle(withUser, user, reply);
    });
  }

  async function resend(id: string) {
    const msg = msgs.find((m) => m.id === id);
    if (!msg || !canResend(msg)) return;
    await locked((reply) => settle(msgs, msg, reply));
  }

  const shown = useMemo(() => {
    const reply = aiChatReply({ caseId, advice });
    return msgs.flatMap((m) => (m.who === "ai" ? (reply === null ? [] : [{ ...m, text: reply }]) : [m]));
  }, [msgs, caseId, advice]);

  return { draft, setDraft, msgs: shown, warn, error, sending, submit, resend };
}

type Scope = { store: ChatStore; caseId: string | null; conv: string };

/** 記錄畫面目前的 store／caseId／conversationId；在 commit 後、任何稽核回應前更新（useLayoutEffect）。 */
function useCurrentScope({ store, caseId, conv }: { store: ChatStore; caseId: string | null; conv: RefObject<string> }) {
  const scope = useRef<Scope>({ store, caseId, conv: conv.current });
  useLayoutEffect(() => {
    scope.current = { store, caseId, conv: conv.current };
  });
  return scope;
}
