import { INTENT_LABELS, type IntentClass } from "../judgments/caseAdvice";
import type { PendingCandidate } from "./types";

/** 取得合法的非空手法字串；非字串或空白回 undefined（fail-closed）。 */
export function validIntent(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** 沿用既有 INTENT_LABELS 顯示 6 類繁中名稱；未知字串（含原型鍵）純文字原樣顯示。 */
export function intentLabel(intentClass: string): string {
  if (Object.prototype.hasOwnProperty.call(INTENT_LABELS, intentClass)) {
    return INTENT_LABELS[intentClass as IntentClass];
  }
  return intentClass;
}

/** 僅接受 [0, 1] 有限模型分數，其餘 fail-closed 回 undefined。 */
export function validModelScore(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

/** 取得有效的 AI 理由字串列；非陣列或空字串項皆過濾。 */
export function explanationLines(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((line): line is string => typeof line === "string" && line.length > 0);
}

/** 待審項目是否帶有任一有效 AI 欄位（intent_class／model_score／explanation）。 */
export function hasAiAdvice(item: PendingCandidate): boolean {
  return (
    validIntent(item.intent_class) !== undefined ||
    validModelScore(item.model_score) !== undefined ||
    explanationLines(item.explanation).length > 0
  );
}

/** 頂部 review-banner 的 AI 狀態文案；無項目或全無 AI 欄位維持「AI 尚未啟用」。 */
export function formatAiStatus(items: readonly PendingCandidate[]): string {
  if (items.length === 0) return "AI 尚未啟用";
  const withAi = items.filter(hasAiAdvice).length;
  if (withAi === 0) return "AI 尚未啟用";
  return `AI 建議已接線（${withAi}／${items.length} 筆）`;
}
