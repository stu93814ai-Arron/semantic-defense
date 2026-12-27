import { z } from "zod";
import { AllowlistEntrySchema } from "./allowlist-entry.js";
import { BlocklistEntrySchema, type BlocklistEntry } from "./blocklist-entry.js";
import { AUTO_THRESHOLD, CASE_THRESHOLD } from "./flow-verdict.js";
import { CaseAdviceSchema } from "./intent-advice.js";
import { assertAllowlistCidr, assertIpOrCidr, isHostPrefix } from "./ip-cidr.js";
import { Reason, Rfc3339 } from "./primitives.js";

/**
 * 管理面 HTTP 契約（control-api ↔ console）：路徑常數與請求／回應本文。
 * 欄位只取自 PLAN-ADDENDUM-MONITOR §3／§7、V2 裁示；全部 strictObject，多欄位、缺欄位整份拒絕。
 * 角色（MONITOR §7a，A 組領航員裁示）：黑名單讀取／撤回、待審核准／退回＝operator；白名單 CRUD、門檻讀寫、自動上榜總開關＝platform_admin。
 */
export const ADMIN_API_PATHS = Object.freeze({
  thresholds: "/api/thresholds",
  autoList: "/api/settings/auto-list",
  blacklist: "/api/blacklist",
  blacklistRevoke: "/api/blacklist/:entryId/revoke",
  blacklistPending: "/api/blacklist/pending",
  blacklistPendingApprove: "/api/blacklist/pending/:caseId/approve",
  blacklistPendingReject: "/api/blacklist/pending/:caseId/reject",
  whitelist: "/api/whitelist",
  whitelistEntry: "/api/whitelist/:entryId",
  caseAdvice: "/api/cases/:caseId/advice",
  chatAudit: "/api/chat/audit",
  adminUsers: "/api/admin/users",
} as const);

/**
 * 自動上榜總開關；GET 回應與 PUT 請求同形。僅 { enabled: boolean }，strict，多欄／缺欄拒絕。
 * 角色：僅 platform_admin（A 組領航員裁示，未經使用者確認）。
 */
export const AutoListSettingSchema = z.strictObject({ enabled: z.boolean() });
export type AutoListSetting = z.infer<typeof AutoListSettingSchema>;

const Unit = z.number().finite().min(0).max(1);

/** 門檻上下限（總召裁示）：case 0.30–1、auto 0.70–1，且 case < auto（嚴格）。 */
export const THRESHOLD_BOUNDS = Object.freeze({
  case: Object.freeze({ min: 0.3, max: 1 }),
  auto: Object.freeze({ min: 0.7, max: 1 }),
});

/** 只驗結構（strictObject、兩個有限數）；不驗上下限。control-api 用它區分「結構錯誤」與「數值被拒」。 */
export const ThresholdsShapeSchema = z.strictObject({ case: z.number().finite(), auto: z.number().finite() });

export type ThresholdsViolation =
  | "case_below_min" | "case_above_max" | "auto_below_min" | "auto_above_max" | "case_not_below_auto";

/** 結構合法的門檻違反哪條數值規則；全符合 → null。 */
export function thresholdsViolation(t: { case: number; auto: number }): ThresholdsViolation | null {
  const B = THRESHOLD_BOUNDS;
  if (t.case < B.case.min) return "case_below_min";
  if (t.case > B.case.max) return "case_above_max";
  if (t.auto < B.auto.min) return "auto_below_min";
  if (t.auto > B.auto.max) return "auto_above_max";
  if (!(t.case < t.auto)) return "case_not_below_auto";
  return null;
}

/** 成案／自動上榜門檻；結構同 ThresholdsShapeSchema，另須符合 THRESHOLD_BOUNDS 與 case < auto。GET 回應與 PUT 請求同形。 */
export const ThresholdsSchema = ThresholdsShapeSchema.superRefine((t, ctx) => {
  const v = thresholdsViolation(t);
  if (v) ctx.addIssue({ code: "custom", message: v, path: [v.startsWith("auto") ? "auto" : "case"] });
});
export type Thresholds = z.infer<typeof ThresholdsSchema>;

/** 預設門檻（MONITOR §7：0.50 成案、0.90 自動）＝ flow-verdict 常數。 */
export const DEFAULT_THRESHOLDS: Readonly<Thresholds> = Object.freeze({ case: CASE_THRESHOLD, auto: AUTO_THRESHOLD });

/**
 * 黑名單待審候選：以 case_id 為鍵；ip 只收 /32、/128。
 * confidence＝累加期間的最高分；hit_count＝累加次數（≥1）；last_hit_at＝最後一次命中的伺服器時間（A 組領航員裁定 Q10）。
 * 到期（created_at + 24h）、狀態等只在 DB，不進契約。
 * B2（總召 2026-12-25 20:33／20:37）：選填 intent_class／model_score／explanation，界線重用 CaseAdviceSchema；缺席省略，不為 null。
 */
export const PendingCandidateSchema = z.strictObject({
  ip: z.string().refine((s) => assertIpOrCidr(s) && isHostPrefix(s), { message: "host_prefix" }),
  confidence: Unit,
  case_id: z.uuid(),
  created_at: Rfc3339,
  hit_count: z.number().int().min(1),
  last_hit_at: Rfc3339,
  intent_class: CaseAdviceSchema.shape.intent_class.unwrap().optional(),
  model_score: CaseAdviceSchema.shape.model_score.unwrap().optional(),
  explanation: CaseAdviceSchema.shape.explanation.unwrap().optional(),
});
export type PendingCandidate = z.infer<typeof PendingCandidateSchema>;
export const PendingCandidateListSchema = z.strictObject({ items: z.array(PendingCandidateSchema) });

/** 已上榜黑名單列表（GET blacklist）；撤回（POST blacklistRevoke）無本文，回應為更新後的黑名單項目。 */
export const BlocklistListSchema = z.strictObject({ items: z.array(BlocklistEntrySchema) });

/**
 * 待審核准（POST blacklistPendingApprove）無請求本文；成功回應重用既有 BlocklistEntry，不新增欄位。
 * 待審退回（POST blacklistPendingReject）無請求本文，成功為 204 無本文。
 * A 組領航員裁示（未經使用者確認）。
 */
export type BlacklistPendingApproveResponse = BlocklistEntry;


const ExpiresAt = z.union([Rfc3339, z.null()]);

/** 白名單新增：entry_id、created_by、created_at 由伺服端填；回應為白名單項目。 */
export const AllowlistCreateSchema = z.strictObject({
  cidr: z.string().refine(assertAllowlistCidr, { message: "allowlist_cidr" }),
  reason: Reason,
  expires_at: ExpiresAt,
});
export type AllowlistCreate = z.infer<typeof AllowlistCreateSchema>;

/** 白名單修改：cidr 不可改；reason、expires_at 皆必填（整份取代）。 */
export const AllowlistUpdateSchema = z.strictObject({ reason: Reason, expires_at: ExpiresAt });
export type AllowlistUpdate = z.infer<typeof AllowlistUpdateSchema>;

export const AllowlistListSchema = z.strictObject({ items: z.array(AllowlistEntrySchema) });

/**
 * 案件建議回應（GET caseAdvice）。rule_score 與 model_score 並列；thresholds 是唯讀快照。
 * 不設合併分數（總召 2026-12-02 裁示，O1／O2）。
 */
export const CaseAdviceResponseSchema = CaseAdviceSchema.extend({
  rule_score: Unit,
  thresholds: ThresholdsSchema,
});
export type CaseAdviceResponse = z.infer<typeof CaseAdviceResponseSchema>;

/**
 * GET /api/audit 列表筆數（A 組領航員裁示）。省略 limit 用預設；大於上限夾到上限；小於 1 夾到 1。
 * 總召 12/2 14:02 裁示：S1b 之前只加筆數上限，完整分頁留到第 9 階段。
 */
export const AUDIT_LIST_DEFAULT_LIMIT = 200;
export const AUDIT_LIST_MAX_LIMIT = 1000;

/**
 * 聊天稽核（總召 12/2 14:00 裁示）。只記動作與識別，不含聊天文字、模型輸出、IP、角色。
 * caseId 可省；多欄、缺欄、壞 uuid、壞動作整份拒絕。
 * UUID 驗過後轉小寫，大小寫不得拆成不同對話、請求或案件（資安 C1）。
 */
export const CHAT_AUDIT_ACTIONS = ["chat.opened", "chat.message_sent", "chat.closed"] as const;
const lowerUuid = z.uuid().transform((id) => id.toLowerCase());
export const ChatAuditRequestSchema = z.strictObject({
  conversationId: lowerUuid,
  caseId: lowerUuid.optional(),
  action: z.enum(CHAT_AUDIT_ACTIONS),
  clientRequestId: lowerUuid,
});
export type ChatAuditRequest = z.infer<typeof ChatAuditRequestSchema>;
export const ChatAuditResponseSchema = z.strictObject({
  accepted: z.literal(true),
  replay: z.boolean(),
});
export type ChatAuditResponse = z.infer<typeof ChatAuditResponseSchema>;

/**
 * 人員清單（GET adminUsers）。只含 id、username、role。
 * strict：password_hash 或其他多餘欄位整份拒絕。僅 platform_admin 可讀（總召 2026-12-14 Q4）。
 */
export const AdminUserSchema = z.strictObject({
  id: z.number().int().positive(),
  username: z.string(),
  role: z.enum(["operator", "app_owner", "platform_admin"]),
});
export type AdminUser = z.infer<typeof AdminUserSchema>;
export const AdminUserListSchema = z.strictObject({ items: z.array(AdminUserSchema) });
export type AdminUserList = z.infer<typeof AdminUserListSchema>;

/** 新建帳號（POST adminUsers）。密碼只在請求出現，回應不含密碼或雜湊。 */
export const AdminUserCreateSchema = z.strictObject({
  username: z.string().min(1),
  password: z.string().min(1),
  role: z.enum(["operator", "app_owner", "platform_admin"]),
});
export type AdminUserCreate = z.infer<typeof AdminUserCreateSchema>;
