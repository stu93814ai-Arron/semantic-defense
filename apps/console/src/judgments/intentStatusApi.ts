import {
  JUDGMENTS_PATHS,
  IntentStatusSchema,
  type IntentStatus,
} from "@semantic-defense/contracts/browser";
import { apiGet } from "../api";

export const INTENT_STATUS_ERROR = "AI 引擎狀態無法取得";

export type IntentStatusResult =
  | { status: "ok"; value: IntentStatus }
  | { status: "err"; message: string };

export function classifyIntentStatus(status: number, data: unknown): IntentStatusResult {
  if (status !== 200) return { status: "err", message: INTENT_STATUS_ERROR };
  const parsed = IntentStatusSchema.safeParse(data);
  if (!parsed.success) return { status: "err", message: INTENT_STATUS_ERROR };
  return { status: "ok", value: parsed.data };
}

export async function fetchIntentStatus(): Promise<IntentStatusResult> {
  try {
    const r = await apiGet<unknown>(JUDGMENTS_PATHS.intentStatus);
    return classifyIntentStatus(r.status, r.data);
  } catch {
    return { status: "err", message: INTENT_STATUS_ERROR };
  }
}
