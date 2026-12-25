/**
 * F2：案件頁的人員核准／駁回。這是人的動作，不是模型自動生效：
 * 只有人按下按鈕、並在確認對話框按「確認」後才呼叫 reviewSource.approve／reject。
 * 送出中同案鎖定不可重送；409、逾時、失敗一律 fail-closed（不把本機點擊當成功），解除鎖定後可重試。
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { reviewSource } from "../review/reviewSource";
import { ShortId } from "../caseId/ShortId";

export const DECISION_TIMEOUT_MS = 10_000;
const MESSAGE_MAX = 200;

type Kind = "approve" | "reject";
type Phase =
  | { kind: "idle" }
  | { kind: "submitting"; action: Kind }
  | { kind: "done"; action: Kind }
  | { kind: "failed"; message: string };

const verbOf = (k: Kind): string => (k === "approve" ? "核准" : "駁回");
const confirmText = (k: Kind): string =>
  k === "approve"
    ? "將簽名並送往入口執行。這是你的決定，AI 不會代為核准。"
    : "將駁回此待審案件，不會封鎖。這是你的決定，AI 不會代為駁回。";

function truncate(text: string): string {
  const chars = [...text];
  return chars.length > MESSAGE_MAX ? chars.slice(0, MESSAGE_MAX).join("") : text;
}

type Loose = { ok?: unknown; code?: unknown; message?: unknown };

function asLoose(r: unknown): Loose {
  return typeof r === "object" && r !== null ? (r as Loose) : {};
}

function backendText(message: unknown): string {
  return typeof message === "string" && message.length > 0 ? truncate(message) : "請求無法完成";
}

/** 只有 { ok: true } 才算成功；其餘形狀一律當失敗（fail-closed）。 */
function failureText(action: Kind, r: unknown): string | null {
  const verb = verbOf(action);
  const e = asLoose(r);
  if (e.ok === true) return null;
  if (e.ok !== false) return `送出失敗，${verb}未寫入。`;
  if (e.code === "conflict") return `已由他人處理，你的${verb}未寫入。請重新載入確認狀態。`;
  if (e.code === "backend_unreachable") return `後端無法連線，請稍後再試；${verb}未寫入。`;
  return `${verb}未寫入：${backendText(e.message)}`;
}

function send(action: Kind, caseId: string): Promise<unknown> {
  return action === "approve" ? reviewSource.approve(caseId) : reviewSource.reject(caseId);
}

export function CaseDecision({ caseId, timeoutMs = DECISION_TIMEOUT_MS }: { caseId: string; timeoutMs?: number }) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [asking, setAsking] = useState<Kind | null>(null);
  const inFlight = useRef(false);
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const approveRef = useRef<HTMLButtonElement>(null);
  const rejectRef = useRef<HTMLButtonElement>(null);

  useEffect(() => () => {
    attempt.current += 1;
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const locked = phase.kind === "submitting" || phase.kind === "done";

  function finish(id: number, next: Phase) {
    if (id !== attempt.current) return; // 逾時後才回來的結果不採用
    if (timer.current) clearTimeout(timer.current);
    inFlight.current = false;
    setPhase(next);
  }

  function submit(action: Kind) {
    setAsking(null);
    if (inFlight.current || locked) return;
    inFlight.current = true;
    const id = ++attempt.current;
    setPhase({ kind: "submitting", action });
    timer.current = setTimeout(() => {
      finish(id, { kind: "failed", message: `送出逾時，${verbOf(action)}結果未確認，不視為成功。可重試。` });
      attempt.current += 1;
    }, timeoutMs);
    send(action, caseId).then(
      (r) => {
        const fail = failureText(action, r);
        finish(id, fail ? { kind: "failed", message: fail } : { kind: "done", action });
      },
      () => finish(id, { kind: "failed", message: `送出失敗，${verbOf(action)}未寫入。` }),
    );
  }

  function cancel() {
    const which = asking;
    setAsking(null);
    if (which) (which === "approve" ? approveRef : rejectRef).current?.focus();
  }

  function open(action: Kind) {
    if (inFlight.current || locked) return;
    setAsking(action);
  }

  return (
    <div className="case-decision" data-testid="case-decision">
      <div className="case-decision__actions">
        <button ref={approveRef} type="button" className="btn btn-primary" disabled={locked} onClick={() => open("approve")}>
          核准
        </button>
        <button ref={rejectRef} type="button" className="btn btn-danger-outline" disabled={locked} onClick={() => open("reject")}>
          駁回
        </button>
      </div>
      <DecisionStatus phase={phase} caseId={caseId} />
      {asking ? <ConfirmDecisionDialog action={asking} onCancel={cancel} onConfirm={() => submit(asking)} /> : null}
    </div>
  );
}

function DecisionStatus({ phase, caseId }: { phase: Phase; caseId: string }) {
  if (phase.kind === "failed") {
    return (
      <p role="alert" className="case-decision__error" data-testid="decision-result">
        {phase.message}
      </p>
    );
  }
  if (phase.kind === "idle") return <p data-testid="decision-result" />;
  return (
    <p aria-live="polite" data-testid="decision-result">
      {phase.kind === "submitting" ? (
        `${verbOf(phase.action)}送出中…`
      ) : (
        <>
          案件 <ShortId id={caseId} />：已{verbOf(phase.action)}（由人員確認送出）
        </>
      )}
    </p>
  );
}

function ConfirmDecisionDialog(props: { action: Kind; onCancel: () => void; onConfirm: () => void }) {
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const verb = verbOf(props.action);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      props.onCancel();
      return;
    }
    if (e.key !== "Tab") return;
    e.preventDefault(); // 焦點鎖定：只在兩顆按鈕之間循環
    const next = document.activeElement === cancelRef.current ? confirmRef : cancelRef;
    next.current?.focus();
  }

  return (
    <div className="dialog-backdrop">
      <div className="dialog card" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descId} onKeyDown={onKeyDown}>
        <h2 id={titleId}>確認{verb}此案件？</h2>
        <p id={descId}>{confirmText(props.action)}</p>
        <div className="dialog__actions">
          <button ref={cancelRef} type="button" className="btn" onClick={props.onCancel}>
            取消
          </button>
          <button ref={confirmRef} type="button" className="btn btn-primary" onClick={props.onConfirm}>
            確認{verb}
          </button>
        </div>
      </div>
    </div>
  );
}
