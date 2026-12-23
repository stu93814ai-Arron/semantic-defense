/**
 * 案件頁「規則分數＋模型建議」的解析。欄位名與 GET /api/cases/:caseId/advice 契約一致：
 * 扁平本文 { status, error_code, model, model_score, intent_class, recommend_list,
 * suggested_ttl_hours, explanation, rule_score, thresholds, … }。
 * model.kind 只收契約的 fake／local／grok；狀態只收 ok／timeout／invalid／unavailable。
 * 原則：規則分數與模型分數並列、不合併；任何畸形的建議整份作廢（fail-closed）；
 * 前端絕不依分數或門檻推導建議。
 */

export const INTENT_CLASSES = [
  "port_scan",
  "connection_flood",
  "repeated_probe",
  "periodic_beacon",
  "benign",
  "unknown",
] as const;
export type IntentClass = (typeof INTENT_CLASSES)[number];

export type AdviceStatus = "ok" | "timeout" | "invalid" | "unavailable";
export type ModelKind = "fake" | "local" | "grok";

export type AdviceModel = { id: string; version: string; kind: ModelKind };
export type AdviceOutput = {
  modelScore: number;
  intentClass: IntentClass;
  recommendList: boolean;
  ttlHours: number | null;
  explanation: string[] | null;
};
export type CaseAdvice = {
  ruleScore: number;
  status: AdviceStatus;
  model?: AdviceModel;
  /** 只有 status 為 ok 才有值。 */
  output?: AdviceOutput;
};

const EXPLANATION_MAX_ITEMS = 4;
const EXPLANATION_MAX_CHARS = 120;
const FAILED: readonly AdviceStatus[] = ["timeout", "invalid", "unavailable"];

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unit(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

const MODEL_KINDS: readonly string[] = ["fake", "local", "grok"];

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max;
}

function modelOf(value: unknown): AdviceModel | null {
  if (!isRec(value)) return null;
  const { id, version, kind } = value;
  if (!boundedText(id, 64) || !boundedText(version, 32)) return null;
  if (typeof kind !== "string" || !MODEL_KINDS.includes(kind)) return null;
  return { id, version, kind: kind as ModelKind };
}

function explanationOf(value: unknown): string[] | null | undefined {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length < 1 || value.length > EXPLANATION_MAX_ITEMS) return undefined;
  const ok = value.every((s) => typeof s === "string" && s.trim().length > 0 && [...s].length <= EXPLANATION_MAX_CHARS);
  return ok ? (value as string[]) : undefined;
}

function ttlOf(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 24 ? value : undefined;
}

function outputOf(value: Rec): AdviceOutput | null {
  const modelScore = unit(value.model_score);
  const intentClass = INTENT_CLASSES.find((c) => c === value.intent_class);
  const recommendList = value.recommend_list;
  const ttlHours = ttlOf(value.suggested_ttl_hours);
  const explanation = explanationOf(value.explanation);
  if (modelScore === null || !intentClass || typeof recommendList !== "boolean") return null;
  if (ttlHours === undefined || explanation === undefined) return null;
  // 跨欄一致：benign 不建議列入；不建議列入 ⇔ 無建議期限。
  if (intentClass === "benign" && recommendList) return null;
  if (recommendList === (ttlHours === null)) return null;
  return { modelScore, intentClass, recommendList, ttlHours, explanation };
}

function failedEmpty(raw: Rec, status: AdviceStatus): boolean {
  return raw.error_code === status && raw.model === null && raw.model_score === null
    && raw.intent_class === null && raw.recommend_list === null
    && raw.suggested_ttl_hours === null && raw.explanation === null;
}

function adviceOf(raw: Rec, ruleScore: number): CaseAdvice {
  // 建議作廢（畸形或未知狀態）時，model 本身合法就保留，讓 kind=fake 仍能標示「假模型」。
  const model = modelOf(raw.model);
  const kept = model ? { model } : {};
  const status = raw.status;
  if (typeof status === "string" && FAILED.includes(status as AdviceStatus)) {
    return failedEmpty(raw, status as AdviceStatus)
      ? { ruleScore, status: status as AdviceStatus }
      : { ruleScore, status: "invalid", ...kept };
  }
  const output = status === "ok" && raw.error_code === null ? outputOf(raw) : null;
  if (status === "ok" && model && output) return { ruleScore, status: "ok", model, output };
  return { ruleScore, status: "invalid", ...kept };
}

/** 沒有可用的規則分數就回 null（維持占位）；建議畸形則作廢（只留規則分數，model 合法則保留）。 */
export function parseCaseAdvice(raw: unknown): CaseAdvice | null {
  if (!isRec(raw)) return null;
  const ruleScore = unit(raw.rule_score);
  if (ruleScore === null) return null;
  return adviceOf(raw, ruleScore);
}

/** 意圖分類的繁中顯示名稱（前端顯示用，封閉集合）。 */
export const INTENT_LABELS: Record<IntentClass, string> = {
  port_scan: "連接埠掃描",
  connection_flood: "連線洪水",
  repeated_probe: "重複探測",
  periodic_beacon: "週期性信標",
  benign: "疑似正常",
  unknown: "無法判定",
};
