import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth";
import { isPendingExpired } from "../review/demoStore";
import { reviewSource } from "../review/reviewSource";
import type { PendingCandidate } from "../review/types";
import { DemoDataMarker } from "../review/DemoDataMarker";
import type { AdminApiErr } from "../review/adminApi";
import { resolveListShortIds, type ShortIdParts } from "../caseId/shortId";
import { CopyCaseIdButton, ShortId } from "../caseId/ShortId";
import { truncateMessageSafe, UNREACHABLE_MESSAGE } from "../truncateMessage";
import {
  explanationLines,
  formatAiStatus,
  intentLabel,
  validIntent,
  validModelScore,
} from "../review/pendingAdvice";

const ACTION_FAILED_TEXT = "請求無法完成";

/** 動作結果標明案件；後端字串截斷 200 字，5xx／連不上一律固定前端文案。 */
type DecisionNotice = { caseId: string; text: string };

function decisionMessage(caseId: string, r: { ok: true } | AdminApiErr, okText: string): DecisionNotice {
  const text = r.ok
    ? okText
    : r.code === "backend_unreachable"
      ? UNREACHABLE_MESSAGE
      : truncateMessageSafe(r.message);
  return { caseId, text };
}

const TAIPEI_FMT = new Intl.DateTimeFormat("zh-TW", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** L2a-5：台北時間 YYYY-MM-DD HH:mm；無法解析時原樣回傳。 */
function formatTaipei(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const p: Record<string, string> = {};
  for (const part of TAIPEI_FMT.formatToParts(ms)) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** 設計師 cfead66 審查：日期與時間各自不換行，只在中間空格斷行；textContent 仍是「YYYY-MM-DD HH:mm」。 */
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

/** L2a-5：顯示台北時間，dateTime 與 title 保留原始 UTC ISO。 */
function TaipeiTime({ iso }: { iso: string }) {
  // L3c 項目 1：非字串輸入不丟錯，顯示安全 fallback「—」，不帶 dateTime／title。
  if (typeof iso !== "string") return <time>—</time>;
  return (
    <time dateTime={iso} title={iso}>
      <TaipeiParts iso={iso} />
    </time>
  );
}

function AiReasonCell({ item }: { item: PendingCandidate }) {
  const intent = validIntent(item.intent_class);
  const lines = explanationLines(item.explanation);
  if (!intent && lines.length === 0) {
    return (
      <td data-testid={`ai-reason-${item.case_id}`}>
        <span className="muted">AI 尚未啟用</span>
      </td>
    );
  }
  return (
    <td data-testid={`ai-reason-${item.case_id}`}>
      <div className="ai-reason-cell">
        {intent ? (
          <span className="ai-intent-tag" data-testid={`ai-intent-${item.case_id}`}>
            {intentLabel(intent)}
          </span>
        ) : null}
        {lines.length > 0 ? (
          <div className="ai-reason-body" tabIndex={0} aria-label="AI 理由">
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

function ConfidenceCell({ item }: { item: PendingCandidate }) {
  const modelScore = validModelScore(item.model_score);
  if (modelScore === undefined) {
    return <td className="mono">{item.confidence}</td>;
  }
  return (
    <td data-testid={`confidence-${item.case_id}`}>
      <div className="confidence-stack">
        <div className="confidence-pair" data-testid={`rule-score-${item.case_id}`}>
          <span className="confidence-label">規則</span>
          <span className="mono nowrap">{item.confidence}</span>
        </div>
        <div className="confidence-pair" data-testid={`model-score-${item.case_id}`}>
          <span className="confidence-label">模型</span>
          <span className="mono nowrap">{modelScore}</span>
        </div>
      </div>
    </td>
  );
}

function PendingRow(props: {
  item: PendingCandidate;
  shortParts?: ShortIdParts;
  now: string;
  busy: boolean;
  onApprove: (caseId: string) => void;
  onReject: (caseId: string) => void;
}) {
  const { item, shortParts, now, busy, onApprove, onReject } = props;
  const expired = isPendingExpired(item, now);
  return (
    <tr>
      <td className="mono">
        <span className="case-id-cell">
          <ShortId id={item.case_id} parts={shortParts} />
          <CopyCaseIdButton caseId={item.case_id} />
        </span>
      </td>
      <td className="mono"><TaipeiTime iso={item.created_at} /></td>
      <td>
        <span className="mono ip-nowrap" tabIndex={0}>{item.ip}</span>
        <p data-testid={`hits-${item.case_id}`}>
          命中 {item.hit_count} 次；最後 <TaipeiTime iso={item.last_hit_at} />
        </p>
      </td>
      <td>尚未接線</td>
      <AiReasonCell item={item} />
      <ConfidenceCell item={item} />
      <td>
        核准後封鎖 <wbr />
        <span className="nowrap">24 小時</span>
      </td>
      <td className="review-actions">
        <div className="row-actions">
          {expired ? (
            <p data-testid={`expired-${item.case_id}`} role="status">
              already_expired：此項目已到期
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            data-testid={`approve-${item.case_id}`}
            onClick={() => onApprove(item.case_id)}
            disabled={expired || busy}
          >
            核准
          </button>{" "}
          <button
            type="button"
            className="btn btn-danger-outline"
            data-testid={`reject-${item.case_id}`}
            onClick={() => onReject(item.case_id)}
            disabled={expired || busy}
          >
            駁回
          </button>
        </div>
      </td>
    </tr>
  );
}

/** C3：載入待審清單；tick 變更即重整。已取消的舊請求（成功或 reject）不覆蓋新狀態；reject 時 fail-closed。 */
function usePendingLoader(
  tick: number,
  setItems: (items: PendingCandidate[]) => void,
  setListError: (message: string | null) => void,
) {
  useEffect(() => {
    let cancelled = false;
    void reviewSource.listPending().then(
      (pending) => {
        if (cancelled) return;
        setItems(pending.ok ? pending.value : []);
        setListError(pending.ok ? null : pending.message);
      },
      () => {
        // C3：listPending 拋錯時 fail-closed：清空清單並顯示固定錯誤；已取消的舊請求不覆蓋新狀態。
        if (cancelled) return;
        setItems([]);
        setListError(UNREACHABLE_MESSAGE);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [tick, setItems, setListError]);
}

export function BlacklistReviewPage({ nowIso }: { nowIso?: string } = {}) {
  const { user } = useAuth();
  const [tick, setTick] = useState(0);
  const [message, setMessage] = useState<DecisionNotice | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [items, setItems] = useState<PendingCandidate[]>([]);
  // 逐列鎖定：每個進行中的案件各自鎖定，其他列仍可操作。
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const unreachable = reviewSource.isUnreachable();
  const now = nowIso ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  usePendingLoader(tick, setItems, setListError);

  function refresh() {
    setTick((n) => n + 1);
  }

  async function runDecision(
    caseId: string,
    act: (id: string) => Promise<{ ok: true } | AdminApiErr>,
    okText: string,
  ) {
    if (!user || inFlight.current.has(caseId)) return;
    inFlight.current.add(caseId);
    setBusyIds(new Set(inFlight.current));
    try {
      const r = await act(caseId);
      setMessage(decisionMessage(caseId, r, okText));
      refresh();
    } catch {
      // C3：動作拋錯時不留下 unhandled rejection，fail-closed 顯示固定錯誤（不採用例外內容）。
      setMessage({ caseId, text: ACTION_FAILED_TEXT });
    } finally {
      inFlight.current.delete(caseId);
      setBusyIds(new Set(inFlight.current));
    }
  }

  function onApprove(caseId: string) {
    void runDecision(caseId, (id) => reviewSource.approve(id), "已核准");
  }

  function onReject(caseId: string) {
    void runDecision(caseId, (id) => reviewSource.reject(id), "已退回");
  }

  return (
    <main className="review-page">
      <h1>黑名單審核</h1>
      <DemoDataMarker />
      <p className="review-banner card">
        <b>{items.length} 件待審</b>
        <span>信心範圍尚未接線。</span>
        <span data-testid="review-ai-status">{formatAiStatus(items)}</span>
      </p>
      <ReviewAlerts
        message={message}
        listError={listError}
        unreachable={unreachable}
        empty={items.length === 0}
      />
      <PendingList
        items={items}
        hidden={unreachable}
        now={now}
        busyIds={busyIds}
        onApprove={onApprove}
        onReject={onReject}
      />
    </main>
  );
}


/** 動作結果（review-status）與清單載入／重整錯誤（review-list-error）分開顯示，互不覆蓋。 */
function ReviewAlerts(props: {
  message: DecisionNotice | null;
  listError: string | null;
  unreachable: boolean;
  empty: boolean;
}) {
  return (
    <>
      {props.message ? (
        <p role="status" data-testid="review-status">
          案件 <ShortId id={props.message.caseId} />：{props.message.text}
        </p>
      ) : null}
      {props.listError && !props.unreachable ? (
        <p role="alert" data-testid="review-list-error">
          {props.listError}
        </p>
      ) : null}
      {props.unreachable ? (
        <div data-testid="backend-unreachable" className="card" role="alert">
          <p>{UNREACHABLE_MESSAGE}</p>
        </div>
      ) : null}
      {!props.unreachable && props.empty ? (
        <div data-testid="empty-state" className="card">
          <p>尚無待審黑名單</p>
        </div>
      ) : null}
    </>
  );
}

function PendingList(props: {
  items: PendingCandidate[];
  hidden: boolean;
  now: string;
  busyIds: ReadonlySet<string>;
  onApprove: (caseId: string) => void;
  onReject: (caseId: string) => void;
}) {
  if (props.hidden || props.items.length === 0) return null;
  const shortIds = resolveListShortIds(props.items.map((row) => row.case_id));
  return (
    <section className="card review-queue">
      <h2>待審佇列</h2>
      <div className="review-table-wrap">
        <table data-testid="blacklist-pending-list" className="review-table">
          <colgroup>
            {["144px", "128px", "160px", undefined, undefined, "64px", "120px", "176px"].map((w, i) => (
              <col key={i} style={w ? { width: w } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th>案件</th>
              <th>成案</th>
              <th>來源</th>
              <th>目的端</th>
              <th className="review-th-wrap">手法與 AI 理由</th>
              <th>信心</th>
              <th>期間</th>
              <th>動作</th>
            </tr>
          </thead>
          <tbody>
            {props.items.map((row) => (
              <PendingRow
                key={row.case_id}
                item={row}
                shortParts={shortIds.get(row.case_id)}
                now={props.now}
                busy={props.busyIds.has(row.case_id)}
                onApprove={props.onApprove}
                onReject={props.onReject}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
