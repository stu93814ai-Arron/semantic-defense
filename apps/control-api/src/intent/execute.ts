import {
  IntentModelOutputSchema, parseMonitorCaseSummary,
  type IntentModelOutput, type MonitorCaseSummary,
} from "@semantic-defense/contracts";
import type { IntentModel } from "./model.js";

/** 單次意圖呼叫的期限。到點就中止，不重試，也不加長。通道逾時必須用同一個值。 */
export const INTENT_TIMEOUT_MS = 4_000;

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
export type ExecuteIntentOpts = { signal?: AbortSignal };

/** 結果 promise 到點就落定；settled 要等 advise 自己結束，通道租約跟這一個。 */
export type IntentCall = Promise<IntentRunResult> & { readonly settled: Promise<void> };

type FailStatus = IntentLogEntry["status"];
type Finish = (row: IntentRunResult, failure: FailStatus | null) => void;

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

/** 呼叫端的 promise 已 resolve 之後才記。log 丟例外就吞掉，避免這次呼叫停住。 */
function emit(log: IntentLog | undefined, status: FailStatus): void {
  if (!log) return;
  try {
    log({ status, error_code: status, message: messageFor(status) });
  } catch {
    // 紀錄失敗不得變成未捕捉例外，也不得讓 promise 不落定。
  }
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

function openGuard(): () => boolean {
  let settled = false;
  return () => {
    if (settled) return true;
    settled = true;
    return false;
  };
}

function finishOf(
  resolve: (row: IntentRunResult) => void, log: IntentLog | undefined, taken: () => boolean, clear?: () => void,
): Finish {
  return (row, failure) => {
    if (taken()) return;
    clear?.();
    resolve(row);
    if (failure) emit(log, failure);
  };
}

function adviseCall(model: IntentModel, summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown> {
  return Promise.resolve().then(() => model.advise(summary, signal));
}

function followAdvise(pending: Promise<unknown>, start: number, finish: Finish, detach: () => void): void {
  void pending.then(
    (raw) => {
      detach();
      const out = judged(raw, start);
      finish(out.row, out.failure);
    },
    () => {
      detach();
      finish(failed("unavailable", start), "unavailable");
    },
  );
}

function asCall(result: Promise<IntentRunResult>, pending: Promise<unknown>): IntentCall {
  const settled = pending.then(() => undefined, () => undefined);
  return Object.assign(result, { settled });
}

function arm(
  model: IntentModel, summary: MonitorCaseSummary, start: number, log: IntentLog | undefined,
): IntentCall {
  const ac = new AbortController();
  const taken = openGuard();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<unknown> = Promise.resolve();
  const result = new Promise<IntentRunResult>((resolve) => {
    const finish = finishOf(resolve, log, taken, () => { clearTimeout(timer); });
    timer = setTimeout(() => {
      ac.abort();
      finish(failed("timeout", start), "timeout");
    }, INTENT_TIMEOUT_MS);
    pending = adviseCall(model, summary, ac.signal);
    followAdvise(pending, start, finish, () => undefined);
  });
  return asCall(result, pending);
}

function armSignaled(
  model: IntentModel, summary: MonitorCaseSummary, start: number, log: IntentLog | undefined, signal: AbortSignal,
): IntentCall {
  const taken = openGuard();
  let pending: Promise<unknown> = Promise.resolve();
  const result = new Promise<IntentRunResult>((resolve) => {
    const finish = finishOf(resolve, log, taken);
    const onAbort = (): void => { finish(failed("timeout", start), "timeout"); };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    pending = adviseCall(model, summary, signal);
    followAdvise(pending, start, finish, () => { signal.removeEventListener("abort", onAbort); });
  });
  return asCall(result, pending);
}

function unavailableEarly(log: IntentLog | undefined): IntentCall {
  const result = Promise.resolve(unavailableNow()).then((value) => {
    emit(log, "unavailable");
    return value;
  });
  return asCall(result, Promise.resolve());
}

/**
 * 單次呼叫模型。輸入再驗一次，未過契約者不送出。
 * 沒有 signal 時自己用 INTENT_TIMEOUT_MS 中止，不重試；之後才到的回傳直接丟掉。
 * 有 signal 時不再自建計時器或 AbortController，中止即 timeout。
 * 回傳的結果到點就落定；settled 要等 advise 結束，忽略中止的工作就一直占著。
 * 回傳只對到契約的狀態與固定錯誤碼。log 只有固定短句，不含模型原文。
 * log 丟例外仍 resolve（先 resolve 再記，記的例外吞掉）。
 */
export function executeIntent(
  model: IntentModel, summary: MonitorCaseSummary, log?: IntentLog, opts?: ExecuteIntentOpts,
): IntentCall {
  const start = Date.now();
  if (!parseMonitorCaseSummary(summary).ok) return unavailableEarly(log);
  if (opts?.signal) return armSignaled(model, summary, start, log, opts.signal);
  return arm(model, summary, start, log);
}
