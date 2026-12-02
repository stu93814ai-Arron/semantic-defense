import { describe, expect, it } from "vitest";
import * as browser from "@semantic-defense/contracts/browser";
import * as main from "@semantic-defense/contracts";

/**
 * 總召 12/2 14:00 裁示的意圖建議契約。
 * 實作後 it.fails 已改回 it()。
 */

type Schema = { safeParse(v: unknown): { success: boolean; data?: Record<string, unknown> } };
type Bag = Record<string, unknown>;

async function load(rel: string): Promise<Bag> {
  const href = new URL(rel, import.meta.url).href;
  const mod = (await import(href)) as unknown;
  if (mod === null || typeof mod !== "object") throw new Error("not_a_module");
  return mod as Bag;
}

function asSchema(value: unknown): Schema {
  if (value === null || typeof value !== "object" || typeof (value as Schema).safeParse !== "function") {
    throw new Error("missing_schema");
  }
  return value as Schema;
}

async function outputSchema(): Promise<Schema> {
  return asSchema((await load("../src/intent-advice.js")).IntentModelOutputSchema);
}

function expectRejected(schema: Schema, lines: readonly string[]): void {
  for (const line of lines) {
    expect(schema.safeParse({ ...GOOD, explanation: [line] }).success, line).toBe(false);
  }
}

function variationSelectors(): string[] {
  const out: string[] = [];
  for (let cp = 0xfe00; cp <= 0xfe0f; cp += 1) out.push(String.fromCodePoint(cp));
  return out;
}

/** 資安條件 C1：這些字元目前能拆開網域、IPv4、email。 */
const C1_SPLITTERS = [
  "\u034F",
  ...variationSelectors(),
  "\u{E0100}",
  "\u115F",
  "\u1160",
  "\u3164",
  "\uFFA0",
  "\u180B",
  "\u17B4",
];

const GOOD = {
  model_score: 0.4,
  intent_class: "port_scan",
  recommend_list: true,
  suggested_ttl_hours: 6,
  explanation: ["觀測到連接埠掃描"],
};
const SHA = "ab".repeat(32);
const AT = "2026-12-02T06:00:00Z";
const MODEL = { id: "fake-intent", version: "0", kind: "fake" };
const LABELS = {
  port_scan: "連接埠掃描",
  connection_flood: "連線洪水",
  repeated_probe: "重複探測",
  periodic_beacon: "週期性信標",
  benign: "疑似正常",
  unknown: "無法判定",
};

function advice(over: Bag): Bag {
  return {
    status: "ok",
    error_code: null,
    model: MODEL,
    summary_sha256: SHA,
    latency_ms: 4,
    created_at: AT,
    model_score: 0.4,
    intent_class: "repeated_probe",
    recommend_list: true,
    suggested_ttl_hours: 6,
    explanation: ["重複探測已出現"],
    ...over,
  };
}

function failedAdvice(status: string): Bag {
  return advice({
    status,
    error_code: status,
    model: null,
    model_score: null,
    intent_class: null,
    recommend_list: null,
    suggested_ttl_hours: null,
    explanation: null,
    latency_ms: status === "timeout" ? 4000 : 0,
  });
}

describe("意圖建議契約", () => {
  it("顯示名凍結，且鍵與六個分類一致", async () => {
    const mod = await load("../src/intent-advice.js");
    expect(mod.INTENT_CLASS_LABELS).toEqual(LABELS);
    expect(Object.isFrozen(mod.INTENT_CLASS_LABELS)).toBe(true);
    expect(Object.keys(mod.INTENT_CLASS_LABELS as Bag).sort()).toEqual(Object.keys(LABELS).sort());
  });

  it("合法輸出可過，儲存保持 NFC（不全形折成 NFKC）", async () => {
    const schema = asSchema((await load("../src/intent-advice.js")).IntentModelOutputSchema);
    const kept = "連線Ａ";
    const parsed = schema.safeParse({ ...GOOD, explanation: [kept] });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.explanation).toEqual([kept]);
    expect(schema.safeParse({ ...GOOD, explanation: ["\u{20000}"] }).success).toBe(true);
    expect(schema.safeParse({ ...GOOD, explanation: null }).success).toBe(true);
  });

  it("跨欄：benign 不上榜，且 recommend_list=false ⇔ ttl 為 null", async () => {
    const schema = asSchema((await load("../src/intent-advice.js")).IntentModelOutputSchema);
    const rows: [Bag, boolean][] = [
      [{}, true],
      [{ recommend_list: false, suggested_ttl_hours: null }, true],
      [{ suggested_ttl_hours: null }, false],
      [{ recommend_list: false, suggested_ttl_hours: 12 }, false],
      [{ intent_class: "benign", recommend_list: false, suggested_ttl_hours: null }, true],
      [{ intent_class: "benign", recommend_list: true, suggested_ttl_hours: 12 }, false],
      [{ intent_class: "benign", recommend_list: true, suggested_ttl_hours: null }, false],
      [{ intent_class: "benign", recommend_list: false, suggested_ttl_hours: 4 }, false],
      [{ intent_class: "unknown", suggested_ttl_hours: 1 }, true],
      [{ intent_class: "connection_flood", suggested_ttl_hours: 24 }, true],
    ];
    for (const [over, ok] of rows) {
      expect(schema.safeParse({ ...GOOD, ...over }).success, JSON.stringify(over)).toBe(ok);
    }
  });
});

describe("意圖建議：結構、說明文字、定位資訊", () => {
  it("分數、ttl、分類、多餘鍵、缺鍵整份拒絕", async () => {
    const schema = asSchema((await load("../src/intent-advice.js")).IntentModelOutputSchema);
    expect(schema.safeParse({ ...GOOD, model_score: 0 }).success).toBe(true);
    expect(schema.safeParse({ ...GOOD, model_score: 1 }).success).toBe(true);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -0.01, 1.01, "0.5", null]) {
      expect(schema.safeParse({ ...GOOD, model_score: bad }).success, String(bad)).toBe(false);
    }
    for (const bad of [0, 25, 1.5, 24.5, true]) {
      expect(schema.safeParse({ ...GOOD, suggested_ttl_hours: bad }).success, String(bad)).toBe(false);
    }
    expect(schema.safeParse({ ...GOOD, intent_class: "qwen" }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, recommend_list: 1 }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, extra: 1 }).success).toBe(false);
    expect(schema.safeParse({
      intent_class: "port_scan", recommend_list: true, suggested_ttl_hours: 6, explanation: ["觀測到連接埠掃描"],
    }).success).toBe(false);
  });

  it("說明文字：長度、漢字粗檢、NFC、不可見字元；不合就整份作廢", async () => {
    const schema = asSchema((await load("../src/intent-advice.js")).IntentModelOutputSchema);
    expect(schema.safeParse({ ...GOOD, explanation: ["連".repeat(120)] }).success).toBe(true);
    expect(schema.safeParse({ ...GOOD, explanation: ["連".repeat(121)] }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, explanation: ["port scan"] }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, explanation: ["e\u0301連"] }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, explanation: ["連線\n洪水"] }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, explanation: ["連線\u200b洪水"] }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, explanation: ["連\ud800"] }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, explanation: [] }).success).toBe(false);
    expect(schema.safeParse({ ...GOOD, explanation: ["連", "接", "埠", "掃", "描"] }).success).toBe(false);
    const dirty = schema.safeParse({ ...GOOD, explanation: ["觀測到掃描", "時間 12:30:45 已過"] });
    expect(dirty.success).toBe(false);
    expect(dirty.data).toBeUndefined();
  });

  it("URL、IP、網域、email 在 NFKC 副本上擋；12:30:45 整份作廢，12:30 不因此被拒", async () => {
    const schema = asSchema((await load("../src/intent-advice.js")).IntentModelOutputSchema);
    const bad = [
      "請看 https://example.com",
      "請看 HTTPS://example.com",
      "請看 ｈｔｔｐｓ：／／example.com",
      "位址 203.0.113.10 可疑",
      "位址 １２３．４５．６７．８９ 可疑",
      "來源像 evil.com",
      "來源像 evil.com.",
      "來源 a.evil.com 可疑",
      "回報 user@evil.com 一事",
      "套件 node.js 不收",
      "時間 12:30:45 已過",
      "時間 １２：３０：４５ 已過",
      "看到 ::1 不收",
      "看到 2001:db8::1 不收",
    ];
    for (const line of bad) {
      expect(schema.safeParse({ ...GOOD, explanation: [line] }).success, line).toBe(false);
    }
    const good = ["時間 12:30 已過", "版本 v1.2.3 已觀察", "門檻 0.50 與 0.90", "註記 a@b 之後", "連線@洪水"];
    for (const line of good) {
      expect(schema.safeParse({ ...GOOD, explanation: [line] }).success, line).toBe(true);
    }
  });
});

describe("說明文字資安條件 C1–C4", () => {
  it.fails("C1：隱形字元拆開網域、IPv4、email 應整份拒收", async () => {
    const schema = await outputSchema();
    for (const ch of C1_SPLITTERS) {
      expectRejected(schema, [
        `來源 evil${ch}.com 可疑`,
        `位址 203${ch}.0.113.10 可疑`,
        `回報 user@evil${ch}.com 一事`,
      ]);
    }
  });

  it.fails("C2：「。」與「｡」當點用應拒收", async () => {
    const schema = await outputSchema();
    expectRejected(schema, [
      "來源像 evil\u3002com",
      "位址 192\u3002168\u30021\u30021 可疑",
      "來源像 evil\uFF61com",
      "位址 192\uFF61168\uFF611\uFF611 可疑",
    ]);
  });

  it("C2：句尾「。」不誤擋，儲存原文不變", async () => {
    const schema = await outputSchema();
    const line = "來源重複探測連接埠。";
    const parsed = schema.safeParse({ ...GOOD, explanation: [line] });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.explanation).toEqual([line]);
  });

  it.fails("C3：punycode 結尾應拒收", async () => {
    const schema = await outputSchema();
    expectRejected(schema, [
      "來源 example.xn--p1ai 可疑",
      "回報 a@evil.xn--p1ai 一事",
    ]);
  });

  it.fails("C4：四段 1 到 10 位數字應拒收", async () => {
    const schema = await outputSchema();
    expectRejected(schema, [
      "位址 0300.0250.0.1 可疑",
      "位址 9203.0.113.10 可疑",
    ]);
  });

  it("C4：三段版本號 v1.2.3 仍通過", async () => {
    const schema = await outputSchema();
    const line = "版本 v1.2.3 已觀察";
    expect(schema.safeParse({ ...GOOD, explanation: [line] }).success).toBe(true);
  });
});

describe("意圖建議：伺服端蓋章", () => {
  it("伺服端蓋章：ok 帶 fake；非 ok 模型欄位為 null，錯誤碼等於狀態", async () => {
    const schema = asSchema((await load("../src/intent-advice.js")).CaseAdviceSchema);
    expect(schema.safeParse(advice({})).success).toBe(true);
    expect(schema.safeParse(advice({ model: { ...MODEL, kind: "local" } })).success).toBe(true);
    expect(schema.safeParse(advice({ model: { ...MODEL, kind: "grok" } })).success).toBe(true);
    expect(schema.safeParse(advice({ model: { ...MODEL, kind: "qwen" } })).success).toBe(false);
    expect(schema.safeParse(advice({ summary_sha256: SHA.toUpperCase() })).success).toBe(false);
    expect(schema.safeParse(advice({ model: { id: "has space", version: "0", kind: "fake" } })).success).toBe(false);
    expect(schema.safeParse(advice({ latency_ms: -1 })).success).toBe(false);
    expect(schema.safeParse(advice({ latency_ms: 1.5 })).success).toBe(false);
    expect(schema.safeParse(advice({ latency_ms: 0 })).success).toBe(true);
    expect(schema.safeParse(advice({ error_code: "timeout" })).success).toBe(false);
    expect(schema.safeParse(advice({ model: null })).success).toBe(false);
    for (const status of ["timeout", "invalid", "unavailable"]) {
      expect(schema.safeParse(failedAdvice(status)).success, status).toBe(true);
      expect(schema.safeParse({ ...failedAdvice(status), model_score: 0.2 }).success, status).toBe(false);
      expect(schema.safeParse({ ...failedAdvice(status), error_code: status === "timeout" ? "invalid" : "timeout" }).success).toBe(false);
    }
    expect(schema.safeParse({ ...advice({}), packet: 1 }).success).toBe(false);
  });
});

describe("建議回應與 fixtures", () => {
  it("rule_score 與 model_score 並列，thresholds 唯讀快照，拒絕合併分數", async () => {
    const schema = asSchema((await load("../src/admin-api.js")).CaseAdviceResponseSchema);
    const body = { ...advice({}), rule_score: 0.42, thresholds: { case: 0.5, auto: 0.9 } };
    const parsed = schema.safeParse(body);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.rule_score).toBe(0.42);
    expect(parsed.data?.model_score).toBe(0.4);
    expect(parsed.data?.combined_score).toBeUndefined();
    for (const extra of [{ combined_score: 0.5 }, { final_score: 0.5 }, { score: 0.5 }]) {
      expect(schema.safeParse({ ...body, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
    expect(schema.safeParse({ ...body, thresholds: { case: 0.8, auto: 0.8 } }).success).toBe(false);
    expect(schema.safeParse({ ...body, rule_score: null }).success).toBe(false);
    expect(schema.safeParse({ ...body, model_score: null }).success).toBe(false);
    expect(schema.safeParse({ ...advice({}), rule_score: 0.42 }).success).toBe(false);
    const failed = { ...failedAdvice("timeout"), rule_score: 0.42, thresholds: { case: 0.5, auto: 0.9 } };
    expect(schema.safeParse(failed).success).toBe(true);
    expect(schema.safeParse(failed).data?.model_score).toBeNull();
  });

  it("fixtures 涵蓋四種狀態、fake、說明 null 與 4 條、ttl null，且每筆過 schema", async () => {
    const bag = (await load("../src/case-advice-fixtures.js")).CASE_ADVICE_FIXTURES as Record<string, Bag>;
    const schema = asSchema((await load("../src/admin-api.js")).CaseAdviceResponseSchema);
    const values = Object.values(bag);
    expect(values.length).toBeGreaterThan(0);
    for (const fx of values) expect(schema.safeParse(fx).success, String(fx.status)).toBe(true);
    expect(new Set(values.map((v) => v.status))).toEqual(new Set(["ok", "timeout", "invalid", "unavailable"]));
    expect(values.some((v) => (v.model as Bag | null)?.kind === "fake")).toBe(true);
    expect(values.some((v) => v.status === "ok" && v.explanation === null)).toBe(true);
    expect(values.some((v) => Array.isArray(v.explanation) && v.explanation.length === 4)).toBe(true);
    expect(values.some((v) => v.status === "ok" && v.suggested_ttl_hours === null)).toBe(true);
    expect(values.every((v) => typeof v.rule_score === "number" && v.thresholds !== null)).toBe(true);
    expect(Object.isFrozen(bag)).toBe(true);
  });

  it("browser 匯出路徑、顯示名、回應 schema，且與主入口同一個", async () => {
    const b = browser as unknown as Bag;
    const m = main as unknown as Bag;
    const paths = browser.ADMIN_API_PATHS as unknown as Record<string, string>;
    expect(paths.caseAdvice).toBe("/api/cases/:caseId/advice");
    expect(b.INTENT_CLASS_LABELS).toBe(m.INTENT_CLASS_LABELS);
    expect(b.CaseAdviceResponseSchema).toBe(m.CaseAdviceResponseSchema);
    expect(b.INTENT_CLASS_LABELS).toBeDefined();
  });

  it("browser 匯出的 fixtures 與主入口同一個", async () => {
    const b = browser as unknown as Bag;
    const m = main as unknown as Bag;
    expect(b.CASE_ADVICE_FIXTURES).toBe(m.CASE_ADVICE_FIXTURES);
    expect(b.CASE_ADVICE_FIXTURES).toBeDefined();
  });
});
