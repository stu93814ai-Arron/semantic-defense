import { useEffect, useState, type ReactNode } from "react";
import type { CaseFactsResponse } from "@semantic-defense/contracts/browser";
import { CASE_FACTS_MAX_ITEMS, loadCaseFacts, type CaseFactsState } from "./caseFactsApi";
import {
  formatDstVariety,
  formatFlowCounts,
  formatInt,
  formatIntervals,
  formatTimeWindow,
  formatTraffic,
} from "./caseFactsFormat";

type Loaded = CaseFactsState | { kind: "loading" };

const FACT_LABELS = ["來源", "目的端", "時間窗", "連線數", "間隔", "上傳／下載", "目的變化"] as const;

function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="case-detail__fact">
      <div className="case-detail__k">{label}</div>
      <div className="case-detail__v">{children}</div>
    </div>
  );
}

function DstChipGroup({
  label,
  ariaLabel,
  items,
  total,
  unitLabel,
}: {
  label: string;
  ariaLabel: string;
  items: readonly string[];
  total: number;
  unitLabel: string;
}) {
  const shown = items.slice(0, CASE_FACTS_MAX_ITEMS);
  return (
    <div className="case-facts__group">
      <div className="case-facts__group-label">{label}</div>
      <div className="case-facts__chips-scroll" tabIndex={0} aria-label={ariaLabel}>
        <ul className="case-facts__chips">
          {shown.map((item) => (
            <li key={item} className="mono case-facts__chip">
              {item}
            </li>
          ))}
        </ul>
      </div>
      {total > shown.length ? (
        <p className="case-facts__trunc">
          僅顯示前 {formatInt(shown.length)} 筆，共 {formatInt(total)} {unitLabel}
        </p>
      ) : null}
    </div>
  );
}

function DestinationValue({ data }: { data: CaseFactsResponse }) {
  const ips = data.dst_ips ?? [];
  const ports = (data.dst_ports ?? []).map(String);
  if (ips.length === 0 && ports.length === 0) {
    return <span className="case-facts__muted">無資料</span>;
  }
  return (
    <div className="case-facts__dst">
      {ips.length > 0 ? (
        <DstChipGroup
          label="IP"
          ariaLabel="目的 IP 清單"
          items={ips}
          total={data.distinct_dst_ips ?? ips.length}
          unitLabel="個 IP"
        />
      ) : null}
      {ports.length > 0 ? (
        <DstChipGroup
          label="埠"
          ariaLabel="目的埠清單"
          items={ports}
          total={data.distinct_dst_ports ?? ports.length}
          unitLabel="個埠"
        />
      ) : null}
    </div>
  );
}

function NoWindowRows({ srcIp }: { srcIp: string }) {
  return (
    <>
      <p className="case-facts__muted">此案件無窗內流量紀錄</p>
      {FACT_LABELS.map((label, i) => (
        <FactRow key={label} label={label}>
          {i === 0 ? <span className="mono case-facts__ip">{srcIp}</span> : <span className="case-facts__muted">—</span>}
        </FactRow>
      ))}
    </>
  );
}

function FullFactsRows({ data }: { data: CaseFactsResponse }) {
  const intervals = formatIntervals(data);
  return (
    <>
      <FactRow label="來源">
        <span className="mono case-facts__ip">{data.src_ip}</span>
      </FactRow>
      <FactRow label="目的端">
        <DestinationValue data={data} />
      </FactRow>
      <FactRow label="時間窗">
        <time className="mono">{formatTimeWindow(data.window_start!, data.window_end!)}</time>
      </FactRow>
      <FactRow label="連線數">{formatFlowCounts(data.flow_count!, data.packet_count!)}</FactRow>
      <FactRow label="間隔">
        {intervals ?? <span className="case-facts__muted">單筆連線無間隔</span>}
      </FactRow>
      <FactRow label="上傳／下載">{formatTraffic(data.bytes_out!, data.bytes_in!)}</FactRow>
      <FactRow label="目的變化">
        {formatDstVariety(data.distinct_dst_ips!, data.distinct_dst_ports!, data.distinct_apps!)}
      </FactRow>
    </>
  );
}

function FactsBody({ state, onRetry }: { state: Loaded; onRetry: () => void }) {
  if (state.kind === "loading") return <p className="case-facts__muted">載入中…</p>;
  if (state.kind === "missing") return <p className="case-facts__muted">查無此案件的連線事實</p>;
  if (state.kind === "ok") {
    return state.hasWindow ? <FullFactsRows data={state.data} /> : <NoWindowRows srcIp={state.data.src_ip} />;
  }
  return (
    <>
      <p role="alert" className="case-decision__error">
        {state.kind === "contract" ? "回應格式不符契約" : "無法載入連線事實，請稍後再試"}
      </p>
      <button type="button" className="btn btn-neutral-outline" onClick={onRetry}>
        重試
      </button>
    </>
  );
}

/** 案件頁「連線事實」卡片。僅由 operator 的 JudgmentDetailPage 掛載；純文字渲染，不設 title。 */
export function CaseFactsCard({ caseId }: { caseId: string }) {
  const [state, setState] = useState<Loaded>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    void loadCaseFacts(caseId)
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch(() => {
        if (!cancelled) setState({ kind: "unavailable" });
      });
    return () => {
      cancelled = true;
    };
  }, [caseId, attempt]);

  return (
    <section className="card case-detail__facts" data-testid="case-facts" data-state={state.kind}>
      <h2>連線事實</h2>
      <FactsBody state={state} onRetry={() => setAttempt((n) => n + 1)} />
    </section>
  );
}
