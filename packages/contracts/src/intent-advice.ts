import { z } from "zod";
import { Rfc3339 } from "./primitives.js";

/**
 * 意圖建議契約（總召 2026-12-02 14:00 裁示）。
 * 模型回傳不受信。說明文字不合就整份作廢、不清洗；URL／IP 只在偵測副本上判斷，儲存仍須為 NFC。
 * 偵測副本是 NFKC 加小寫，並把「。」與「｡」換成「.」。Cc／Cf／Zl／Zp 與 Default_Ignorable 整行拒收。
 * 「12:30:45」會被寬鬆 IPv6 冒號規則整份作廢，這是安全方向。
 */

export const INTENT_CLASSES = [
  "port_scan", "connection_flood", "repeated_probe", "periodic_beacon", "benign", "unknown",
] as const;
export const INTENT_CLASS_LABELS = Object.freeze({
  port_scan: "連接埠掃描",
  connection_flood: "連線洪水",
  repeated_probe: "重複探測",
  periodic_beacon: "週期性信標",
  benign: "疑似正常",
  unknown: "無法判定",
} as const satisfies Record<(typeof INTENT_CLASSES)[number], string>);

export const MODEL_KINDS = ["fake", "local", "grok"] as const;
export const CASE_ADVICE_STATUSES = ["ok", "timeout", "invalid", "unavailable"] as const;
export const CASE_ADVICE_ERROR_CODES = ["timeout", "invalid", "unavailable"] as const;

const Unit = z.number().finite().min(0).max(1);
const IntentClass = z.enum(INTENT_CLASSES);
const Ttl = z.number().int().min(1).max(24);
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const HAN = /\p{Script=Han}/u;
const SCHEME = /[a-z][a-z0-9+.-]{0,31}:\/\//;

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}
function isAlpha(c: string): boolean {
  return c >= "a" && c <= "z";
}
function isHex(c: string): boolean {
  return isDigit(c) || (c >= "a" && c <= "f");
}

function loneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0xd800 || c > 0xdfff) continue;
    if (c >= 0xdc00) return true;
    const n = s.charCodeAt(i + 1);
    if (!(n >= 0xdc00 && n <= 0xdfff)) return true;
    i += 1;
  }
  return false;
}

function hasScheme(s: string): boolean {
  return SCHEME.test(s);
}

function readGroup(s: string, i: number): number {
  let n = 0;
  let at = i;
  while (at < s.length && isDigit(s.charAt(at)) && n < 10) {
    at += 1;
    n += 1;
  }
  return n === 0 ? -1 : at;
}

function readQuad(s: string, i: number): number {
  let at = i;
  for (let g = 0; g < 4; g += 1) {
    const next = readGroup(s, at);
    if (next < 0) return -1;
    at = next;
    if (g < 3) {
      if (s.charAt(at) !== ".") return -1;
      at += 1;
    }
  }
  return at;
}

/** 四段數字，每段 1–10 位（不要求 0–255）。全形數字在偵測副本已折成 ASCII。 */
function hasQuad(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    if (!isDigit(s.charAt(i))) continue;
    if (i > 0 && isDigit(s.charAt(i - 1))) continue;
    const end = readQuad(s, i);
    if (end !== -1 && (end === s.length || !isDigit(s.charAt(end)))) return true;
  }
  return false;
}

function looseToken(token: string): boolean {
  let colons = 0;
  let hex = 0;
  for (const c of token) {
    if (isHex(c)) {
      hex += 1;
      if (hex > 4) return false;
    } else {
      colons += 1;
      hex = 0;
    }
  }
  return colons >= 2;
}

/** 同一段至少兩個冒號。因此 12:30:45 會中，12:30 不會。 */
function hasLooseIpv6(s: string): boolean {
  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);
    if (!isHex(c) && c !== ":") {
      i += 1;
      continue;
    }
    const start = i;
    while (i < s.length && (isHex(s.charAt(i)) || s.charAt(i) === ":")) i += 1;
    if (looseToken(s.slice(start, i))) return true;
  }
  return false;
}

function isHost(c: string): boolean {
  return isAlpha(c) || isDigit(c) || c === "-" || c === ".";
}

function labelOk(label: string, tld: boolean): boolean {
  if (label.length < 1 || label.length > 63) return false;
  if (label.startsWith("-") || label.endsWith("-")) return false;
  if (tld) return tldOk(label);
  for (const c of label) if (!(isAlpha(c) || isDigit(c) || c === "-")) return false;
  return true;
}

function tldOk(label: string): boolean {
  if (label.startsWith("xn--") && label.length > 4) return true;
  if (label.length < 2 || label.length > 24) return false;
  for (const c of label) if (!isAlpha(c)) return false;
  return true;
}

function domainToken(token: string): boolean {
  let t = token;
  while (t.startsWith(".")) t = t.slice(1);
  while (t.endsWith(".")) t = t.slice(0, -1);
  if (!t.includes(".")) return false;
  const parts = t.split(".");
  if (parts.length < 2) return false;
  const last = parts.length - 1;
  let n = 0;
  for (const label of parts) {
    if (!labelOk(label, n === last)) return false;
    n += 1;
  }
  return true;
}

function hasDomain(s: string): boolean {
  let i = 0;
  while (i < s.length) {
    if (!isHost(s.charAt(i))) {
      i += 1;
      continue;
    }
    const start = i;
    while (i < s.length && isHost(s.charAt(i))) i += 1;
    if (domainToken(s.slice(start, i))) return true;
  }
  return false;
}

function localBefore(s: string, at: number): boolean {
  const c = s.charAt(at - 1);
  if (c === "") return false;
  return isAlpha(c) || isDigit(c) || c === "." || c === "_" || c === "%" || c === "+" || c === "-";
}

function hostAfter(s: string, i: number): string {
  const start = i;
  while (i < s.length && isHost(s.charAt(i))) i += 1;
  return s.slice(start, i);
}

function hasEmail(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    if (s.charAt(i) !== "@") continue;
    if (localBefore(s, i) && domainToken(hostAfter(s, i + 1))) return true;
  }
  return false;
}

function locator(s: string): boolean {
  const scheme = hasScheme(s);
  const quad = hasQuad(s);
  const v6 = hasLooseIpv6(s);
  const domain = hasDomain(s);
  const email = hasEmail(s);
  return scheme || quad || v6 || domain || email;
}

/** 只供偵測。不改儲存原文。NFKC 後「｡」已是「。」，兩個都換成「.」。 */
function forDetection(s: string): string {
  return s.normalize("NFKC").toLowerCase().replaceAll("\u3002", ".").replaceAll("\uFF61", ".");
}

function lineOk(s: string): boolean {
  if (loneSurrogate(s) || INVISIBLE.test(s)) return false;
  if (s.normalize("NFC") !== s) return false;
  const points = [...s];
  if (points.length < 1 || points.length > 120) return false;
  if (!points.some((ch) => HAN.test(ch))) return false;
  return !locator(forDetection(s));
}

const Line = z.string().refine(lineOk, { message: "explanation_rejected" });
const Explanation = z.array(Line).min(1).max(4);

function ttlIff(recommend: boolean, ttl: number | null, ctx: z.RefinementCtx): void {
  if (recommend === (ttl === null)) {
    ctx.addIssue({ code: "custom", message: "ttl_iff_recommend", path: ["suggested_ttl_hours"] });
  }
}

function refineOutput(
  v: { intent_class: string; recommend_list: boolean; suggested_ttl_hours: number | null },
  ctx: z.RefinementCtx,
): void {
  if (v.intent_class === "benign" && v.recommend_list) {
    ctx.addIssue({ code: "custom", message: "benign_not_listable", path: ["recommend_list"] });
  }
  ttlIff(v.recommend_list, v.suggested_ttl_hours, ctx);
}

export const IntentModelOutputSchema = z.strictObject({
  model_score: Unit,
  intent_class: IntentClass,
  recommend_list: z.boolean(),
  suggested_ttl_hours: Ttl.nullable(),
  explanation: Explanation.nullable(),
}).superRefine((v, ctx) => refineOutput(v, ctx));
export type IntentModelOutput = z.infer<typeof IntentModelOutputSchema>;

const ModelId = z.string().min(1).max(64).regex(/^[A-Za-z0-9._:-]+$/);
const ModelVersion = z.string().min(1).max(32).regex(/^[A-Za-z0-9._+-]+$/);
const ModelIdentity = z.strictObject({
  id: ModelId,
  version: ModelVersion,
  kind: z.enum(MODEL_KINDS),
});

interface AdviceCore {
  status: (typeof CASE_ADVICE_STATUSES)[number];
  error_code: (typeof CASE_ADVICE_ERROR_CODES)[number] | null;
  model: z.infer<typeof ModelIdentity> | null;
  model_score: number | null;
  intent_class: (typeof INTENT_CLASSES)[number] | null;
  recommend_list: boolean | null;
  suggested_ttl_hours: number | null;
  explanation: string[] | null;
}

function issue(ctx: z.RefinementCtx, path: string, message: string): void {
  ctx.addIssue({ code: "custom", message, path: [path] });
}

function refineOk(v: AdviceCore, ctx: z.RefinementCtx): void {
  if (v.error_code !== null) issue(ctx, "error_code", "error_code_mismatch");
  if (v.model === null) issue(ctx, "model", "model_required");
  if (v.model_score === null) issue(ctx, "model_score", "model_score_required");
  if (v.intent_class === null) issue(ctx, "intent_class", "intent_class_required");
  if (v.recommend_list === null) issue(ctx, "recommend_list", "recommend_required");
  if (v.model_score === null || v.intent_class === null || v.recommend_list === null) return;
  refineOutput({
    intent_class: v.intent_class,
    recommend_list: v.recommend_list,
    suggested_ttl_hours: v.suggested_ttl_hours,
  }, ctx);
}

function refineFailed(v: AdviceCore, ctx: z.RefinementCtx): void {
  if (v.error_code !== v.status) issue(ctx, "error_code", "error_code_mismatch");
  if (v.model !== null) issue(ctx, "model", "model_fields_null");
  if (v.model_score !== null) issue(ctx, "model_score", "model_fields_null");
  if (v.intent_class !== null) issue(ctx, "intent_class", "model_fields_null");
  if (v.recommend_list !== null) issue(ctx, "recommend_list", "model_fields_null");
  if (v.suggested_ttl_hours !== null) issue(ctx, "suggested_ttl_hours", "model_fields_null");
  if (v.explanation !== null) issue(ctx, "explanation", "model_fields_null");
}

function refineCaseAdvice(v: AdviceCore, ctx: z.RefinementCtx): void {
  if (v.status === "ok") refineOk(v, ctx);
  else refineFailed(v, ctx);
}

export const CaseAdviceSchema = z.strictObject({
  status: z.enum(CASE_ADVICE_STATUSES),
  error_code: z.enum(CASE_ADVICE_ERROR_CODES).nullable(),
  model: ModelIdentity.nullable(),
  summary_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  latency_ms: z.number().int().nonnegative(),
  created_at: Rfc3339,
  model_score: Unit.nullable(),
  intent_class: IntentClass.nullable(),
  recommend_list: z.boolean().nullable(),
  suggested_ttl_hours: Ttl.nullable(),
  explanation: Explanation.nullable(),
}).superRefine((v, ctx) => refineCaseAdvice(v, ctx));
export type CaseAdvice = z.infer<typeof CaseAdviceSchema>;
