import { z } from "zod";
import { isLdhHostname } from "./tls-sni.js";

/**
 * 案件來源資訊（總召 2026-12-25 15:15／15:16 裁示）。
 * operator 專用。tls_sni／tls_server_cert_sha256 可省略；沒有資料時鍵不出現（不回 null）。
 * 兩欄皆為去重、字典序排序之陣列，1–CASE_SOURCE_MAX_ITEMS 筆。
 */
export const CASE_SOURCE_PATH = "/api/cases/:caseId/source" as const;
export const CASE_SOURCE_MAX_ITEMS = 50;

export const CaseSourceResponseSchema = z.strictObject({
  case_id: z.uuid(),
  tls_sni: z.array(z.string().refine(isLdhHostname, { message: "ldh" })).min(1).max(CASE_SOURCE_MAX_ITEMS).optional(),
  tls_server_cert_sha256: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(CASE_SOURCE_MAX_ITEMS).optional(),
});
export type CaseSourceResponse = z.infer<typeof CaseSourceResponseSchema>;
