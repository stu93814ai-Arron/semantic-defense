import {
  CASE_FACTS_MAX_ITEMS,
  CASE_FACTS_PATH,
  CaseFactsResponseSchema,
  type CaseFactsResponse,
} from "@semantic-defense/contracts/browser";
import { apiGet } from "../api";
import { isJudgmentCaseId } from "../routing/safeSegment";

/** 案件「連線事實」：operator 專用讀取與回應分類（fail-closed，不外洩後端錯誤細節）。 */
export type CaseFactsState =
  | { kind: "ok"; data: CaseFactsResponse; hasWindow: boolean }
  | { kind: "missing" }
  | { kind: "unavailable" }
  | { kind: "contract" };

export { CASE_FACTS_MAX_ITEMS };

/** 合法 caseId 才組路徑（沿用頁面既有守門），並以 encodeURIComponent 編碼。 */
export function caseFactsPath(caseId: string): string | null {
  if (!isJudgmentCaseId(caseId)) return null;
  return CASE_FACTS_PATH.replace(":caseId", encodeURIComponent(caseId));
}

function classifyOk(caseId: string, data: unknown): CaseFactsState {
  const parsed = CaseFactsResponseSchema.safeParse(data);
  if (!parsed.success || parsed.data.case_id !== caseId) return { kind: "contract" };
  return { kind: "ok", data: parsed.data, hasWindow: parsed.data.window_start !== undefined };
}

export function classifyCaseFacts(caseId: string, status: number, data: unknown): CaseFactsState {
  if (status === 404) return { kind: "missing" };
  if (status >= 200 && status < 300) return classifyOk(caseId, data);
  return { kind: "unavailable" };
}

export async function loadCaseFacts(caseId: string): Promise<CaseFactsState> {
  const path = caseFactsPath(caseId);
  if (!path) return { kind: "missing" };
  try {
    const r = await apiGet<unknown>(path);
    return classifyCaseFacts(caseId, r.status, r.data);
  } catch {
    return { kind: "unavailable" };
  }
}
