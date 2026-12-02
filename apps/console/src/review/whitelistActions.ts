/**
 * 白名單頁的載入／送出／錯誤對應（自 WhitelistPage.tsx 抽出，行為不變）。
 * 只依賴 reviewSource 的介面，方便單元測試注入假來源；頁面只負責畫面與狀態。
 * 未登入（沒有 actorId）一律不送出；成功才呼叫 onChanged（頁面據以 refresh）。
 */
import type { reviewSource } from "./reviewSource";
import type { AllowlistItem } from "./types";

export type WhitelistSource = Pick<
  typeof reviewSource,
  "listWhitelist" | "createWhitelist" | "updateWhitelist" | "deleteWhitelist"
>;

export type ActionOutcome =
  | { status: "skipped" }
  | { status: "error"; message: string }
  | { status: "ok" };

export async function loadWhitelist(
  source: Pick<WhitelistSource, "listWhitelist">,
): Promise<{ items: AllowlistItem[]; error: string | null }> {
  const r = await source.listWhitelist();
  return r.ok ? { items: r.value, error: null } : { items: [], error: r.message };
}

export async function createWhitelistEntry(
  source: Pick<WhitelistSource, "createWhitelist">,
  actorId: string | undefined,
  input: { cidr: string; reason: string },
  onChanged: () => void,
): Promise<ActionOutcome> {
  if (!actorId) return { status: "skipped" };
  const r = await source.createWhitelist({ ...input, expires_at: null }, actorId);
  if (!r.ok) return { status: "error", message: r.message ?? "新增失敗" };
  onChanged();
  return { status: "ok" };
}

export async function updateWhitelistReason(
  source: Pick<WhitelistSource, "updateWhitelist">,
  actorId: string | undefined,
  item: AllowlistItem,
  reason: string,
  onChanged: () => void,
): Promise<ActionOutcome> {
  if (!actorId) return { status: "skipped" };
  const r = await source.updateWhitelist(item.entry_id, { reason, expires_at: item.expires_at }, actorId);
  if (!r.ok) return { status: "error", message: r.message ?? "更新失敗" };
  onChanged();
  return { status: "ok" };
}

/** 沿用原行為：送出後不看結果，一律 refresh，讓列表以後端為準。 */
export async function removeWhitelistEntry(
  source: Pick<WhitelistSource, "deleteWhitelist">,
  actorId: string | undefined,
  entryId: string,
  onChanged: () => void,
): Promise<{ status: "skipped" | "done" }> {
  if (!actorId) return { status: "skipped" };
  await source.deleteWhitelist(entryId, actorId);
  onChanged();
  return { status: "done" };
}
