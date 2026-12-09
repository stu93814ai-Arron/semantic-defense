/**
 * F4 案件聊天的狀態與送出流程（自 AiCaseChat 抽出）：載入本機對話、先存提問、等 recordChatAudit 成功才加回覆。
 * 稽核失敗只回報錯誤（不靜默），本機保存不受影響；送出中不可再送。不匯入 reviewSource／api（eslint 規則同樣適用）。
 * F5-1 M1：送出時記下當時的 store、caseId 與 conversationId；稽核回來時若已換身分或換案，不 setMsgs、不再寫入。
 * F5-1 N2（資安 Q3 採 (c)）：AI 那則一律依目前案件建議重新產生，不渲染存下的文字；沒有使用者時只留記憶體。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CaseAdvice } from "./caseAdvice";
import { aiChatReply, CHAT_INPUT_MAX } from "./aiChatReply";
import type { RecordChatAudit } from "./chatAudit";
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

  async function record(cid: string, conversationId: string) {
    try {
      return await audit({
        conversationId,
        ...(UUID.test(cid) ? { caseId: cid } : {}),
        action: "chat.message_sent",
        clientRequestId: crypto.randomUUID(),
      });
    } catch {
      return undefined;
    }
  }

  async function sendOne(cid: string, question: string, reply: string) {
    const sent = { store, caseId: cid, conv: conv.current }; // 送出當下的身分（store）與案件
    const withUser = [...msgs, stamp("user", question)];
    setMsgs(withUser);
    setDraft("");
    persist(sent.store, cid, sent.conv, withUser); // 本機保存不等稽核
    const r = await record(cid, sent.conv);
    if (!sameScope(scope.current, sent)) return; // M1：已換身分／換案，晚到回應不畫上畫面、不再寫入
    if (!r?.ok) {
      setError(r ? r.message : AUDIT_FAIL);
      return;
    }
    setError(null);
    const withReply = [...withUser, stamp("ai", reply)];
    setMsgs(withReply);
    persist(sent.store, cid, sent.conv, withReply);
  }

  async function submit() {
    const question = clip(draft.trim());
    const reply = aiChatReply({ caseId, advice });
    if (!question || reply === null || !caseId || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await sendOne(caseId, question, reply);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  const shown = useMemo(() => {
    const reply = aiChatReply({ caseId, advice });
    return msgs.flatMap((m) => (m.who === "ai" ? (reply === null ? [] : [{ ...m, text: reply }]) : [m]));
  }, [msgs, caseId, advice]);

  return { draft, setDraft, msgs: shown, warn, error, sending, submit };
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
