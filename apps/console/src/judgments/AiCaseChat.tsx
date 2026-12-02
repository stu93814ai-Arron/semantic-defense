/**
 * F3 案件頁 AI 助理面板（依 console-ai-chat-case 稿）。回覆由 aiChatReply 產生的固定假文字，
 * 不呼叫任何模型、不送任何請求，也不能核准或駁回（那是 F2 CaseDecision 的人員動作）。
 * 對話只放在元件 state；保存與稽核屬 F4。使用者輸入只以文字節點呈現並限制長度。
 */
import { useId, useRef, useState, type FormEvent } from "react";
import type { CaseAdvice } from "./caseAdvice";
import { aiChatReply, CHAT_INPUT_MAX } from "./aiChatReply";

type Msg = { id: number; who: "user" | "ai"; text: string };

function clip(text: string): string {
  const chars = [...text];
  return chars.length > CHAT_INPUT_MAX ? chars.slice(0, CHAT_INPUT_MAX).join("") : text;
}

function Bubble({ msg }: { msg: Msg }) {
  return (
    <li className={`case-chat__msg case-chat__msg--${msg.who}`} data-testid={`chat-msg-${msg.who}`}>
      <span className="case-chat__who">{msg.who === "user" ? "你" : "AI 助理"}</span>
      <p className="case-chat__text" data-testid="chat-text">
        {msg.text}
      </p>
    </li>
  );
}

export function AiCaseChat({ caseId, advice }: { caseId: string | null; advice: CaseAdvice | null }) {
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const nextId = useRef(0);
  const usable = Boolean(caseId && advice);
  const fake = advice?.model?.kind === "fake";

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const question = clip(draft.trim());
    const reply = aiChatReply({ caseId, advice });
    if (!question || reply === null) return;
    const base = nextId.current;
    nextId.current += 2;
    setMsgs((prev) => [...prev, { id: base, who: "user", text: question }, { id: base + 1, who: "ai", text: reply }]);
    setDraft("");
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
      <p className="case-chat__note">
        {usable ? `已帶入案件 ${caseId}。` : "沒有可詢問的案件，無法送出。"}
        回覆只複述本頁內容；對話只留在這個畫面，尚未保存。
      </p>
      <ul className="case-chat__log" aria-live="polite">
        {msgs.map((m) => (
          <Bubble key={m.id} msg={m} />
        ))}
      </ul>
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
        <button type="submit" className="btn" disabled={!usable}>
          送出
        </button>
      </form>
    </section>
  );
}
