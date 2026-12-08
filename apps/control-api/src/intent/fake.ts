import type { IntentModelOutput, MonitorCaseSummary } from "@semantic-defense/contracts";
import type { IntentModel } from "./model.js";

/** 假模型模式。同一摘要在同一模式下永遠得到同一結果。慢於 4 秒固定等 5 秒。 */
export type FakeIntentMode = "ok" | "slow" | "malformed" | "throw";

const RAW = "RAW_MODEL_TEXT";
const SLOW_MS = 5_000;
type IntentClass = IntentModelOutput["intent_class"];

function digits(n: number): string {
  const text = String(Math.round(n));
  return text.length <= 6 ? text : "很多";
}

function milli(n: number): number {
  return Math.round(n * 1000);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * 相異 SNI 至少 6 才加 0.05（總召 12/9 04:19）。憑證指紋數不計。
 * SNI 項單獨不足以改變決策。日後模型分數接上成案或待審時，單靠這項加分不能跨過任何門檻。
 */
function sniBonus(summary: MonitorCaseSummary): number {
  if (!finiteNumber(summary.sni_distinct_count) || summary.sni_distinct_count < 6) return 0;
  if (!finiteNumber(summary.sni_missing_ratio)) return 0;
  return 0.05;
}

function withSni(base: number, summary: MonitorCaseSummary): number {
  const bonus = sniBonus(summary);
  if (bonus === 0) return base;
  const raised = Math.min(1, base + bonus);
  if (base < 0.9 && raised >= 0.9) return 0.899;
  return Math.round(raised * 1000) / 1000;
}

function scoreOf(summary: MonitorCaseSummary): number {
  const spread = summary.u / summary.n;
  const dyn = (summary.port_ranges.registered + summary.port_ranges.dynamic) / summary.n;
  const raw = 0.2 * Math.min(summary.n, 20) / 20
    + 0.35 * Math.min(spread, 1)
    + 0.2 * summary.s
    + (summary.h ? 0.15 : 0)
    + 0.1 * Math.min(dyn, 1);
  const unit = Math.min(1, Math.max(0, raw));
  return withSni(Math.round(unit * 1000) / 1000, summary);
}

function flood(summary: MonitorCaseSummary, spread: number): boolean {
  return summary.reasons.includes("n") && spread < 0.4 && summary.n >= 15;
}

function beacon(summary: MonitorCaseSummary): boolean {
  return summary.reasons.includes("s") && summary.s >= 0.4;
}

function benign(summary: MonitorCaseSummary, spread: number): boolean {
  return !summary.h && summary.s < 0.2 && spread < 0.25 && summary.confidence < 0.5
    && !summary.reasons.includes("u") && !summary.reasons.includes("h");
}

function classify(summary: MonitorCaseSummary): IntentClass {
  const spread = summary.u / summary.n;
  if (summary.reasons.includes("u") && spread >= 0.4) return "port_scan";
  if (flood(summary, spread)) return "connection_flood";
  if (summary.h || summary.reasons.includes("h")) return "repeated_probe";
  if (beacon(summary)) return "periodic_beacon";
  if (benign(summary, spread)) return "benign";
  return "unknown";
}

function listable(intent: IntentClass, score: number): boolean {
  return intent !== "benign" && score >= 0.5;
}

function ttlHours(score: number, list: boolean): number | null {
  if (!list) return null;
  return 1 + Math.round(score * 23);
}

function reasonLabel(reason: MonitorCaseSummary["reasons"][number]): string {
  if (reason === "n") return "連線量";
  if (reason === "u") return "埠分散";
  if (reason === "s") return "短連線";
  return "低封包";
}

function scopeText(scope: MonitorCaseSummary["src_scope"]): string {
  return scope === "private" ? "私網" : "公開範圍";
}

function lowPacket(h: boolean): string {
  return h ? "有低封包" : "無低封包";
}

function topOf(summary: MonitorCaseSummary): { port: number; count: number } {
  const row = summary.top_dst_ports[0];
  if (row) return { port: row.port, count: row.count };
  return { port: 0, count: 0 };
}

/** 說明只引用摘要既有欄位。不寫 case_id 與時間，避免冒號與網域形狀觸發契約拒絕。 */
function linesOf(summary: MonitorCaseSummary): string[] {
  const top = topOf(summary);
  const reasons = summary.reasons.map((reason) => reasonLabel(reason)).join("、");
  return [
    `連線 ${digits(summary.n)} 次，不同連接埠 ${digits(summary.u)} 個`,
    `短連線千分之 ${digits(milli(summary.s))}，規則信心千分之 ${digits(milli(summary.confidence))}`,
    `${lowPacket(summary.h)}，來源是${scopeText(summary.src_scope)}`,
    `特徵為${reasons}，主要連接埠 ${digits(top.port)} 出現 ${digits(top.count)} 次`,
  ];
}

function adviceOf(summary: MonitorCaseSummary): IntentModelOutput {
  const model_score = scoreOf(summary);
  const intent_class = classify(summary);
  const recommend_list = listable(intent_class, model_score);
  return {
    model_score,
    intent_class,
    recommend_list,
    suggested_ttl_hours: ttlHours(model_score, recommend_list),
    explanation: linesOf(summary),
  };
}

function malformed(output: IntentModelOutput): unknown {
  return { ...output, model_score: RAW, leaked: RAW };
}

function wait(output: IntentModelOutput, signal: AbortSignal): Promise<IntentModelOutput> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(output), SLOW_MS);
    signal.addEventListener("abort", () => {
      void signal.aborted;
    }, { once: true });
  });
}

export class FakeIntentModel implements IntentModel {
  readonly identity = { id: "fake-intent", version: "1", kind: "fake" as const };

  constructor(private readonly mode: FakeIntentMode = "ok") {}

  advise(summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown> {
    const output = adviceOf(summary);
    if (this.mode === "throw") return Promise.reject(new Error(RAW));
    if (this.mode === "malformed") return Promise.resolve(malformed(output));
    if (this.mode === "slow") return wait(output, signal);
    return Promise.resolve(output);
  }
}
