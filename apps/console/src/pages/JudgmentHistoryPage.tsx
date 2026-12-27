import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { JudgmentHistoryItem } from "@semantic-defense/contracts/browser";
import { useOptionalAuthUser } from "../auth";
import { resolveListShortIds, type ShortIdParts } from "../caseId/shortId";
import { CopyCaseIdButton, ShortId } from "../caseId/ShortId";
import {
  HISTORY_LOAD_ERROR,
  adviceStatusMeta,
  fetchJudgmentHistory,
  outcomeMeta,
  type JudgmentHistoryView,
} from "../judgments/historyApi";
import { AiReasonCell, ConfidenceCell, TaipeiTime } from "../review/judgmentCells";
import { canUseDutyPages, titleFor } from "../roles";

function useOptionalRole(): "operator" | "app_owner" | "platform_admin" | null {
  try {
    return useOptionalAuthUser()?.role ?? null;
  } catch {
    return null;
  }
}

function AdviceStatusTag({
  caseId,
  meta,
}: {
  caseId: string;
  meta: { readonly label: string; readonly tone: string };
}) {
  return (
    <span className="status-tag" data-tone={meta.tone} data-testid={`advice-status-${caseId}`}>
      {meta.label}
    </span>
  );
}

function HistoryRow({
  item,
  shortParts,
}: {
  item: JudgmentHistoryItem;
  shortParts?: ShortIdParts;
}) {
  const outcome = outcomeMeta(item.outcome);
  const adviceMeta = adviceStatusMeta(item.advice_status);
  const detailPath = `/judgments/${encodeURIComponent(item.case_id)}`;
  return (
    <tr>
      <td className="mono">
        <span className="case-id-cell">
          <Link to={detailPath}>
            <ShortId id={item.case_id} parts={shortParts} />
          </Link>
          <CopyCaseIdButton caseId={item.case_id} />
        </span>
      </td>
      <td className="mono">
        <TaipeiTime iso={item.resolved_at} />
        <p className="history-created-at muted">
          成案 <TaipeiTime iso={item.created_at} />
        </p>
      </td>
      <td>
        <span className="mono ip-nowrap" tabIndex={0}>
          {item.ip}
        </span>
        <p data-testid={`hits-${item.case_id}`}>
          命中 {item.hit_count} 次；最後 <TaipeiTime iso={item.last_hit_at} />
        </p>
      </td>
      <td>
        <span
          className="status-tag"
          data-tone={outcome.tone}
          data-testid={`outcome-${item.case_id}`}
        >
          {outcome.label}
        </span>
      </td>
      <AiReasonCell
        item={item}
        statusBadge={adviceMeta ? <AdviceStatusTag caseId={item.case_id} meta={adviceMeta} /> : undefined}
      />
      <ConfidenceCell item={item} />
      <td className="review-actions">
        <div className="row-actions">
          <Link className="btn btn-neutral-outline nowrap" to={detailPath}>
            查看詳情
          </Link>
        </div>
      </td>
    </tr>
  );
}

function HistoryTable({ items }: { items: JudgmentHistoryItem[] }) {
  const shortIds = resolveListShortIds(items.map((x) => x.case_id));
  return (
    <section className="card">
      <div className="review-table-wrap">
        <table className="review-table" data-testid="judgment-history-table">
          <colgroup>
            <col style={{ width: "144px" }} />
            <col style={{ width: "128px" }} />
            <col style={{ width: "160px" }} />
            <col style={{ width: "104px" }} />
            <col />
            <col style={{ width: "64px" }} />
            <col style={{ width: "104px" }} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">案件</th>
              <th scope="col">結案時間</th>
              <th scope="col">來源</th>
              <th scope="col">結果</th>
              <th scope="col" className="review-th-wrap">
                手法與 AI 理由
              </th>
              <th scope="col">信心</th>
              <th scope="col">動作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <HistoryRow key={item.case_id} item={item} shortParts={shortIds.get(item.case_id)} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function HistoryBody({
  view,
  onRetry,
}: {
  view: JudgmentHistoryView;
  onRetry: () => void;
}) {
  if (view.kind === "loading") return <p>載入中…</p>;
  if (view.kind === "auth") {
    return (
      <div data-testid="history-auth-error" className="card" role="alert">
        <p>{view.text}</p>
      </div>
    );
  }
  if (view.kind === "fail") {
    return (
      <div data-testid="history-error" className="card" role="alert">
        <p>{view.text}</p>
        <button type="button" className="btn" onClick={onRetry}>
          重試
        </button>
      </div>
    );
  }
  if (view.items.length === 0) {
    return (
      <div data-testid="empty-state" className="card">
        <p>尚無判斷紀錄</p>
      </div>
    );
  }
  return <HistoryTable items={view.items} />;
}

export function JudgmentHistoryPage() {
  const role = useOptionalRole();
  const isDuty = canUseDutyPages(role);
  const [tick, setTick] = useState(0);
  const [view, setView] = useState<JudgmentHistoryView>({ kind: "loading" });

  useEffect(() => {
    if (!isDuty) return;
    let cancelled = false;
    setView({ kind: "loading" });
    void fetchJudgmentHistory()
      .then((next) => {
        if (!cancelled) setView(next);
      })
      .catch(() => {
        if (!cancelled) setView({ kind: "fail", text: HISTORY_LOAD_ERROR });
      });
    return () => {
      cancelled = true;
    };
  }, [isDuty, tick]);

  const effectiveView: JudgmentHistoryView = isDuty
    ? view
    : { kind: "auth", text: role === null ? "未登入" : "權限不足" };

  return (
    <main className="review-page" data-testid="judgment-history-page">
      <p className="eyebrow">紀錄 / 判斷紀錄</p>
      <h1>{titleFor("/judgments/history")}</h1>
      <HistoryBody view={effectiveView} onRetry={() => setTick((n) => n + 1)} />
    </main>
  );
}
