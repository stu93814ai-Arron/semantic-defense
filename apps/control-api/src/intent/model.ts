import type { MonitorCaseSummary } from "@semantic-defense/contracts";

/**
 * 意圖模型。只接受已驗證的案件摘要。
 * 回傳不受信，執行器必須用 IntentModelOutputSchema 嚴格驗證。
 * 沒有工具，也不自行連網或起子程序。
 */
export interface IntentModel {
  advise(summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown>;
}
