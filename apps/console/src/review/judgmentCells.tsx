import type { ReactNode } from "react";
import { explanationLines, intentLabel, validIntent, validModelScore } from "./pendingAdvice";

const TAIPEI_FMT = new Intl.DateTimeFormat("zh-TW", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** 台北時間 YYYY-MM-DD HH:mm；無法解析時原樣回傳。 */
export function formatTaipei(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const p: Record<string, string> = {};
  for (const part of TAIPEI_FMT.formatToParts(ms)) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** 日期與時間各自不換行，只在中間空格斷行；textContent 仍是「YYYY-MM-DD HH:mm」。 */
function TaipeiParts({ iso }: { iso: string }) {
  const text = formatTaipei(iso);
  const cut = text.indexOf(" ");
  if (cut < 0) return <>{text}</>;
  return (
    <>
      <span className="nowrap">{text.slice(0, cut)}</span> <span className="nowrap">{text.slice(cut + 1)}</span>
    </>
  );
}

/** 顯示台北時間，dateTime 與 title 保留原始 UTC ISO。 */
export function TaipeiTime({ iso }: { iso: string }) {
  if (typeof iso !== "string") return <time>—</time>;
  return (
    <time dateTime={iso} title={iso}>
      <TaipeiParts iso={iso} />
    </time>
  );
}

export type AiReasonItem = {
  case_id: string;
  intent_class?: unknown;
  explanation?: unknown;
};

/** 待審與判斷紀錄共用之手法與 AI 理由儲存格（純文字、自然折行、無 title）。 */
export function AiReasonCell({
  item,
  statusBadge,
}: {
  item: AiReasonItem;
  statusBadge?: ReactNode;
}) {
  const intent = validIntent(item.intent_class);
  const lines = explanationLines(item.explanation);
  if (!statusBadge && !intent && lines.length === 0) {
    return (
      <td data-testid={`ai-reason-${item.case_id}`}>
        <span className="muted">AI 尚未啟用</span>
      </td>
    );
  }
  return (
    <td data-testid={`ai-reason-${item.case_id}`}>
      <div className="ai-reason-cell">
        {statusBadge ?? null}
        {intent ? (
          <span className="ai-intent-tag" data-testid={`ai-intent-${item.case_id}`}>
            {intentLabel(intent)}
          </span>
        ) : null}
        {lines.length > 0 ? (
          <div className="ai-reason-body">
            {lines.map((line, i) => (
              <p key={i} className="ai-reason-line">
                {line}
              </p>
            ))}
          </div>
        ) : null}
      </div>
    </td>
  );
}

export type ConfidenceItem = {
  case_id: string;
  confidence: number;
  model_score?: unknown;
};

/** 畫面分數統一到小數點後 2 位。 */
export function formatScore(score: number): string {
  return Number.isFinite(score) ? score.toFixed(2) : "—";
}

/** 待審與判斷紀錄共用之規則／模型雙分數儲存格（上下並列，不合併）。 */
export function ConfidenceCell({ item }: { item: ConfidenceItem }) {
  const modelScore = validModelScore(item.model_score);
  if (modelScore === undefined) {
    return <td className="mono confidence-cell">{formatScore(item.confidence)}</td>;
  }
  return (
    <td className="confidence-cell" data-testid={`confidence-${item.case_id}`}>
      <div className="confidence-stack">
        <div className="confidence-pair" data-testid={`rule-score-${item.case_id}`}>
          <span className="confidence-label">規則</span>
          <span className="mono nowrap">{formatScore(item.confidence)}</span>
        </div>
        <div className="confidence-pair" data-testid={`model-score-${item.case_id}`}>
          <span className="confidence-label">模型</span>
          <span className="mono nowrap">{formatScore(modelScore)}</span>
        </div>
      </div>
    </td>
  );
}
