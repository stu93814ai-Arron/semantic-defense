/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀 src/intent 原始碼 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IntentModelOutputSchema, parseMonitorCaseSummary, type MonitorCaseSummary,
} from "@semantic-defense/contracts";

/** S2：假模型由摘要決定結果；執行器 4 秒中止、不重試、晚到不覆蓋、不含模型原文。 */
const RAW = "RAW_MODEL_TEXT";
const CANARY = "觀測到連接埠掃描";
const VALID = {
  model_score: 0.62, intent_class: "port_scan", recommend_list: true, suggested_ttl_hours: 12,
  explanation: [CANARY, "短時間連向多個連接埠"],
};
if (!IntentModelOutputSchema.safeParse(VALID).success) throw new Error("VALID 不合格");

const BASE = {
  case_id: "intent-case-1",
  window_start: "2026-12-03T01:00:00.000Z", window_end: "2026-12-03T01:05:00.000Z",
  n: 6, u: 1, s: 0.1, h: false, confidence: 0.2, reasons: ["n"],
  top_dst_ports: [{ port: 443, count: 6 }],
  port_ranges: { well_known: 6, registered: 0, dynamic: 0 },
  app_count: 2, sensor_count: 3, src_scope: "private",
  bytes_out: { min: 0, median: 10, max: 20 }, packets: { min: 1, median: 2, max: 3 },
};

type Over = Record<string, unknown>;
type Advice = {
  model_score: number; intent_class: string; recommend_list: boolean;
  suggested_ttl_hours: number | null; explanation: string[];
};
type LogEntry = { status: string; error_code: string; message: string };
type RunRow = { status: string; error_code: string | null; latency_ms: number; output?: Advice };
type Model = { advise(summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown> };
type FakeCtor = new (mode?: "ok" | "slow" | "malformed" | "throw") => Model;
type Execute = (model: Model, summary: MonitorCaseSummary, log?: (entry: LogEntry) => void) => Promise<RunRow>;

function mustSummary(over: Over = {}): MonitorCaseSummary {
  const parsed = parseMonitorCaseSummary({ ...BASE, ...over });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.value;
}

const SCAN_FIELDS: Over = {
  n: 10, u: 8, s: 0.5, h: true, confidence: 0.6, reasons: ["u"],
  top_dst_ports: [
    { port: 443, count: 4 }, { port: 80, count: 2 }, { port: 22, count: 2 },
    { port: 8080, count: 1 }, { port: 8443, count: 1 },
  ],
  port_ranges: { well_known: 6, registered: 4, dynamic: 0 },
};
const BENIGN = mustSummary();
const SCAN = mustSummary(SCAN_FIELDS);
const SCAN_PUBLIC = mustSummary({ ...SCAN_FIELDS, src_scope: "public" });
const SCAN_REASONS = mustSummary({ ...SCAN_FIELDS, reasons: ["u", "n"] });
const FLOOD = mustSummary({
  n: 20, u: 2, s: 1, h: true, confidence: 0.7, reasons: ["n"],
  top_dst_ports: [{ port: 443, count: 16 }, { port: 80, count: 4 }],
  port_ranges: { well_known: 0, registered: 0, dynamic: 20 },
});
const PROBE = mustSummary({
  n: 10, u: 2, s: 0.1, h: true, confidence: 0.55, reasons: ["h"],
  top_dst_ports: [{ port: 22, count: 8 }, { port: 443, count: 2 }],
  port_ranges: { well_known: 10, registered: 0, dynamic: 0 },
});
const BEACON = mustSummary({
  n: 10, u: 2, s: 0.8, h: false, confidence: 0.5, reasons: ["s"],
  top_dst_ports: [{ port: 443, count: 7 }, { port: 80, count: 3 }],
  port_ranges: { well_known: 10, registered: 0, dynamic: 0 },
});
const UNKNOWN = mustSummary({
  n: 10, u: 3, s: 0.3, h: false, confidence: 0.6, reasons: ["n"],
  top_dst_ports: [{ port: 443, count: 5 }, { port: 80, count: 3 }, { port: 22, count: 2 }],
  port_ranges: { well_known: 10, registered: 0, dynamic: 0 },
});

function advice(
  model_score: number, intent_class: string, recommend_list: boolean,
  suggested_ttl_hours: number | null, explanation: string[],
): Advice {
  return { model_score, intent_class, recommend_list, suggested_ttl_hours, explanation };
}
const scanLines = [
  "連線 10 次，不同連接埠 8 個", "短連線千分之 500，規則信心千分之 600",
  "有低封包，來源是私網", "特徵為埠分散，主要連接埠 443 出現 4 次",
];
const ROWS: { name: string; summary: MonitorCaseSummary; want: Advice }[] = [
  { name: "benign", summary: BENIGN, want: advice(0.138, "benign", false, null, [
    "連線 6 次，不同連接埠 1 個", "短連線千分之 100，規則信心千分之 200",
    "無低封包，來源是私網", "特徵為連線量，主要連接埠 443 出現 6 次",
  ]) },
  { name: "scan", summary: SCAN, want: advice(0.67, "port_scan", true, 16, scanLines) },
  { name: "public", summary: SCAN_PUBLIC, want: advice(0.67, "port_scan", true, 16, [
    scanLines[0]!, scanLines[1]!, "有低封包，來源是公開範圍", scanLines[3]!,
  ]) },
  { name: "reasons", summary: SCAN_REASONS, want: advice(0.67, "port_scan", true, 16, [
    scanLines[0]!, scanLines[1]!, scanLines[2]!, "特徵為埠分散、連線量，主要連接埠 443 出現 4 次",
  ]) },
  { name: "flood", summary: FLOOD, want: advice(0.685, "connection_flood", true, 17, [
    "連線 20 次，不同連接埠 2 個", "短連線千分之 1000，規則信心千分之 700",
    "有低封包，來源是私網", "特徵為連線量，主要連接埠 443 出現 16 次",
  ]) },
  { name: "probe", summary: PROBE, want: advice(0.34, "repeated_probe", false, null, [
    "連線 10 次，不同連接埠 2 個", "短連線千分之 100，規則信心千分之 550",
    "有低封包，來源是私網", "特徵為低封包，主要連接埠 22 出現 8 次",
  ]) },
  { name: "beacon", summary: BEACON, want: advice(0.33, "periodic_beacon", false, null, [
    "連線 10 次，不同連接埠 2 個", "短連線千分之 800，規則信心千分之 500",
    "無低封包，來源是私網", "特徵為短連線，主要連接埠 443 出現 7 次",
  ]) },
  { name: "unknown", summary: UNKNOWN, want: advice(0.265, "unknown", false, null, [
    "連線 10 次，不同連接埠 3 個", "短連線千分之 300，規則信心千分之 600",
    "無低封包，來源是私網", "特徵為連線量，主要連接埠 443 出現 5 次",
  ]) },
];

const BAD_OUTPUTS: unknown[] = [
  null, RAW, { ...VALID, leaked: RAW }, { ...VALID, model_score: RAW }, { ...VALID, model_score: 1.1 },
  { ...VALID, intent_class: "ransomware" }, { intent_class: "port_scan" },
  { ...VALID, intent_class: "benign", recommend_list: true, suggested_ttl_hours: 4 },
  { ...VALID, recommend_list: false, suggested_ttl_hours: 4 },
  { ...VALID, recommend_list: true, suggested_ttl_hours: null },
  { ...VALID, explanation: [`http://evil.example/${"路徑"}`] },
  { ...VALID, explanation: ["時間 12:30:45 已過"] },
  { ...VALID, explanation: ["abc"] }, { ...VALID, explanation: [RAW] },
];
for (const raw of BAD_OUTPUTS) {
  if (IntentModelOutputSchema.safeParse(raw).success) throw new Error("BAD_OUTPUTS 有合格項");
}

const BANNED = new Set([
  "node:http", "node:https", "node:net", "node:child_process",
  "http", "https", "net", "child_process", "undici", "node-fetch", "fetch",
]);
const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

function bannedHit(source: string): string | undefined {
  for (const spec of source.matchAll(SPEC)) if (BANNED.has(spec[1] ?? "")) return spec[1];
  if (/\bfetch\s*\(/.test(source)) return "fetch(";
  if (/\b(?:tool_calls|tool_choice|function_call|callTool)\b/.test(source)) return "tool";
  return undefined;
}

function listTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const path = join(dir, ent.name);
    if (ent.isDirectory()) return listTs(path);
    return ent.name.endsWith(".ts") ? [path] : [];
  });
}

function explanationText(got: unknown): string {
  if (!got || typeof got !== "object" || !("explanation" in got)) return "";
  const lines = got.explanation;
  return Array.isArray(lines) ? lines.join("\n") : "";
}

async function loadFake(): Promise<FakeCtor> {
  const href = new URL("../src/intent/fake.js", import.meta.url).href;
  return (await import(href) as { FakeIntentModel: FakeCtor }).FakeIntentModel;
}

async function loadExecute(): Promise<Execute> {
  const href = new URL("../src/intent/execute.js", import.meta.url).href;
  return (await import(href) as { executeIntent: Execute }).executeIntent;
}

function noRaw(value: unknown): void {
  const text = JSON.stringify(value);
  expect(text).not.toContain(RAW);
  expect(text).not.toContain(CANARY);
  expect(text).not.toContain("evil.example");
  expect(text).not.toContain("12:30:45");
  expect(text).not.toContain("203.0.113");
  expect(text).not.toContain("ransomware");
}
afterEach(() => { vi.useRealTimers(); });

describe("意圖目錄靜態邊界", () => {
  it("掃描認得網路匯入、fetch 與工具呼叫，放行契約匯入", () => {
    expect(bannedHit('import { x } from "node:http";\n')).toBe("node:http");
    expect(bannedHit('import "node:https";\n')).toBe("node:https");
    expect(bannedHit('import net from "node:net";\n')).toBe("node:net");
    expect(bannedHit('import { spawn } from "node:child_process";\n')).toBe("node:child_process");
    expect(bannedHit('require("undici")\n')).toBe("undici");
    expect(bannedHit("const x = fetch(url);\n")).toBe("fetch(");
    expect(bannedHit("const tool_calls = [];\n")).toBe("tool");
    expect(bannedHit('import type { A } from "@semantic-defense/contracts";\n')).toBeUndefined();
  });

  it.fails("src/intent 零匯入 fetch、node:http/https/net、undici、child_process，且沒有工具呼叫", () => {
    const root = fileURLToPath(new URL("../src/intent/", import.meta.url));
    const paths = listTs(root);
    expect(paths.length).toBeGreaterThan(0);
    const hits = paths.flatMap((path) => {
      const hit = bannedHit(readFileSync(path, "utf8"));
      return hit ? [`${path} ${hit}`] : [];
    });
    expect(hits).toEqual([]);
  });
});

describe("FakeIntentModel", () => {
  it.fails("由摘要決定分數、分類、說明，且整份通過既有輸出契約", async () => {
    const FakeIntentModel = await loadFake();
    const model = new FakeIntentModel("ok");
    for (const row of ROWS) {
      const got = await model.advise(row.summary, new AbortController().signal);
      expect(got, row.name).toEqual(row.want);
      expect(IntentModelOutputSchema.safeParse(got).success, row.name).toBe(true);
      const text = explanationText(got);
      expect(text, row.name).not.toContain(row.summary.case_id);
      expect(text, row.name).not.toContain("2026");
      expect(text.includes(":"), row.name).toBe(false);
      expect(text.includes("."), row.name).toBe(false);
    }
  });

  it.fails("同一摘要永遠同一結果；預設即 ok；不同摘要不同", async () => {
    const FakeIntentModel = await loadFake();
    const plain = new FakeIntentModel();
    const once = await plain.advise(SCAN, new AbortController().signal);
    expect(await plain.advise(SCAN, new AbortController().signal)).toEqual(once);
    expect(await new FakeIntentModel("ok").advise(mustSummary(SCAN_FIELDS), new AbortController().signal)).toEqual(once);
    expect(await plain.advise(BENIGN, new AbortController().signal)).not.toEqual(once);
  });

  it.fails("慢於 4 秒才交出與 ok 相同的結果", async () => {
    vi.useFakeTimers();
    const FakeIntentModel = await loadFake();
    const want = await new FakeIntentModel("ok").advise(SCAN, new AbortController().signal);
    let settled = false;
    const pending = new FakeIntentModel("slow").advise(SCAN, new AbortController().signal)
      .then((got) => { settled = true; return got; });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toEqual(want);
  });

  it.fails("畸形輸出兩次相同且契約拒絕；例外訊息是原文標記", async () => {
    const FakeIntentModel = await loadFake();
    const bad = new FakeIntentModel("malformed");
    const first = await bad.advise(SCAN, new AbortController().signal);
    expect(await bad.advise(SCAN, new AbortController().signal)).toEqual(first);
    expect(JSON.stringify(first)).toContain(RAW);
    expect(IntentModelOutputSchema.safeParse(first).success).toBe(false);
    expect(await bad.advise(BENIGN, new AbortController().signal)).not.toEqual(first);
    const boom = new FakeIntentModel("throw");
    await expect(boom.advise(SCAN, new AbortController().signal)).rejects.toThrow(/^RAW_MODEL_TEXT$/);
    await expect(boom.advise(SCAN, new AbortController().signal)).rejects.toThrow(/^RAW_MODEL_TEXT$/);
  });

  it.fails("模型表面只有 advise，沒有工具呼叫", async () => {
    const model = new (await loadFake())();
    const names = [...Object.getOwnPropertyNames(model), ...Object.getOwnPropertyNames(Object.getPrototypeOf(model))];
    expect(typeof model.advise).toBe("function");
    expect(model.advise.length).toBe(2);
    expect(names.some((name) => /tool|fetch|spawn|exec/i.test(name))).toBe(false);
  });
});

describe("意圖執行器：時限", () => {
  it.fails("4 秒內的合法輸出是 ok，不記 log，之後也不改成逾時", async () => {
    vi.useFakeTimers();
    const executeIntent = await loadExecute();
    let calls = 0;
    let signal: AbortSignal | undefined;
    const model: Model = {
      advise(_summary, sig) {
        calls += 1; signal = sig;
        return new Promise((resolve) => { setTimeout(() => resolve(VALID), 1_000); });
      },
    };
    const logs: LogEntry[] = [];
    const pending = executeIntent(model, SCAN, (entry) => logs.push(entry));
    await vi.advanceTimersByTimeAsync(1_000);
    const got = await pending;
    expect(got).toEqual({ status: "ok", error_code: null, output: VALID, latency_ms: 1_000 });
    expect(Object.keys(got).sort()).toEqual(["error_code", "latency_ms", "output", "status"]);
    expect(signal?.aborted).toBe(false);
    expect(calls).toBe(1);
    expect(logs).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(got.status).toBe("ok");
    expect(calls).toBe(1);
  });

  it.fails("滿 4 秒才逾時；晚到或中止後補送的合法輸出都不覆蓋，且只呼叫一次", async () => {
    vi.useFakeTimers();
    const executeIntent = await loadExecute();
    let calls = 0;
    let signal: AbortSignal | undefined;
    const late: Model = {
      advise(_summary, sig) {
        calls += 1; signal = sig;
        return new Promise((resolve) => { setTimeout(() => resolve(VALID), 5_000); });
      },
    };
    const afterAbort: Model = {
      advise(_summary, sig) {
        return new Promise((resolve) => {
          sig.addEventListener("abort", () => { setTimeout(() => resolve(VALID), 10); }, { once: true });
        });
      },
    };
    const logs: LogEntry[] = [];
    let settled = false;
    const pending = executeIntent(late, SCAN, (entry) => logs.push(entry)).then((row) => {
      settled = true; return row;
    });
    await vi.advanceTimersByTimeAsync(3_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const got = await pending;
    const raced = executeIntent(afterAbort, SCAN);
    await vi.advanceTimersByTimeAsync(4_000);
    const second = await raced;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(signal?.aborted).toBe(true);
    expect(got).toEqual({ status: "timeout", error_code: "timeout", latency_ms: 4_000 });
    expect(second).toEqual({ status: "timeout", error_code: "timeout", latency_ms: 4_000 });
    expect(logs).toEqual([{ status: "timeout", error_code: "timeout", message: "意圖建議逾時" }]);
    expect(calls).toBe(1);
    noRaw({ got, second, logs });
  });
});
describe("意圖執行器：作廢與未送出", () => {
  it.fails("畸形輸出是 invalid，不重試，結果與 log 不含模型原文", async () => {
    vi.useFakeTimers();
    const executeIntent = await loadExecute();
    const logs: LogEntry[] = [];
    const rows: RunRow[] = [];
    for (const raw of BAD_OUTPUTS) {
      let calls = 0;
      const model: Model = { advise() { calls += 1; return Promise.resolve(raw); } };
      const got = await executeIntent(model, SCAN, (entry) => logs.push(entry));
      rows.push(got);
      expect(got).toEqual({ status: "invalid", error_code: "invalid", latency_ms: 0 });
      expect(Object.keys(got).sort()).toEqual(["error_code", "latency_ms", "status"]);
      expect(calls).toBe(1);
    }
    expect(logs).toEqual(BAD_OUTPUTS.map(() => ({
      status: "invalid", error_code: "invalid", message: "意圖建議無法採用",
    })));
    noRaw({ rows, logs });
  });

  it.fails("同步例外與拒絕的 Promise 都是 unavailable，不重試，不含例外原文", async () => {
    vi.useFakeTimers();
    const executeIntent = await loadExecute();
    let calls = 0;
    const sync: Model = {
      advise() {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error(RAW), { cause: "203.0.113.50" });
        return Promise.resolve(VALID);
      },
    };
    const asyncReject: Model = { advise() { return Promise.reject(new Error(`${RAW} http://evil.example`)); } };
    const logs: LogEntry[] = [];
    const first = await executeIntent(sync, SCAN, (entry) => logs.push(entry));
    const second = await executeIntent(asyncReject, SCAN, (entry) => logs.push(entry));
    const unavailable = { status: "unavailable", error_code: "unavailable", latency_ms: 0 };
    expect(first).toEqual(unavailable);
    expect(second).toEqual(unavailable);
    expect(logs).toEqual([
      { status: "unavailable", error_code: "unavailable", message: "意圖建議暫不可用" },
      { status: "unavailable", error_code: "unavailable", message: "意圖建議暫不可用" },
    ]);
    expect(calls).toBe(1);
    noRaw({ first, second, logs });
  });

  it.fails("沒通過摘要契約的輸入不送進模型", async () => {
    const executeIntent = await loadExecute();
    let calls = 0;
    const model: Model = { advise() { calls += 1; return Promise.resolve(VALID); } };
    const bad = { ...SCAN, window_end: SCAN.window_start, note: RAW, src_ip: "203.0.113.9" };
    const logs: LogEntry[] = [];
    const got = await executeIntent(model, bad as MonitorCaseSummary, (entry) => logs.push(entry));
    expect(calls).toBe(0);
    expect(got).toEqual({ status: "unavailable", error_code: "unavailable", latency_ms: 0 });
    expect(logs).toEqual([{ status: "unavailable", error_code: "unavailable", message: "意圖建議暫不可用" }]);
    noRaw({ got, logs });
  });

  it.fails("假模型畸形與例外經執行器變成 invalid 與 unavailable，且不含原文", async () => {
    const FakeIntentModel = await loadFake();
    const executeIntent = await loadExecute();
    const logs: LogEntry[] = [];
    const bad = await executeIntent(new FakeIntentModel("malformed"), SCAN, (e) => logs.push(e));
    const boom = await executeIntent(new FakeIntentModel("throw"), SCAN, (e) => logs.push(e));
    expect([bad.status, boom.status]).toEqual(["invalid", "unavailable"]);
    noRaw({ bad, boom, logs });
  });
});
