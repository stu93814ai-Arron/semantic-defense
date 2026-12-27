/**
 * 瀏覽器安全入口（`@semantic-defense/contracts/browser`）。
 * 本檔與其所有傳遞依賴不得引用 `node:` 或其他 node 內建（crypto、net…）；見 test/browser-entry.test.ts。
 * 轉出供 console 使用的：ip-cidr 公開 API、管理面 HTTP 契約（路徑常數、門檻、黑白名單與待審候選 schema、自動上榜設定、
 * 人員清單、聊天稽核；自動上榜開關 UI 尚為 B 組殘件）、意圖建議的顯示名、回應 schema 與 fixtures。與主入口為同一實作。
 */
export { parseCidr, assertIpOrCidr, assertAllowlistCidr, isHostPrefix } from "./ip-cidr.js";
export type { ParsedCidr } from "./ip-cidr.js";
export {
  ADMIN_API_PATHS, THRESHOLD_BOUNDS, ThresholdsSchema, thresholdsViolation,
  AutoListSettingSchema, PendingCandidateSchema, PendingCandidateListSchema, BlocklistListSchema,
  AllowlistCreateSchema, AllowlistUpdateSchema, AllowlistListSchema,
  AdminUserSchema, AdminUserListSchema, AdminUserCreateSchema,
} from "./admin-api.js";
export type {
  Thresholds, ThresholdsViolation, AutoListSetting, PendingCandidate, AllowlistCreate, AllowlistUpdate,
  AdminUser, AdminUserList, AdminUserCreate,
} from "./admin-api.js";
export { BlocklistEntrySchema } from "./blocklist-entry.js";
export type { BlocklistEntry } from "./blocklist-entry.js";
export { AllowlistEntrySchema } from "./allowlist-entry.js";
export type { AllowlistEntry } from "./allowlist-entry.js";
export { INTENT_CLASS_LABELS } from "./intent-advice.js";
export { CaseAdviceResponseSchema } from "./admin-api.js";
export type { CaseAdviceResponse } from "./admin-api.js";
export { ChatAuditRequestSchema, ChatAuditResponseSchema, CHAT_AUDIT_ACTIONS } from "./admin-api.js";
export type { ChatAuditRequest, ChatAuditResponse } from "./admin-api.js";
export { CASE_ADVICE_FIXTURES } from "./case-advice-fixtures.js";
export { CASE_SOURCE_PATH, CASE_SOURCE_MAX_ITEMS, CaseSourceResponseSchema } from "./case-source.js";
export type { CaseSourceResponse } from "./case-source.js";
export { CASE_FACTS_PATH, CASE_FACTS_MAX_ITEMS, CaseFactsResponseSchema } from "./case-facts.js";
export type { CaseFactsResponse } from "./case-facts.js";
export {
  JUDGMENTS_PATHS, JUDGMENT_OUTCOMES, JudgmentItemSchema, JudgmentListSchema,
  JudgmentHistoryItemSchema, JudgmentHistoryListSchema, IntentStatusSchema,
} from "./judgments.js";
export type {
  JudgmentOutcome, JudgmentItem, JudgmentList, JudgmentHistoryItem, JudgmentHistoryList, IntentStatus,
} from "./judgments.js";
