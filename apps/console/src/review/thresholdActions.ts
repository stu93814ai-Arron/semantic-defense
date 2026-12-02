/**
 * 判定設定區塊的門檻載入／儲存（自 WhitelistThresholdSection.tsx 抽出，行為不變）。
 * 未登入不送出；儲存成功才呼叫 onSaved（區塊據以重新載入並通知頁面 refresh）。
 */
import type { reviewSource } from "./reviewSource";
import type { Thresholds } from "./thresholds";

export type SaveThresholdsResult = { ok: false; message: string } | { ok: true; notice: string };

export async function loadThresholds(
  source: Pick<typeof reviewSource, "getThresholds">,
): Promise<Thresholds | null> {
  const r = await source.getThresholds();
  return r.ok ? r.value : null;
}

export async function saveThresholds(
  source: Pick<typeof reviewSource, "updateThresholds">,
  actorId: string | undefined,
  next: Thresholds,
  onSaved: () => void,
): Promise<SaveThresholdsResult> {
  if (!actorId) return { ok: false, message: "未登入" };
  const r = await source.updateThresholds(next, actorId);
  if (!r.ok) return { ok: false, message: r.message ?? "更新失敗" };
  onSaved();
  return { ok: true, notice: "已更新門檻（已寫入稽核）" };
}
