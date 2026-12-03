import {
  IntentModelOutputSchema, parseMonitorCaseSummary,
  type IntentModelOutput, type MonitorCaseSummary,
} from "@semantic-defense/contracts";
import type { IntentModel } from "./model.js";

/** 單次意圖呼叫的期限。到點就中止，不重試，也不加長。 */
const TIMEOUT_MS = 4_000;

export type IntentLogEntry = {
  status: "timeout" | "invalid" | "unavailable";
  error_code: "timeout" | "invalid" | "unavailable";
  message: string;
};

export type IntentRunResult =
  | { status: "ok"; error_code: null; output: IntentModelOutput; latency_ms: number }
  | {
    status: "timeout" | "invalid" | "unavailable";
    error_code: "timeout" | "invalid" | "unavailable";
    latency_ms: number;
  };

export type IntentLog = (entry: IntentLogEntry) => void;

type FailStatus = IntentLogEntry["status"];

function elapsed(start: number): number {
  const ms = Date.now() - start;
  return ms > 0 ? Math.trunc(ms) : 0;
}

function messageFor(status: FailStatus): string {
  if (status === "timeout") return "意圖建議逾時";
  if (status === "invalid") return "意圖建議無法採用";
  return "意圖建議暫不可用";
}

function failed(status: FailStatus, start: number): IntentRunResult {
  return { status, error_code: status, latency_ms: elapsed(start) };
}

function succeeded(output: IntentModelOutput, start: number): IntentRunResult {
  return { status: "ok", error_code: null, output, latency_ms: elapsed(start) };
}

function emit(log: IntentLog | undefined, status: FailStatus): void {
  if (!log) return;
  log({ status, error_code: status, message: messageFor(status) });
}

/** 只看驗證是否通過。不讀 schema 錯誤，避免把模型原文帶進 log。 */
function judged(raw: unknown, start: number): { row: IntentRunResult; failure: FailStatus | null } {
  const parsed = IntentModelOutputSchema.safeParse(raw);
  if (!parsed.success) return { row: failed("invalid", start), failure: "invalid" };
  return { row: succeeded(parsed.data, start), failure: null };
}

function unavailableNow(): IntentRunResult {
  return { status: "unavailable", error_code: "unavailable", latency_ms: 0 };
}

function arm(
  model: IntentModel, summary: MonitorCaseSummary, start: number, log: IntentLog | undefined,
): Promise<IntentRunResult> {
  const ac = new AbortController();
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise((resolve) => {
    const finish = (row: IntentRunResult, failure: FailStatus | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (failure) emit(log, failure);
      resolve(row);
    };
    timer = setTimeout(() => {
      ac.abort();
      finish(failed("timeout", start), "timeout");
    }, TIMEOUT_MS);
    Promise.resolve()
      .then(() => model.advise(summary, ac.signal))
      .then(
        (raw) => {
          const out = judged(raw, start);
          finish(out.row, out.failure);
        },
        () => finish(failed("unavailable", start), "unavailable"),
      );
  });
}

/**
 * 單次呼叫模型。輸入再驗一次，未過契約者不送出。
 * 4 秒到點以 AbortSignal 中止，不重試；之後才到的回傳直接丟掉。
 * 回傳只對到契約的狀態與固定錯誤碼。log 只有固定短句，不含模型原文。
 */
export function executeIntent(
  model: IntentModel, summary: MonitorCaseSummary, log?: IntentLog,
): Promise<IntentRunResult> {
  const start = Date.now();
  if (parseMonitorCaseSummary(summary).ok) return arm(model, summary, start, log);
  emit(log, "unavailable");
  return Promise.resolve(unavailableNow());
}
