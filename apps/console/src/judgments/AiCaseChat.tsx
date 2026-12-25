/**
 * F3 案件頁 AI 助理面板（依 console-ai-chat-case 稿）。回覆由 aiChatReply 產生的固定假文字，
 * 不呼叫任何模型、不送任何請求，也不能核准或駁回（那是 F2 CaseDecision 的人員動作）。
 * F4：對話存本機（chatStore，按案件隔離）；每則送出先等 recordChatAudit 成功才顯示回覆，稽核失敗只顯示錯誤，
 * 本機保存不受稽核失敗影響。稽核本文不含對話內容。使用者輸入只以文字節點呈現並限制長度。
 * F5-1：本機對話依使用者分開；身分取自不拋錯的 useOptionalAuthUser，測試可用 userKey 注入，沒有身分只留記憶體。
 * F5-2：audited=false 的使用者那則下方持久顯示「尚未記為已送出」與「重送稽核」鈕（只是畫面提示，Q8）。
 */
import { useId, useMemo, type FormEvent } from "react";
import { useOptionalAuthUser } from "../auth";
import type { CaseAdvice } from "./caseAdvice";
import { CHAT_INPUT_MAX } from "./aiChatReply";
import { recordChatAudit as defaultAudit, type RecordChatAudit } from "./chatAudit";
import { createChatStore, type ChatStore, type StoredMsg } from "./chatStore";
import { resendState, useCaseChat } from "./useCaseChat";
import { ShortId } from "../caseId/ShortId";

type ResendProps = { busy: boolean; usable: boolean; pendingId: string | null; onResend: (id: string) => void };

function Unaudited({ msg, busy, usable, pendingId, onResend }: { msg: StoredMsg } & ResendProps) {
  const state = resendState(msg, pendingId);
  if (!state) return null;
  return (
    <p className="case-chat__unaudited" data-testid="chat-unaudited">
      {state === "unconfirmed" ? "未確認，可重試" : "尚未記為已送出"}
      <button type="button" className="btn btn-neutral-outline" disabled={busy || !usable} onClick={() => onResend(msg.id)}>
        重送稽核
      </button>
      {!usable ? <span data-testid="chat-resend-disabled-note">尚無案件建議，暫無法重送</span> : null}
    </p>
  );
}

function Bubble({ msg, ...resend }: { msg: StoredMsg } & ResendProps) {
  return (
    <li className={`case-chat__msg case-chat__msg--${msg.who}`} data-testid={`chat-msg-${msg.who}`}>
      <span className="case-chat__who">{msg.who === "user" ? "你" : "AI 助理"}</span>
      <p className="case-chat__text" data-testid="chat-text">
        {msg.text}
      </p>
      <Unaudited msg={msg} {...resend} />
    </li>
  );
}

function ChatNotices({ usable, caseId, warn }: { usable: boolean; caseId: string | null; warn: string | null }) {
  return (
    <>
      <p className="case-chat__note">
        {usable && caseId ? (<>已帶入案件 <ShortId id={caseId} />。</>) : "沒有可詢問的案件，無法送出。"}
        回覆只複述本頁內容；對話保存在這台電腦的瀏覽器，只顯示目前登入者的對話；同一台電腦若直接查看瀏覽器儲存，仍可能看到其他人的對話。送出時會寫入稽核（不含對話內容）。
      </p>
      {warn ? (
        <p className="case-chat__note" data-testid="chat-store-warning">
          {warn}
        </p>
      ) : null}
    </>
  );
}

function AuditError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="case-decision__error" data-testid="chat-audit-error">
      {message}
    </p>
  );
}

type Props = { caseId: string | null; advice: CaseAdvice | null; store?: ChatStore; audit?: RecordChatAudit; userKey?: string };

export function AiCaseChat({ caseId, advice, store: injected, audit = defaultAudit, userKey }: Props) {
  const inputId = useId();
  const sessionUser = useOptionalAuthUser();
  const user = userKey ?? sessionUser?.username ?? null;
  const store = useMemo(() => injected ?? createChatStore(undefined, user), [injected, user]);
  const chat = useCaseChat(caseId, advice, store, audit);
  const { draft, setDraft, msgs, warn, error, sending, pendingId } = chat;
  const usable = Boolean(caseId && advice);
  const fake = advice?.model?.kind === "fake";

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void chat.submit();
  }

  return (
    <section className="card case-chat" data-testid="case-chat" aria-label="AI 助理">
      <h2>
        AI 助理
        {fake ? (
          <span className="badge-fake" data-testid="chat-fake-model-badge">
            假模型
          </span>
        ) : null}
      </h2>
      <ChatNotices usable={usable} caseId={caseId} warn={warn} />
      <ul className="case-chat__log" aria-live="polite">
        {msgs.map((m) => (
          <Bubble key={m.id} msg={m} busy={sending} usable={usable} pendingId={pendingId} onResend={(id) => void chat.resend(id)} />
        ))}
      </ul>
      <AuditError message={error} />
      <form className="case-chat__form" noValidate onSubmit={onSubmit}>
        <label htmlFor={inputId} className="case-chat__label">
          詢問此案件
        </label>
        <input
          id={inputId}
          value={draft}
          maxLength={CHAT_INPUT_MAX}
          placeholder="詢問此案件的分數或建議…"
          disabled={!usable}
          onChange={(ev) => setDraft(ev.target.value)}
        />
        <button type="submit" className="btn" disabled={!usable || sending}>
          送出
        </button>
      </form>
    </section>
  );
}
