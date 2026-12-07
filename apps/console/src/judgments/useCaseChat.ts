/**
 * F4 案件聊天的狀態與送出流程（自 AiCaseChat 抽出）：載入本機對話、先存提問、等 recordChatAudit 成功才加回覆。
 * 稽核失敗只回報錯誤（不靜默），本機保存不受影響；送出中不可再送。不匯入 reviewSource／api（eslint 規則同樣適用）。
 */
import { useEffect, useRef, useState } from "react";
import type { CaseAdvice } from "./caseAdvice";
import { aiChatReply, CHAT_INPUT_MAX } from "./aiChatReply";
import type { RecordChatAudit } from "./chatAudit";
import type { ChatStore, StoredMsg } from "./chatStore";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STORE_WARN = "本機無法保存對話，重新整理後會消失。";
const AUDIT_FAIL = "稽核寫入失敗，這則尚未記為已送出";

function clip(text: string): string {
  const chars = [...text];
  return chars.length > CHAT_INPUT_MAX ? chars.slice(0, CHAT_INPUT_MAX).join("") : text;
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

  useEffect(() => {
    if (!caseId) return;
    const r = store.load(caseId);
    conv.current = r.ok && r.conversation ? r.conversation.conversationId : crypto.randomUUID();
    setMsgs(r.ok && r.conversation ? r.conversation.messages : []);
    setWarn(r.ok ? null : STORE_WARN);
    setError(null);
  }, [caseId, store]);

  function persist(cid: string, next: StoredMsg[]) {
    if (!store.save({ caseId: cid, conversationId: conv.current, messages: next }).ok) setWarn(STORE_WARN);
  }

  async function record(cid: string) {
    try {
      return await audit({
        conversationId: conv.current,
        ...(UUID.test(cid) ? { caseId: cid } : {}),
        action: "chat.message_sent",
        clientRequestId: crypto.randomUUID(),
      });
    } catch {
      return undefined;
    }
  }

  async function sendOne(cid: string, question: string, reply: string) {
    const withUser = [...msgs, stamp("user", question)];
    setMsgs(withUser);
    setDraft("");
    persist(cid, withUser); // 本機保存不等稽核
    const r = await record(cid);
    if (!r?.ok) {
      setError(r ? r.message : AUDIT_FAIL);
      return;
    }
    setError(null);
    const withReply = [...withUser, stamp("ai", reply)];
    setMsgs(withReply);
    persist(cid, withReply);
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

  return { draft, setDraft, msgs, warn, error, sending, submit };
}
