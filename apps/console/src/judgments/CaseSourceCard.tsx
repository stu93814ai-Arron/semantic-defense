import { useEffect, useState } from "react";
import { loadCaseSource, type CaseSourceState } from "./caseSourceApi";

type Loaded = CaseSourceState | { kind: "loading" };

const PLAIN: Partial<Record<Loaded["kind"], string>> = {
  loading: "載入中…",
  empty: "近 7 天尚無來源資訊",
  unauthenticated: "未登入",
  forbidden: "權限不足",
  missing: "查無此案件的來源資訊",
};

function SourceList({ label, items, variant }: { label: string; items?: string[]; variant: "sni" | "cert" }) {
  return (
    <div className="case-detail__source-field">
      <h3>{label}</h3>
      {items ? (
        <ul className={`mono case-detail__source-${variant}`} tabIndex={0} aria-label={label}>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className="case-detail__source-muted">無資料</p>
      )}
    </div>
  );
}

function SourceBody({ state, onRetry }: { state: Loaded; onRetry: () => void }) {
  const plain = PLAIN[state.kind];
  if (plain) return <p className="case-detail__source-muted">{plain}</p>;
  if (state.kind === "ok") {
    return (
      <>
        <SourceList label="TLS SNI" items={state.data.tls_sni} variant="sni" />
        <SourceList label="TLS 伺服器憑證 SHA-256" items={state.data.tls_server_cert_sha256} variant="cert" />
      </>
    );
  }
  return (
    <>
      <p role="alert" className="case-decision__error">
        {state.kind === "contract" ? "回應格式不符契約" : "無法載入來源資訊，請稍後再試"}
      </p>
      <button type="button" className="btn btn-neutral-outline" onClick={onRetry}>
        重試
      </button>
    </>
  );
}

/** O5c：案件頁「來源資訊」卡片。只由 operator 的 JudgmentDetailPage 掛載；值純文字渲染，不設 title。 */
export function CaseSourceCard({ caseId }: { caseId: string }) {
  const [state, setState] = useState<Loaded>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    void loadCaseSource(caseId)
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
    <section className="card case-detail__source" data-testid="case-source" data-state={state.kind}>
      <h2>來源資訊</h2>
      <SourceBody state={state} onRetry={() => setAttempt((n) => n + 1)} />
    </section>
  );
}
