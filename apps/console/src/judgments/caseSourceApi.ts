import { CASE_SOURCE_PATH, CaseSourceResponseSchema, type CaseSourceResponse } from "@semantic-defense/contracts/browser";
import { apiGet } from "../api";
import { isJudgmentCaseId } from "../routing/safeSegment";

/** O5c 案件「來源資訊」：operator 專用讀取與回應分類（fail-closed，不外洩後端錯誤細節）。 */
export type CaseSourceState =
  | { kind: "ok"; data: CaseSourceResponse }
  | { kind: "empty" }
  | { kind: "unauthenticated" }
  | { kind: "forbidden" }
  | { kind: "missing" }
  | { kind: "unavailable" }
  | { kind: "contract" };

/** 合法 caseId 才組路徑（沿用頁面既有守門），並以 encodeURIComponent 編碼。 */
export function caseSourcePath(caseId: string): string | null {
  if (!isJudgmentCaseId(caseId)) return null;
  return CASE_SOURCE_PATH.replace(":caseId", encodeURIComponent(caseId));
}

function classifyOk(caseId: string, data: unknown): CaseSourceState {
  const parsed = CaseSourceResponseSchema.safeParse(data);
  if (!parsed.success || parsed.data.case_id !== caseId) return { kind: "contract" };
  const { tls_sni: sni, tls_server_cert_sha256: cert } = parsed.data;
  return sni || cert ? { kind: "ok", data: parsed.data } : { kind: "empty" };
}

export function classifyCaseSource(caseId: string, status: number, data: unknown): CaseSourceState {
  if (status === 401) return { kind: "unauthenticated" };
  if (status === 403) return { kind: "forbidden" };
  if (status === 404) return { kind: "missing" };
  if (status >= 200 && status < 300) return classifyOk(caseId, data);
  return { kind: "unavailable" };
}

export async function loadCaseSource(caseId: string): Promise<CaseSourceState> {
  const path = caseSourcePath(caseId);
  if (!path) return { kind: "missing" };
  try {
    const r = await apiGet<unknown>(path);
    return classifyCaseSource(caseId, r.status, r.data);
  } catch {
    return { kind: "unavailable" };
  }
}
