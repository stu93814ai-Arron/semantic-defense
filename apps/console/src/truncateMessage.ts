/** C3：後端無法連線時的固定前端文案（原分散於 BlacklistReviewPage、DashboardPage、JudgmentDetailPage、adminApi）。 */
export const UNREACHABLE_MESSAGE = "後端無法連線，請稍後再試";

/** C3：後端訊息顯示上限（UTF-16 code unit）。 */
export const BACKEND_MESSAGE_MAX = 200;

/**
 * C3：截斷至最多 max 個 UTF-16 code unit，且不切斷 surrogate pair。
 * 若截點剛好落在 high surrogate 之後，捨去該 high surrogate（結果為 max - 1 個 code unit）。
 */
export function truncateMessageSafe(text: string, max: number = BACKEND_MESSAGE_MAX): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return splitsPair ? cut.slice(0, -1) : cut;
}
