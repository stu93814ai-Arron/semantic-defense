import { z } from "zod";
import { PendingCandidateSchema } from "./admin-api.js";
import { CaseAdviceSchema } from "./intent-advice.js";
import { Rfc3339 } from "./primitives.js";

/**
 * B4 判斷列表／判斷紀錄／AI 狀態契約（總召裁示 2026-12-26 01:39，ask-g7pcoc）。
 * 路徑獨立於 ADMIN_API_PATHS。建議欄重用 PendingCandidateSchema：缺席省略、拒 null。
 * 判斷紀錄不含 resolved_by、TLS 欄位、摘要雜湊、使用者名稱。
 */

export const JUDGMENTS_PATHS = Object.freeze({
  judgments: "/api/judgments",
  judgmentsHistory: "/api/judgments/history",
  intentStatus: "/api/intent/status",
});

export const JUDGMENT_OUTCOMES = ["approved", "rejected", "expired", "auto_listed"] as const;
export type JudgmentOutcome = (typeof JUDGMENT_OUTCOMES)[number];

export const JudgmentItemSchema = PendingCandidateSchema;
export type JudgmentItem = z.infer<typeof JudgmentItemSchema>;
export const JudgmentListSchema = z.strictObject({ items: z.array(JudgmentItemSchema) });
export type JudgmentList = z.infer<typeof JudgmentListSchema>;

const ADVICE_STATUSES = ["ok", "timeout", "invalid", "unavailable", "not_ready"] as const;

export const JudgmentHistoryItemSchema = z.strictObject({
  case_id: PendingCandidateSchema.shape.case_id,
  ip: PendingCandidateSchema.shape.ip,
  confidence: PendingCandidateSchema.shape.confidence,
  hit_count: PendingCandidateSchema.shape.hit_count,
  created_at: PendingCandidateSchema.shape.created_at,
  last_hit_at: PendingCandidateSchema.shape.last_hit_at,
  outcome: z.enum(JUDGMENT_OUTCOMES),
  resolved_at: Rfc3339,
  advice_status: z.enum(ADVICE_STATUSES).optional(),
  intent_class: PendingCandidateSchema.shape.intent_class,
  model_score: PendingCandidateSchema.shape.model_score,
  explanation: PendingCandidateSchema.shape.explanation,
});
export type JudgmentHistoryItem = z.infer<typeof JudgmentHistoryItemSchema>;
export const JudgmentHistoryListSchema = z.strictObject({ items: z.array(JudgmentHistoryItemSchema) });
export type JudgmentHistoryList = z.infer<typeof JudgmentHistoryListSchema>;

const ModelIdentity = CaseAdviceSchema.shape.model.unwrap();

export const IntentStatusSchema = z.strictObject({
  enabled: z.boolean(),
  model: ModelIdentity.optional(),
});
export type IntentStatus = z.infer<typeof IntentStatusSchema>;
