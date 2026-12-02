/**
 * F3 案件助理的假回覆（純函式）。只複述畫面上已有的內容（規則分數、模型建議、白話說明；
 * 連線事實目前尚未接線），並重申不能代為封鎖／核准。不呼叫任何模型，也不讀使用者提問的內容。
 */
import { INTENT_LABELS, type AdviceOutput, type CaseAdvice } from "./caseAdvice";

export const CHAT_INPUT_MAX = 500;
export const NO_ACTION_LINE = "我只能複述畫面上的分數與建議，不能代為封鎖／核准；是否核准或駁回，需由人員按下並確認。";

function adviceLines(out: AdviceOutput): string[] {
  const recommend = out.recommendList
    ? `建議列入待審${out.ttlHours === null ? "" : `，建議期限 ${out.ttlHours} 小時（僅供參考）`}`
    : "不建議列入待審";
  const lines = [`模型分數 ${out.modelScore}，意圖分類「${INTENT_LABELS[out.intentClass]}」；${recommend}。`];
  if (out.explanation) lines.push(`說明：${out.explanation.join("；")}。`);
  return lines;
}

export function aiChatReply(ctx: { caseId: string | null; advice: CaseAdvice | null }): string | null {
  const { caseId, advice } = ctx;
  if (!caseId || !advice) return null;
  const lines = [`案件 ${caseId}：規則分數 ${advice.ruleScore}。`];
  if (advice.output) lines.push(...adviceLines(advice.output));
  else lines.push("AI 尚無結果，本案只使用規則分數。");
  lines.push("連線事實尚未接線，我不補充畫面以外的資訊。", NO_ACTION_LINE);
  return lines.join("\n");
}
