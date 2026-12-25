import { useEffect, useRef, useState } from "react";
import { shortIdParts, type ShortIdParts } from "./shortId";

const COPY_FEEDBACK_MS = 2000;

export function ShortId({ id, parts }: { id: string; parts?: ShortIdParts }) {
  const p = parts ?? shortIdParts(id);
  if (!p.truncated) return <>{p.head}</>;
  return (
    <>
      {p.head}
      <span aria-hidden="true">…</span>
    </>
  );
}

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" focusable="false">
      <rect x="5" y="5" width="8" height="9" rx="1" />
      <path d="M3 11V3a1 1 0 0 1 1-1h6" />
    </svg>
  );
}

export function CopyCaseIdButton({ caseId }: { caseId: string }) {
  const [status, setStatus] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  async function onCopy() {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard_unavailable");
      await navigator.clipboard.writeText(caseId);
      setStatus("已複製");
    } catch {
      setStatus("無法複製");
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setStatus("");
    }, COPY_FEEDBACK_MS);
  }

  return (
    <span className="copy-id-wrap">
      <button type="button" className="copy-id-btn" aria-label="複製完整案件編號" onClick={() => void onCopy()}>
        <CopyIcon />
      </button>
      {status ? (
        <span className="copy-id-status" role="status" aria-live="polite">
          {status}
        </span>
      ) : null}
    </span>
  );
}
