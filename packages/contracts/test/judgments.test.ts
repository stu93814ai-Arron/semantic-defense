import { describe, expect, it } from "vitest";
import { ADMIN_API_PATHS, PendingCandidateSchema } from "../src/admin-api.js";
import * as browser from "../src/browser.js";
import * as main from "../src/index.js";

/**
 * B4 判斷列表／判斷紀錄／AI 狀態契約（總召裁示 2026-12-26 01:39，ask-g7pcoc）。
 * 紅燈以 it.fails 釘住。不改 ADMIN_API_PATHS。缺席省略、拒 null。
 */

const bag = (mod: object): Record<string, unknown> => mod as Record<string, unknown>;
type Schema = { safeParse(value: unknown): { success: boolean; data?: unknown } };

const T = "2026-11-09T00:00:00Z";
const CASE = "11111111-1111-4111-8111-111111111111";
const P = { ip: "203.0.113.10", confidence: 0.6, case_id: CASE, created_at: T, hit_count: 1, last_hit_at: T };
const LINE = "觀測到連接埠掃描";
const TWO = { intent_class: "port_scan" as const, model_score: 0.62 };
const THREE = { ...TWO, explanation: [LINE] };
const H = { ...P, outcome: "approved" as const, resolved_at: T };
const MODEL = { id: "fake-intent", version: "1", kind: "fake" as const };

function schema(name: string, mod: object = main): Schema {
  const found = new Map(Object.entries(mod)).get(name) as Schema | undefined;
  expect(found).toBeTypeOf("object");
  return found!;
}

function ok(name: string, value: unknown, mod: object = main): boolean {
  return schema(name, mod).safeParse(value).success;
}

describe("B4 判斷契約路徑與結果常數", () => {
  it.fails("JUDGMENTS_PATHS 凍結且三條路徑固定；不併入 ADMIN_API_PATHS", () => {
    expect(bag(main).JUDGMENTS_PATHS).toEqual({
      judgments: "/api/judgments",
      judgmentsHistory: "/api/judgments/history",
      intentStatus: "/api/intent/status",
    });
    expect(Object.isFrozen(bag(main).JUDGMENTS_PATHS)).toBe(true);
    expect(bag(browser).JUDGMENTS_PATHS).toBe(bag(main).JUDGMENTS_PATHS);
    expect(ADMIN_API_PATHS).not.toHaveProperty("judgments");
  });

  it.fails("JUDGMENT_OUTCOMES 恰為 approved／rejected／expired／auto_listed", () => {
    expect(bag(main).JUDGMENT_OUTCOMES).toEqual(["approved", "rejected", "expired", "auto_listed"]);
    expect(bag(browser).JUDGMENT_OUTCOMES).toBe(bag(main).JUDGMENT_OUTCOMES);
  });
});

describe("B4 判斷列表契約", () => {
  it.fails("JudgmentItemSchema 即 PendingCandidateSchema；列表為 {items}", () => {
    expect(bag(main).JudgmentItemSchema).toBe(PendingCandidateSchema);
    expect(bag(browser).JudgmentItemSchema).toBe(bag(main).JudgmentItemSchema);
    expect(ok("JudgmentItemSchema", P)).toBe(true);
    expect(ok("JudgmentItemSchema", { ...P, ...THREE })).toBe(true);
    expect(ok("JudgmentListSchema", { items: [P, { ...P, ...TWO }, { ...P, ...THREE }] })).toBe(true);
    expect(ok("JudgmentListSchema", { items: [P], total: 1 })).toBe(false);
    expect(bag(browser).JudgmentListSchema).toBe(bag(main).JudgmentListSchema);
  });

  it.fails("判斷項目選填建議欄缺席省略、拒 null 與 advice_status", () => {
    expect(ok("JudgmentItemSchema", { ...P, ...TWO })).toBe(true);
    expect(ok("JudgmentItemSchema", { ...P, intent_class: null })).toBe(false);
    expect(ok("JudgmentItemSchema", { ...P, model_score: null })).toBe(false);
    expect(ok("JudgmentItemSchema", { ...P, explanation: null })).toBe(false);
    expect(ok("JudgmentItemSchema", { ...P, ...THREE, advice_status: "ok" })).toBe(false);
  });
});

describe("B4 判斷紀錄契約", () => {
  it.fails("判斷紀錄必填 outcome／resolved_at；advice_status 可省略", () => {
    expect(ok("JudgmentHistoryItemSchema", H)).toBe(true);
    expect(ok("JudgmentHistoryItemSchema", { ...H, ...THREE, advice_status: "ok" })).toBe(true);
    expect(ok("JudgmentHistoryItemSchema", { ...H, ...TWO, advice_status: "ok" })).toBe(true);
    expect(ok("JudgmentHistoryItemSchema", { ...H, advice_status: "not_ready" })).toBe(true);
    for (const outcome of ["approved", "rejected", "expired", "auto_listed"]) {
      expect(ok("JudgmentHistoryItemSchema", { ...H, outcome }), outcome).toBe(true);
    }
    expect(ok("JudgmentHistoryListSchema", { items: [H] })).toBe(true);
    expect(ok("JudgmentHistoryListSchema", { items: [H], total: 1 })).toBe(false);
    expect(bag(browser).JudgmentHistoryItemSchema).toBe(bag(main).JudgmentHistoryItemSchema);
    expect(bag(browser).JudgmentHistoryListSchema).toBe(bag(main).JudgmentHistoryListSchema);
  });

  it.fails("判斷紀錄拒未知結果、壞時間、null 建議欄與計畫外鍵", () => {
    expect(ok("JudgmentHistoryItemSchema", { ...H, outcome: "open" })).toBe(false);
    expect(ok("JudgmentHistoryItemSchema", { ...H, resolved_at: "yesterday" })).toBe(false);
    expect(ok("JudgmentHistoryItemSchema", { ...H, intent_class: null })).toBe(false);
    expect(ok("JudgmentHistoryItemSchema", { ...H, advice_status: null })).toBe(false);
    expect(ok("JudgmentHistoryItemSchema", { ...H, advice_status: "pending" })).toBe(false);
    for (const extra of [
      { resolved_by: "operator1" }, { tls_sni: ["cdn.example.com"] },
      { summary_sha256: "ab".repeat(32) }, { username: "operator1" }, { state: "approved" },
    ]) {
      expect(ok("JudgmentHistoryItemSchema", { ...H, ...extra }), JSON.stringify(extra)).toBe(false);
    }
    const rest = Object.fromEntries(Object.entries(H).filter(([key]) => key !== "outcome"));
    expect(ok("JudgmentHistoryItemSchema", rest)).toBe(false);
  });
});

describe("B4 AI 狀態契約", () => {
  it.fails("IntentStatusSchema：enabled 必填；啟用可附 model；停用省略 model", () => {
    expect(ok("IntentStatusSchema", { enabled: false })).toBe(true);
    expect(ok("IntentStatusSchema", { enabled: true })).toBe(true);
    expect(ok("IntentStatusSchema", { enabled: true, model: MODEL })).toBe(true);
    expect(ok("IntentStatusSchema", { enabled: true, model: { id: "local.v1", version: "2+cpu", kind: "local" } })).toBe(true);
    expect(ok("IntentStatusSchema", { enabled: true, model: { ...MODEL, kind: "grok" } })).toBe(true);
    expect(bag(browser).IntentStatusSchema).toBe(bag(main).IntentStatusSchema);
  });

  it.fails("IntentStatusSchema 拒 model:null、統計計數、壞身分與多餘鍵", () => {
    expect(ok("IntentStatusSchema", { enabled: false, model: null })).toBe(false);
    expect(ok("IntentStatusSchema", { enabled: true, model: null })).toBe(false);
    expect(ok("IntentStatusSchema", {})).toBe(false);
    expect(ok("IntentStatusSchema", { enabled: "true" })).toBe(false);
    expect(ok("IntentStatusSchema", { enabled: true, model: MODEL, calls: 1 })).toBe(false);
    expect(ok("IntentStatusSchema", { enabled: true, model: { ...MODEL, extra: 1 } })).toBe(false);
    expect(ok("IntentStatusSchema", { enabled: true, model: { id: "", version: "1", kind: "fake" } })).toBe(false);
    expect(ok("IntentStatusSchema", { enabled: true, model: { id: "fake-intent", version: "1", kind: "remote" } })).toBe(false);
    expect(ok("IntentStatusSchema", { enabled: true, model: { id: "a".repeat(65), version: "1", kind: "fake" } })).toBe(false);
  });
});
