/**
 * 假模型標示：頁面橫幅 + AI 卡徽章。F2／F5 同頁沿用本元件，不要各片自行判斷。
 * 範圍：橫幅、徽章，以及呼叫端在 <main> 上設的 data-model-kind。不改 AppChrome／導覽列。
 */
export function FakeModelBanner() {
  return (
    <p className="banner-fake" data-testid="fake-model-banner" role="status">
      假模型：本頁的 AI 內容來自測試用假模型，不代表真實判斷。
    </p>
  );
}

export function FakeModelBadge() {
  return (
    <span className="badge-fake" data-testid="fake-model-badge">
      假模型
    </span>
  );
}
