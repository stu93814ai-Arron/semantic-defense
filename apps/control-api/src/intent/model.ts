import type { MonitorCaseSummary } from "@semantic-defense/contracts";

/** 控制面記入建議列的模型身分。省略時視為假模型。不採用 advise 回傳裡自報的名稱。 */
export type IntentModelIdentity = {
  readonly id: string;
  readonly version: string;
  readonly kind: "fake" | "local" | "grok";
};

/**
 * 意圖模型。只接受已驗證的案件摘要。
 * 回傳不受信，執行器必須用 IntentModelOutputSchema 嚴格驗證。
 * 沒有工具，也不自行連網或起子程序。
 */
export interface IntentModel {
  readonly identity?: IntentModelIdentity;
  advise(summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown>;
}
