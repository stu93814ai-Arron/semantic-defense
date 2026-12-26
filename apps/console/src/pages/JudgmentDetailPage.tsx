import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { apiGet } from "../api";
import { titleFor } from "../roles";
import { AiCaseChat } from "../judgments/AiCaseChat";
import { CaseDecision } from "../judgments/CaseDecision";
import { FakeModelBadge, FakeModelBanner } from "../judgments/FakeModelMark";
import { INTENT_LABELS, parseCaseAdvice, type CaseAdvice, type AdviceOutput } from "../judgments/caseAdvice";
import { isJudgmentCaseId } from "../routing/safeSegment";
import { CopyCaseIdButton, ShortId } from "../caseId/ShortId";
import { truncateMessageSafe, UNREACHABLE_MESSAGE } from "../truncateMessage";
import { useOptionalAuthUser } from "../auth";
import { CaseFactsCard } from "../judgments/CaseFactsCard";
import { CaseSourceCard } from "../judgments/CaseSourceCard";

const EMPTY_HINT = "尚無此案件資料";
const NOT_READY_HINT = "AI 尚未產生建議";

const FACT_LABELS = ["來源", "目的端", "時間窗", "連線數", "間隔", "上傳／下載", "目的變化"] as const;

type View =
  | { kind: "loading" }
  | { kind: "empty" }
  | { kind: "not_ready" }
  | { kind: "ok"; advice: CaseAdvice | null }
  | { kind: "auth"; message: string }
  | { kind: "unreachable" }
  | { kind: "client"; message: string };

function truncateMessage(text: string): string {
  return truncateMessageSafe(text);
}

function clientView(error: unknown): View {
  const raw = typeof error === "string" && error.length > 0 ? error : "請求失敗";
  return { kind: "client", message: truncateMessage(raw) };
}

function viewFrom(status: number, error?: unknown, data?: unknown): View {
  if (status === 401) return { kind: "auth", message: "未登入" };
  if (status === 403) return { kind: "auth", message: "權限不足" };
  if (status === 404) return error === "advice_not_ready" ? { kind: "not_ready" } : { kind: "empty" };
  if (status >= 200 && status < 300) return { kind: "ok", advice: parseCaseAdvice(data) };
  if (status >= 400 && status < 500) return clientView(error);
  return { kind: "unreachable" };
}

function caseApiPath(caseId: string): string {
  return `/api/cases/${encodeURIComponent(caseId)}/advice`;
}

function StatusBanner({ view, onRetry }: { view: View; onRetry: () => void }) {
  if (view.kind === "loading") return <p>載入中…</p>;
  if (view.kind === "empty") {
    return (
      <div data-testid="empty-state">
        <p>{EMPTY_HINT}</p>
      </div>
    );
  }
  if (view.kind === "auth") return <p role="alert">{view.message}</p>;
  if (view.kind === "unreachable" || view.kind === "client") {
    // 逾時／衝突等失敗：只顯示錯誤，不採取任何動作，允許重試。
    return (
      <>
        <p role="alert">{view.kind === "client" ? view.message : UNREACHABLE_MESSAGE}</p>
        <button type="button" className="btn" onClick={onRetry}>
          重試
        </button>
      </>
    );
  }
  return null;
}

function FactsCard({ caseId }: { caseId: string | undefined }) {
  const isOperator = useOptionalRole() === "operator";
  if (isOperator && caseId && isJudgmentCaseId(caseId)) {
    return <CaseFactsCard caseId={caseId} />;
  }
  return (
    <section className="card case-detail__facts" data-testid="case-facts">
      <h2>連線事實</h2>
      {FACT_LABELS.map((label) => (
        <div className="case-detail__fact" key={label}>
          <div className="case-detail__k">{label}</div>
          <div className="case-detail__v">尚未接線</div>
        </div>
      ))}
    </section>
  );
}

function RecommendLine({ output }: { output: AdviceOutput }) {
  // 只呈現模型回報的 recommend_list，不由分數或門檻推導。
  const text = output.recommendList
    ? `建議列入待審${output.ttlHours === null ? "" : `，建議期限 ${output.ttlHours} 小時（僅供參考）`}`
    : "不建議列入待審";
  return <p data-testid="advice-recommend">{text}</p>;
}

function AdviceBody({ advice }: { advice: CaseAdvice }) {
  const out = advice.output;
  return (
    <>
      <div className="advice-scores">
        <p data-testid="score-rule">
          規則分數 <b>{advice.ruleScore}</b>
        </p>
        {out ? (
          <p data-testid="score-model">
            模型分數 <b>{out.modelScore}</b>
          </p>
        ) : null}
      </div>
      {out ? (
        <>
          <p>
            意圖分類 <span data-testid="advice-intent">{INTENT_LABELS[out.intentClass]}</span>
          </p>
          <RecommendLine output={out} />
          {out.explanation ? (
            <ul aria-label="白話說明">
              {out.explanation.map((line, i) => (
                <li key={i} data-testid="advice-reason">
                  {line}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p>AI 尚無結果；本案只使用規則分數。</p>
      )}
    </>
  );
}

function AiPanel({ advice, caseId, notReady }: { advice: CaseAdvice | null; caseId: string; notReady: boolean }) {
  if (notReady) {
    return (
      <section className="card case-detail__ai" data-testid="case-ai" data-state="not-ready">
        <h2>AI 分析</h2>
        <p>{NOT_READY_HINT}</p>
      </section>
    );
  }
  if (advice) {
    return (
      <section
        className="card case-detail__ai"
        data-testid="case-ai"
        data-state={advice.output ? "ready" : "no-result"}
      >
        <h2>
          AI 分析
          {advice.model?.kind === "fake" ? <FakeModelBadge /> : null}
        </h2>
        <AdviceBody advice={advice} />
        {/* F2：核准／駁回是人的動作（按下並確認後才送出）；渲染建議本身不呼叫任何寫入。 */}
        <CaseDecision caseId={caseId} />
        <p data-testid="advice-note" className="disclaimer">
          僅為建議：AI 不會自行封鎖或核准，需由人員確認。
        </p>
      </section>
    );
  }
  return (
    <section className="card case-detail__ai" data-testid="case-ai" data-state="placeholder">
      <h2>AI 分析</h2>
      <p>AI 尚未啟用</p>
    </section>
  );
}

function Eyebrow({ caseId, advice }: { caseId: string | undefined; advice: CaseAdvice | null }) {
  if (!caseId || !isJudgmentCaseId(caseId)) return <p className="eyebrow">待判斷</p>;
  return (
    <p className="eyebrow">
      {advice ? "封鎖 / 待審佇列 / " : "待判斷 / "}
      <ShortId id={caseId} />
      <CopyCaseIdButton caseId={caseId} />
    </p>
  );
}

/** 讀取登入角色；既有測試若以不完整的 auth mock 取代模組，視為非 operator（不掛載來源資訊）。 */
function useOptionalRole(): string | null {
  try {
    return useOptionalAuthUser()?.role ?? null;
  } catch {
    return null;
  }
}

function OperatorCaseSource({ caseId }: { caseId: string | undefined }) {
  const isOperator = useOptionalRole() === "operator";
  if (!isOperator || !caseId || !isJudgmentCaseId(caseId)) return null;
  return <CaseSourceCard caseId={caseId} />;
}

export function JudgmentDetailPage() {
  const { caseId } = useParams<{ caseId: string }>();
  const [view, setView] = useState<View>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!caseId || !isJudgmentCaseId(caseId)) {
      setView({ kind: "empty" });
      return;
    }
    let cancelled = false;
    setView({ kind: "loading" });
    void apiGet(caseApiPath(caseId))
      .then((r) => {
        if (!cancelled) setView(viewFrom(r.status, r.error, r.data));
      })
      .catch(() => {
        if (!cancelled) setView({ kind: "unreachable" });
      });
    return () => {
      cancelled = true;
    };
  }, [caseId, attempt]);

  const advice = view.kind === "ok" ? view.advice : null;
  return (
    <main className="case-detail" data-model-kind={advice?.model?.kind}>
      <Eyebrow caseId={caseId} advice={advice} />
      <h1>{titleFor("/judgments/:id")}</h1>
      {advice?.model?.kind === "fake" ? <FakeModelBanner /> : null}
      <StatusBanner view={view} onRetry={() => setAttempt((n) => n + 1)} />
      <div className="case-detail__row">
        <FactsCard caseId={caseId} />
        <AiPanel advice={advice} caseId={caseId ?? ""} notReady={view.kind === "not_ready"} />
        {/* O5c：來源資訊僅 operator 可見；非 operator 不掛載、不發 /source 請求。 */}
        <OperatorCaseSource caseId={caseId} />
        {advice ? <AiCaseChat caseId={caseId ?? null} advice={advice} /> : null}
      </div>
    </main>
  );
}
