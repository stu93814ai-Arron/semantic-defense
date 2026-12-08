/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀 src/intent 原始碼 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FLOW_WINDOW_MS, judgeFlows, parseMonitorCaseSummary, type FlowMetadataEvent, type MonitorCaseSummary } from "@semantic-defense/contracts";
import { createFlowTables, insertFlowEvents } from "@semantic-defense/flow-store/testing";
import type { Queryable } from "../src/db.js";
import { CASE_TTL_MS, accumulateCase, upsertCaseHit } from "../src/cases.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * S3 摘要建構器。實作後 it.fails 已改回 it()。不使用 TEST_ONLY_RED_OK。
 * 規則：
 * - 選窗：該案命中裡 confidence 最大的 window_start；同分取較晚。同窗先取各列 confidence 的最大，不用 ontime。
 * - 命中歸屬：src_ip 對上案件，且 first_seen_at ∈ [created_at, resolved_at ?? expires_at)。窗起點可以早於開案。
 * - top_dst_ports：count 遞減，同 count 較小埠在前，長度 min(u, 5)。
 * - port_ranges：1–1023／1024–49151／49152–65535，三段相加 = n。
 * - median：排序後奇數取正中；偶數取兩個中間值的平均後無條件進位（總召 12/9 04:19 裁示、04:21 釐清）。
 * - src_scope：isGlobalUnicast 為 public，其餘為 private。
 * - n／u／s／h／confidence／reasons 與把同一窗 flow 折成一組的 judgeFlows 相同。
 * - 輸出必過 parseMonitorCaseSummary；不合法、無流量、無表 → {ok:false, reason:"schema_mismatch"}。
 * - 序列化不含輸入 IP、app_id、sensor_id、flow id。summary_sha256 為 hex64，鍵序不影響。
 */

const T0 = Date.parse("2026-11-09T00:00:00.000Z");
const WIN = FLOW_WINDOW_MS;
const KEYS = [
  "app_count", "bytes_out", "case_id", "cert_fp_distinct_count", "confidence", "h", "n", "packets",
  "port_ranges", "reasons", "s", "sensor_count", "sni_distinct_count", "sni_missing_ratio", "src_scope",
  "top_dst_ports", "u", "window_end", "window_start",
];
const RICH_IP = "64.0.113.77";
const RICH_DST = "8.8.4.4";
const RICH: { port: number; bytes: number; packets: number; duration: number }[] = [
  { port: 443, bytes: 0, packets: 1, duration: 10 }, { port: 443, bytes: 0, packets: 1, duration: 10 },
  { port: 443, bytes: 0, packets: 1, duration: 10 }, { port: 22, bytes: 0, packets: 1, duration: 10 },
  { port: 22, bytes: 100, packets: 1, duration: 1000 }, { port: 80, bytes: 10, packets: 1, duration: 1000 },
  { port: 80, bytes: 90, packets: 5, duration: 1000 }, { port: 8080, bytes: 20, packets: 5, duration: 1000 },
  { port: 8443, bytes: 80, packets: 5, duration: 1000 }, { port: 50000, bytes: 30, packets: 5, duration: 1000 },
  { port: 50001, bytes: 70, packets: 5, duration: 1000 }, { port: 50002, bytes: 40, packets: 5, duration: 1000 },
  { port: 50003, bytes: 60, packets: 3, duration: 1000 }, { port: 50004, bytes: 50, packets: 4, duration: 1000 },
];

type Result = { ok: true; summary: MonitorCaseSummary } | { ok: false; reason: string };
type Api = {
  buildMonitorCaseSummary: (q: Queryable, caseId: string) => Promise<Result>;
  summarySha256: (summary: MonitorCaseSummary) => string;
};
type HitIn = { start: number; confidence: number; sensor: string; appId: string; seenAt: number; ontime?: number | null };
type FlowIn = {
  ip: string; at: number; port: number; sensor: string; appId: string; bytes: number;
  packets: number; duration: number; flowId: string; dst: string; srcPort: number;
  sni?: string;
  cert?: string;
};

let app: ControlApi;
let loaded: Promise<Api> | undefined;

function api(): Promise<Api> {
  const href = new URL("../src/intent/summary.js", import.meta.url).href;
  loaded ??= import(href) as Promise<Api>;
  return loaded;
}

function fid(n: number): string {
  return `f10w1eak-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function hitAt(start: number, confidence: number, seenAt: number, over: Partial<HitIn> = {}): HitIn {
  return { sensor: "sensor-1", appId: "app-1", ...over, start, confidence, seenAt };
}

function one(ip: string, at: number, port: number, over: Partial<FlowIn> = {}): FlowIn {
  return {
    sensor: "sensor-1", appId: "app-1", bytes: 10, packets: 2, duration: 1000,
    flowId: randomUUID(), dst: "9.9.9.9", srcPort: 40000, ...over, ip, at, port,
  };
}

function toFlow(row: FlowIn): FlowMetadataEvent {
  const flow: FlowMetadataEvent = {
    flow_id: row.flowId, app_id: row.appId, ts: new Date(row.at).toISOString(), src_ip: row.ip, dst_ip: row.dst,
    src_port: row.srcPort, dst_port: row.port, protocol: "tcp", bytes_in: 1, bytes_out: row.bytes,
    packets: row.packets, duration_ms: row.duration,
  };
  if (row.sni !== undefined) flow.tls_sni = row.sni;
  if (row.cert !== undefined) flow.tls_server_cert_sha256 = row.cert;
  return flow;
}

function seat(i: number): { sensor: string; appId: string } {
  if (i < 5) return { sensor: "sensor-one", appId: "app-alpha" };
  if (i < 10) return { sensor: "sensor-one", appId: "app-beta" };
  return { sensor: "sensor-two", appId: "app-beta" };
}

function richRows(): FlowIn[] {
  return RICH.map((row, i) => ({
    ip: RICH_IP, at: T0, ...row, ...seat(i), flowId: fid(i + 1), dst: RICH_DST, srcPort: 40000,
  }));
}

function noiseRows(): FlowIn[] {
  const shared = { bytes: 1, packets: 1, duration: 1000, dst: RICH_DST, srcPort: 40000, port: 9 };
  return [
    { ...shared, ip: RICH_IP, at: T0 + WIN, sensor: "sensor-one", appId: "app-alpha", flowId: fid(21) },
    { ...shared, ip: "1.2.3.4", at: T0, sensor: "sensor-one", appId: "app-alpha", flowId: fid(22) },
    { ...shared, ip: RICH_IP, at: T0, sensor: "sensor-gamma", appId: "app-gamma", flowId: fid(23) },
  ];
}

function expectSummary(result: Result): MonitorCaseSummary {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  const parsed = parseMonitorCaseSummary(result.summary);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error("schema");
  expect(parsed.value).toEqual(result.summary);
  expect(Object.keys(result.summary).sort()).toEqual(KEYS);
  return result.summary;
}

function assertClosed(value: unknown, secrets: readonly string[]): void {
  const text = JSON.stringify(value);
  for (const secret of secrets) expect(text.includes(secret), secret).toBe(false);
}

function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => reverseKeys(item));
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value).reverse().map(([key, item]) => [key, reverseKeys(item)]);
  return Object.fromEntries(entries);
}

function collapsed(rows: FlowIn[], windowStart: string) {
  const grouped = rows.map((row) => ({ ...toFlow(row), app_id: "g", src_ip: "64.0.113.1", ts: windowStart }));
  const verdict = judgeFlows(grouped)[0];
  if (!verdict) throw new Error("no verdict");
  return verdict;
}

async function resetDb(): Promise<void> {
  await app.db.exec("TRUNCATE TABLE blacklist_cases, case_hits RESTART IDENTITY CASCADE");
  const ready = await app.db.query<{ ok: boolean }>("SELECT to_regclass('flow_events') IS NOT NULL AS ok");
  if (ready.rows[0]?.ok !== true) {
    await createFlowTables(app.db);
    return;
  }
  await app.db.exec("TRUNCATE TABLE flow_events");
}

async function openCase(ip: string, at: number): Promise<string> {
  const row = await app.db.tx((q) => accumulateCase(q, { ip, confidence: 0.6, late: false }, at));
  return row.case_id;
}

async function putHit(ip: string, hit: HitIn): Promise<void> {
  await app.db.tx((q) => upsertCaseHit(q, {
    src_ip: ip, sensor_id: hit.sensor, app_id: hit.appId, window_start: hit.start,
    confidence: hit.confidence, ontime_confidence: hit.ontime === undefined ? hit.confidence : hit.ontime,
  }, hit.seenAt));
}

async function putFlows(rows: FlowIn[]): Promise<void> {
  const n = await insertFlowEvents(app.db, rows.map((row) => ({ sensorId: row.sensor, receivedAt: row.at, flow: toFlow(row) })));
  expect(n).toBe(rows.length);
}

async function seedSimple(ip: string, at: number, hits: HitIn[], flows: FlowIn[]): Promise<string> {
  const id = await openCase(ip, at);
  for (const hit of hits) await putHit(ip, hit);
  await putFlows(flows);
  return id;
}

async function seedRich(): Promise<string> {
  const id = await openCase(RICH_IP, T0);
  const places = [
    { sensor: "sensor-one", appId: "app-alpha" },
    { sensor: "sensor-one", appId: "app-beta" },
    { sensor: "sensor-two", appId: "app-beta" },
  ];
  for (const place of places) await putHit(RICH_IP, { start: T0, confidence: 0.6, seenAt: T0, ...place });
  await putFlows([...richRows(), ...noiseRows()]);
  return id;
}

beforeAll(async () => {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(app.db);
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => { await resetDb(); });

describe("選窗與命中歸屬", () => {
  it("多窗取信心最高，同分取較晚；同窗取最大 confidence，不用 ontime", async () => {
    const { buildMonitorCaseSummary: build } = await api();
    const ip = "64.0.113.50";
    const w0 = T0;
    const w1 = T0 + WIN;
    const w2 = T0 + 2 * WIN;
    const id = await seedSimple(ip, T0, [
      hitAt(w0, 0.2, T0, { sensor: "sensor-a", ontime: 0.99 }),
      hitAt(w0, 0.5, T0, { sensor: "sensor-b", ontime: 0.1 }),
      hitAt(w1, 0.5, T0, { ontime: 0 }),
      hitAt(w2, 0.4, T0, { ontime: 0.99 }),
    ], [
      one(ip, w0, 443, { sensor: "sensor-b" }),
      one(ip, w1, 80),
      one(ip, w2, 22),
    ]);
    const summary = expectSummary(await build(app.db, id));
    expect(summary.window_start).toBe(new Date(w1).toISOString());
    expect(Date.parse(summary.window_end) - Date.parse(summary.window_start)).toBe(WIN);
    await resetDb();
    const earlier = await seedSimple("64.0.113.51", T0, [
      hitAt(w0, 0.95, T0), hitAt(w1, 0.9, T0),
    ], [one("64.0.113.51", w0, 443), one("64.0.113.51", w1, 80)]);
    expect(expectSummary(await build(app.db, earlier)).window_start).toBe(new Date(w0).toISOString());
    await resetDb();
    const higher = await seedSimple("64.0.113.59", T0, [
      hitAt(w0, 0.4, T0), hitAt(w1, 0.8, T0),
    ], [one("64.0.113.59", w0, 443), one("64.0.113.59", w1, 80)]);
    expect(expectSummary(await build(app.db, higher)).window_start).toBe(new Date(w1).toISOString());
  });

  it("舊案不吃下一案的命中；窗起點可以早於開案", async () => {
    const { buildMonitorCaseSummary: build } = await api();
    const ip = "64.0.113.52";
    const oldId = await seedSimple(ip, T0, [hitAt(T0, 0.4, T0)], [one(ip, T0, 443)]);
    const later = T0 + CASE_TTL_MS;
    const newId = await seedSimple(ip, later, [hitAt(T0 + WIN, 0.99, later)], [one(ip, T0 + WIN, 80)]);
    expect(expectSummary(await build(app.db, oldId)).window_start).toBe(new Date(T0).toISOString());
    expect(expectSummary(await build(app.db, newId)).window_start).toBe(new Date(T0 + WIN).toISOString());
    await resetDb();
    const early = T0 - WIN;
    const lateId = await seedSimple("64.0.113.53", T0, [hitAt(early, 0.7, T0)], [one("64.0.113.53", early, 443)]);
    expect(expectSummary(await build(app.db, lateId)).window_start).toBe(new Date(early).toISOString());
  });
});

describe("聚合、分布、範圍", () => {
  it("特徵沿用 judgeFlows；埠序、長度、三段加總、平均後進位、計數，且不含識別子", async () => {
    const { buildMonitorCaseSummary: build } = await api();
    const summary = expectSummary(await build(app.db, await seedRich()));
    const verdict = collapsed(richRows(), summary.window_start);
    expect(summary).toMatchObject({
      n: verdict.n, u: verdict.u, s: verdict.s, h: verdict.h, confidence: verdict.confidence, reasons: verdict.reasons,
    });
    expect(summary.n).toBe(14);
    expect(summary.u).toBe(10);
    expect(summary.h).toBe(false);
    expect(summary.s).toBeGreaterThan(0);
    expect(summary.packets.median).toBe(4);
    expect(summary.top_dst_ports).toEqual([
      { port: 443, count: 3 }, { port: 22, count: 2 }, { port: 80, count: 2 },
      { port: 8080, count: 1 }, { port: 8443, count: 1 },
    ]);
    expect(summary.top_dst_ports).toHaveLength(Math.min(summary.u, 5));
    expect(summary.port_ranges).toEqual({ well_known: 7, registered: 2, dynamic: 5 });
    const ranges = summary.port_ranges;
    expect(ranges.well_known + ranges.registered + ranges.dynamic).toBe(summary.n);
    expect(summary.bytes_out).toEqual({ min: 0, median: 35, max: 100 });
    expect(summary.packets).toEqual({ min: 1, median: 4, max: 5 });
    expect(summary.app_count).toBe(2);
    expect(summary.sensor_count).toBe(2);
    expect(summary.src_scope).toBe("public");
    assertClosed(summary, [
      RICH_IP, `${RICH_IP}/32`, RICH_DST, "1.2.3.4", "64.0.113.1", "00000000-0000-4000-8000-000000000001",
      "app-alpha", "app-beta", "app-gamma", "sensor-one", "sensor-two", "sensor-gamma", "40000",
      ...Array.from({ length: 23 }, (_, i) => fid(i + 1)),
    ]);
  });

  it("奇數筆 median 取正中；埠界 1023／1024／49151／49152", async () => {
    const { buildMonitorCaseSummary: build } = await api();
    const ip = "64.0.113.60";
    const odd = expectSummary(await build(app.db, await seedSimple(ip, T0, [hitAt(T0, 0.6, T0)], [
      one(ip, T0, 443, { bytes: 9, packets: 8, flowId: fid(31) }),
      one(ip, T0, 443, { bytes: 1, packets: 2, flowId: fid(32) }),
      one(ip, T0, 443, { bytes: 4, packets: 5, flowId: fid(33) }),
    ])));
    expect(odd.bytes_out).toEqual({ min: 1, median: 4, max: 9 });
    expect(odd.packets).toEqual({ min: 2, median: 5, max: 8 });
    expect(odd.top_dst_ports).toHaveLength(Math.min(odd.u, 5));
    await resetDb();
    const edgeIp = "64.0.113.61";
    const edge = expectSummary(await build(app.db, await seedSimple(edgeIp, T0, [hitAt(T0, 0.6, T0)], [
      one(edgeIp, T0, 49152), one(edgeIp, T0, 1023), one(edgeIp, T0, 49151), one(edgeIp, T0, 1024),
    ])));
    expect(edge.top_dst_ports.map((row) => row.port)).toEqual([1023, 1024, 49151, 49152]);
    expect(edge.port_ranges).toEqual({ well_known: 1, registered: 2, dynamic: 1 });
    expect(edge.port_ranges.well_known + edge.port_ranges.registered + edge.port_ranges.dynamic).toBe(edge.n);
  });

  it("src_scope 依案件 IP：全域單播為 public，其餘為 private", async () => {
    const { buildMonitorCaseSummary: build } = await api();
    const rows: { ip: string; scope: "private" | "public" }[] = [
      { ip: "10.1.2.3", scope: "private" }, { ip: "172.16.4.5", scope: "private" },
      { ip: "192.168.9.9", scope: "private" }, { ip: "100.64.1.8", scope: "private" },
      { ip: "fd12:3456::9", scope: "private" }, { ip: "198.18.0.9", scope: "private" },
      { ip: "64.0.113.20", scope: "public" }, { ip: "1.2.3.4", scope: "public" },
    ];
    for (const row of rows) {
      await resetDb();
      const id = await seedSimple(row.ip, T0, [hitAt(T0, 0.6, T0)], [one(row.ip, T0, 443)]);
      const summary = expectSummary(await build(app.db, id));
      expect(summary.src_scope, row.ip).toBe(row.scope);
      assertClosed(summary, [row.ip, `${row.ip}/32`, `${row.ip}/128`]);
    }
  });
});

describe("固定失敗與雜湊", () => {
  it("找不到案件、沒有命中窗，回固定結果；非法 id 不查資料庫", async () => {
    const { buildMonitorCaseSummary: build } = await api();
    const q: Queryable = { query: () => Promise.reject(new Error("should-not-query")) };
    expect(await build(q, "not-a-uuid")).toEqual({ ok: false, reason: "case_not_found" });
    expect(await build(q, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee-ff")).toEqual({ ok: false, reason: "case_not_found" });
    expect(await build(q, "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz")).toEqual({ ok: false, reason: "case_not_found" });
    expect(await build(app.db, "00000000-0000-4000-8000-000000000099")).toEqual({ ok: false, reason: "case_not_found" });
    const id = await openCase("64.0.113.54", T0);
    expect(await build(app.db, id)).toEqual({ ok: false, reason: "no_window" });
    assertClosed(await build(q, "not-a-uuid"), ["not-a-uuid"]);
  });

  it("埠 0 或沒有流量或不存在的表 → schema_mismatch，不含輸入", async () => {
    const { buildMonitorCaseSummary: build } = await api();
    const ip = "64.0.113.55";
    const badId = await seedSimple(ip, T0, [hitAt(T0, 0.6, T0, { sensor: "sensor-bad", appId: "app-bad" })], [
      one(ip, T0, 0, { flowId: fid(90), dst: "8.8.8.8", sensor: "sensor-bad", appId: "app-bad" }),
    ]);
    const bad = await build(app.db, badId);
    expect(bad).toEqual({ ok: false, reason: "schema_mismatch" });
    assertClosed(bad, [ip, `${ip}/32`, fid(90), "app-bad", "sensor-bad", "8.8.8.8"]);
    await resetDb();
    const empty = await seedSimple("64.0.113.56", T0, [hitAt(T0, 0.6, T0)], []);
    expect(await build(app.db, empty)).toEqual({ ok: false, reason: "schema_mismatch" });
    await resetDb();
    const dropped = await seedSimple("64.0.113.57", T0, [hitAt(T0, 0.6, T0)], [one("64.0.113.57", T0, 443)]);
    await app.db.exec("DROP TABLE flow_events");
    expect(await build(app.db, dropped)).toEqual({ ok: false, reason: "schema_mismatch" });
  });

  it("summary_sha256 為 hex64，同輸入同雜湊，鍵序不影響，不合法則固定錯誤", async () => {
    const { buildMonitorCaseSummary: build, summarySha256: digest } = await api();
    const ip = "64.0.113.58";
    const summary = expectSummary(await build(app.db, await seedSimple(ip, T0, [hitAt(T0, 0.6, T0)], [
      one(ip, T0, 443, { bytes: 4, packets: 2 }),
    ])));
    const again = expectSummary(await build(app.db, summary.case_id));
    const first = digest(summary);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(digest(again)).toBe(first);
    expect(digest(reverseKeys(summary) as MonitorCaseSummary)).toBe(first);
    await resetDb();
    const other = expectSummary(await build(app.db, await seedSimple(ip, T0, [hitAt(T0, 0.6, T0)], [
      one(ip, T0, 443, { bytes: 9, packets: 8 }),
    ])));
    expect(digest(other)).not.toBe(first);
    const leaked = { src_ip: ip, note: "free" } as unknown as MonitorCaseSummary;
    expect(() => digest(leaked)).toThrow("schema_mismatch");
    let message = "";
    try { digest(leaked); } catch (err) { message = err instanceof Error ? err.message : ""; }
    expect(message).toBe("schema_mismatch");
    expect(message.includes(ip)).toBe(false);
  });

  it("建構器原始碼不寫日誌", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/intent/summary.ts", import.meta.url)), "utf8");
    expect(src.includes("console")).toBe(false);
    expect(src.includes("logger")).toBe(false);
    expect(src.includes(".log(")).toBe(false);
    expect(src.includes("stdout")).toBe(false);
    expect(src.includes("stderr")).toBe(false);
  });
});

/**
 * O5b 窗內計數（總召 12/2 15:02 裁示）。實作後 it.fails 已改回 it()。
 * 沒有流、沒有表、或 TLS 欄不齊：不產生 NaN／Infinity。欄不齊時省略三計數，與沒有這些欄位相同。
 * 欄齊且有流：沒有 SNI 的比例、相異 SNI 數、相異指紋數。序列化後不含 SNI 原文或指紋 hex。
 */
const SNI_A = "leak-o5b-a.example";
const SNI_B = "leak-o5b-b.example";
const FP_A = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const FP_B = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

function sniRatio(summary: MonitorCaseSummary): unknown {
  return (summary as { sni_missing_ratio?: unknown }).sni_missing_ratio;
}
function sniDistinct(summary: MonitorCaseSummary): unknown {
  return (summary as { sni_distinct_count?: unknown }).sni_distinct_count;
}
function certDistinct(summary: MonitorCaseSummary): unknown {
  return (summary as { cert_fp_distinct_count?: unknown }).cert_fp_distinct_count;
}

function assertNoNonFinite(value: unknown): void {
  if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
  else if (Array.isArray(value)) for (const item of value) assertNoNonFinite(item);
  else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) assertNoNonFinite(item);
  }
}

function plainCountKeys(): string[] {
  return KEYS.filter((key) => key !== "sni_missing_ratio" && key !== "sni_distinct_count" && key !== "cert_fp_distinct_count");
}

async function built(ip: string, flows: FlowIn[]): Promise<MonitorCaseSummary> {
  const { buildMonitorCaseSummary: build } = await api();
  return expectSummary(await build(app.db, await seedSimple(ip, T0, [hitAt(T0, 0.6, T0)], flows)));
}

async function summaryWithoutTlsColumns(drop: () => Promise<unknown>): Promise<void> {
  const { buildMonitorCaseSummary: build, summarySha256: digest } = await api();
  const ip = "64.0.113.85";
  const id = await seedSimple(ip, T0, [hitAt(T0, 0.6, T0)], [one(ip, T0, 443, { flowId: fid(85) })]);
  try {
    await drop();
    const result = await build(app.db, id);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.summary).sort()).toEqual(plainCountKeys());
    const text = JSON.stringify(result);
    expect(text).not.toContain("sni_missing_ratio");
    expect(text).not.toContain("sni_distinct_count");
    expect(text).not.toContain("cert_fp_distinct_count");
    assertNoNonFinite(result);
    const parsed = parseMonitorCaseSummary(result.summary);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toEqual(result.summary);
    expect(digest(result.summary)).toBe(digest(parsed.value));
    assertClosed(result, [ip, fid(85)]);
  } finally {
    await createFlowTables(app.db);
  }
}

describe("O5b 窗內 SNI／憑證計數（總召 12/2 15:02 裁示）", () => {
  it("沒有流或沒有表時固定 schema_mismatch，且沒有 NaN／Infinity", async () => {
    const { buildMonitorCaseSummary: build } = await api();
    const empty = await seedSimple("64.0.113.86", T0, [hitAt(T0, 0.6, T0)], []);
    const noFlows = await build(app.db, empty);
    expect(noFlows).toEqual({ ok: false, reason: "schema_mismatch" });
    assertNoNonFinite(noFlows);
    expect(JSON.stringify(noFlows)).not.toMatch(/NaN|Infinity/);
    await resetDb();
    const id = await seedSimple("64.0.113.87", T0, [hitAt(T0, 0.6, T0)], [one("64.0.113.87", T0, 443)]);
    await app.db.exec("DROP TABLE flow_events");
    const noTable = await build(app.db, id);
    expect(noTable).toEqual({ ok: false, reason: "schema_mismatch" });
    assertNoNonFinite(noTable);
    expect(JSON.stringify(noTable)).not.toMatch(/NaN|Infinity/);
  });

  it("TLS 欄不齊時省略三計數，與沒有這些欄位相同", async () => {
    await summaryWithoutTlsColumns(() => app.db.exec("ALTER TABLE flow_events DROP COLUMN IF EXISTS tls_sni"));
    await resetDb();
    await summaryWithoutTlsColumns(async () => {
      await app.db.exec("ALTER TABLE flow_events DROP COLUMN IF EXISTS tls_sni");
      await app.db.exec("ALTER TABLE flow_events DROP COLUMN IF EXISTS tls_server_cert_sha256");
    });
  });

  it("有流且欄齊：全缺為 1／0／0，序列化不含原文", async () => {
    const ip = "64.0.113.80";
    const summary = await built(ip, [one(ip, T0, 443), one(ip, T0, 80)]);
    expect(sniRatio(summary)).toBe(1);
    expect(sniDistinct(summary)).toBe(0);
    expect(certDistinct(summary)).toBe(0);
    assertNoNonFinite(summary);
    assertClosed(summary, [ip]);
  });

  it("依窗內流計算比例與相異數，相同值只算一次，序列化不含原文或指紋", async () => {
    const ip = "64.0.113.81";
    const mixed = await built(ip, [
      one(ip, T0, 443, { sni: SNI_A, cert: FP_A, flowId: fid(81) }),
      one(ip, T0, 443, { sni: SNI_A, cert: FP_A, flowId: fid(82) }),
      one(ip, T0, 8443, { sni: SNI_B, cert: FP_B, flowId: fid(83) }),
      one(ip, T0, 80, { flowId: fid(84) }),
    ]);
    expect(mixed.n).toBe(4);
    expect(sniRatio(mixed)).toBe(0.25);
    expect(sniDistinct(mixed)).toBe(2);
    expect(certDistinct(mixed)).toBe(2);
    assertClosed(mixed, [SNI_A, SNI_B, FP_A, FP_B, "leak-o5b", ip]);
    await resetDb();
    const shared = await built("64.0.113.82", [
      one("64.0.113.82", T0, 443, { sni: SNI_A, cert: FP_A }),
      one("64.0.113.82", T0, 80, { sni: SNI_B, cert: FP_A }),
      one("64.0.113.82", T0, 22, { sni: SNI_A }),
    ]);
    expect(sniRatio(shared)).toBe(0);
    expect(sniDistinct(shared)).toBe(2);
    expect(certDistinct(shared)).toBe(1);
    assertClosed(shared, [SNI_A, SNI_B, FP_A, "64.0.113.82"]);
  });

  it("不計入窗外、他址、未命中 sensor 的流", async () => {
    const ip = "64.0.113.83";
    const other = "64.0.113.84";
    const id = await seedSimple(ip, T0, [hitAt(T0, 0.6, T0)], [
      one(ip, T0, 443, { sni: SNI_A, cert: FP_A }),
      one(ip, T0 + WIN, 443, { sni: SNI_B, cert: FP_B }),
      one(other, T0, 443, { sni: SNI_B, cert: FP_B }),
      one(ip, T0, 80, { sensor: "sensor-x", appId: "app-x", sni: SNI_B, cert: FP_B }),
    ]);
    const { buildMonitorCaseSummary: build } = await api();
    const summary = expectSummary(await build(app.db, id));
    expect(summary.n).toBe(1);
    expect(sniRatio(summary)).toBe(0);
    expect(sniDistinct(summary)).toBe(1);
    expect(certDistinct(summary)).toBe(1);
    assertClosed(summary, [SNI_A, SNI_B, FP_A, FP_B, ip, other]);
    assertNoNonFinite(summary);
  });
});
