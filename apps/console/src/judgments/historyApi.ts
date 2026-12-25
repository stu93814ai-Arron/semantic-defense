import {
  JUDGMENTS_PATHS,
  JudgmentHistoryListSchema,
  type JudgmentHistoryItem,
  type JudgmentOutcome,
} from "@semantic-defense/contracts/browser";
import { apiGet } from "../api";

export const HISTORY_LOAD_ERROR = "無法載入判斷紀錄";
export const HISTORY_FORMAT_ERROR = "回應格式不符契約";

export type StatusTone = "success" | "danger" | "warning" | "info" | "neutral";

export type StatusBadgeMeta = {
  readonly label: string;
  readonly tone: StatusTone;
};

export type HistoryAdviceStatus = NonNullable<JudgmentHistoryItem["advice_status"]>;

export function outcomeMeta(outcome: JudgmentOutcome): StatusBadgeMeta {
  switch (outcome) {
    case "approved":
      return { label: "已核准", tone: "success" };
    case "rejected":
      return { label: "已駁回", tone: "danger" };
    case "expired":
      return { label: "已到期", tone: "neutral" };
    case "auto_listed":
      return { label: "自動上榜", tone: "info" };
  }
}

export function adviceStatusMeta(status: HistoryAdviceStatus | undefined): StatusBadgeMeta | null {
  switch (status) {
    case "timeout":
      return { label: "AI 逾時", tone: "warning" };
    case "invalid":
      return { label: "AI 回應異常", tone: "warning" };
    case "unavailable":
      return { label: "AI 暫時無法使用", tone: "neutral" };
    case "not_ready":
      return { label: "AI 尚未產生建議", tone: "neutral" };
    case "ok":
    case undefined:
      return null;
  }
}

export type JudgmentHistoryView =
  | { kind: "loading" }
  | { kind: "ready"; items: JudgmentHistoryItem[] }
  | { kind: "auth"; text: string }
  | { kind: "fail"; text: string };

export function classifyJudgmentHistory(status: number, data: unknown): JudgmentHistoryView {
  if (status === 401) return { kind: "auth", text: "未登入" };
  if (status === 403) return { kind: "auth", text: "權限不足" };
  if (status !== 200) return { kind: "fail", text: HISTORY_LOAD_ERROR };
  const parsed = JudgmentHistoryListSchema.safeParse(data);
  if (!parsed.success) return { kind: "fail", text: HISTORY_FORMAT_ERROR };
  return { kind: "ready", items: parsed.data.items };
}

export async function fetchJudgmentHistory(): Promise<JudgmentHistoryView> {
  try {
    const r = await apiGet<unknown>(JUDGMENTS_PATHS.judgmentsHistory);
    return classifyJudgmentHistory(r.status, r.data);
  } catch {
    return { kind: "fail", text: HISTORY_LOAD_ERROR };
  }
}
