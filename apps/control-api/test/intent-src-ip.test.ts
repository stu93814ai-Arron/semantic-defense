/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀 tls-window-counts 原始碼 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FLOW_WINDOW_MS, type MonitorCaseSummary } from "@semantic-defense/contracts";
import { createFlowTables } from "@semantic-defense/flow-store/testing";
import { hostCidr } from "../src/auto-blacklist.js";
import { accumulateCase, upsertCaseHit } from "../src/cases.js";
import { buildMonitorCaseSummary } from "../src/intent/summary.js";
import { readCaseWindow } from "../src/tls-window-counts.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * A5：src_ip 在讀取時用 sd_flow_src_inet 比對。實作前為 it.fails；實作後改回 it。
 * hostCidr 拒絕 IPv4-mapped，也拒絕 192.0.2.1（文件位址）。讀取把 mapped 折成內嵌 v4，
 * 所以只與 hostCidr 會接受的 v4 案件鍵對上，不另開一案。
 */

const T0 = Date.parse("2026-11-09T00:00:00.000Z");
const WIN = FLOW_WINDOW_MS;
const SENSOR = "sensor-1";
const APP = "app-1";
const KEYS = new Set([JSON.stringify([SENSOR, APP])]);

let app: ControlApi;

function summaryOf(built: Awaited<ReturnType<typeof buildMonitorCaseSummary>>): MonitorCaseSummary {
  expect(built.ok).toBe(true);
  if (!built.ok) throw new Error("summary missing");
  return built.summary;
}

async function resetDb(): Promise<void> {
  await app.db.exec("TRUNCATE TABLE blacklist_cases, case_hits RESTART IDENTITY");
  await app.db.exec("TRUNCATE TABLE flow_events");
}

async function openCase(ip: string): Promise<string> {
  const row = await app.db.tx((q) => accumulateCase(q, { ip, confidence: 0.6, late: false }, T0));
  await app.db.tx((q) => upsertCaseHit(q, {
    src_ip: ip, sensor_id: SENSOR, app_id: APP, window_start: T0,
    confidence: 0.6, ontime_confidence: 0.6,
  }, T0));
  return row.case_id;
}

async function rawFlow(id: string, ip: string, port: number, sni: string | null): Promise<void> {
  await app.db.query(
    `INSERT INTO flow_events (
      flow_id, app_id, ts, src_ip, dst_ip, src_port, dst_port, protocol,
      bytes_in, bytes_out, packets, duration_ms, sensor_id, received_at, ts_ms, tls_sni
    ) VALUES ($1, $2, $3, $4, '9.9.9.9', 40000, $5, 'tcp', 1, 10, 2, 1000, $6, $7, $7, $8)`,
    [id, APP, new Date(T0).toISOString(), ip, port, SENSOR, T0, sni],
  );
}

function windowSqlSource(): string {
  const src = readFileSync(fileURLToPath(new URL("../src/tls-window-counts.ts", import.meta.url)), "utf8");
  const start = src.indexOf("function windowSql");
  const end = src.indexOf("async function tlsColumnsReady");
  return src.slice(start, end);
}

beforeAll(async () => {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(app.db);
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => { await resetDb(); });

describe("src_ip inet 讀取", () => {
  it.fails("三種 IPv6 寫法都計入 n、u 與 SNI，非法字與 zone 不計入也不讓查詢失敗", async () => {
    const ip = "2001:db9::1";
    const id = await openCase(ip);
    await rawFlow("v6-a", "2001:db9::1", 443, "a.example");
    await rawFlow("v6-b", "2001:DB9::1", 80, "b.example");
    await rawFlow("v6-c", "2001:0db9:0000:0000:0000:0000:0000:0001", 22, "c.example");
    await rawFlow("v6-other", "2001:db9::2", 443, "d.example");
    await rawFlow("bad", "not an ip", 9, null);
    await rawFlow("zone", "fe80::1%eth0", 9, null);
    const summary = summaryOf(await buildMonitorCaseSummary(app.db, id));
    expect(summary.n).toBe(3);
    expect(summary.u).toBe(3);
    expect(summary.sni_distinct_count).toBe(3);
  });

  it.fails("IPv4-mapped 折到 hostCidr 接受的 v4，192.0.2.1 兩種寫法都不成案件鍵但仍算同一位址", async () => {
    expect(hostCidr("64.0.113.20")).toBe("64.0.113.20/32");
    expect(hostCidr("::ffff:64.0.113.20")).toBeNull();
    expect(hostCidr("192.0.2.1")).toBeNull();
    expect(hostCidr("::ffff:192.0.2.1")).toBeNull();
    const id = await openCase("64.0.113.20");
    await rawFlow("v4", "64.0.113.20", 443, "a.example");
    await rawFlow("map", "::ffff:64.0.113.20", 80, "b.example");
    await rawFlow("map-up", "::FFFF:64.0.113.20", 22, "c.example");
    await rawFlow("other", "64.0.113.21", 443, "d.example");
    const summary = summaryOf(await buildMonitorCaseSummary(app.db, id));
    expect(summary.n).toBe(3);
    expect(summary.u).toBe(3);
    await rawFlow("doc", "192.0.2.1", 443, null);
    await rawFlow("doc-map", "::ffff:192.0.2.1", 80, null);
    await rawFlow("doc-hex", "::ffff:c000:201", 22, null);
    await rawFlow("doc-bad", "not an ip", 9, null);
    await rawFlow("doc-zone", "fe80::1%eth0", 9, null);
    const doc = await readCaseWindow(app.db, "192.0.2.1", T0, T0 + WIN, KEYS);
    expect(doc.rows).toHaveLength(3);
  });

  it.fails("位址參數維持 $3，含引號與 SQL 片段時不丟錯也不多算", async () => {
    const body = windowSqlSource();
    expect(body).toContain("sd_flow_src_inet(src_ip) = sd_flow_src_inet($3)");
    expect(body.includes("src_ip::inet")).toBe(false);
    expect(body.includes("${address}")).toBe(false);
    expect(body.includes("192.0.2.1")).toBe(false);
    await rawFlow("v4", "64.0.113.20", 443, null);
    const odd = "64.0.113.20' OR '1'='1";
    const got = await readCaseWindow(app.db, odd, T0, T0 + WIN, KEYS);
    expect(got.rows).toHaveLength(0);
    const real = await readCaseWindow(app.db, "64.0.113.20", T0, T0 + WIN, KEYS);
    expect(real.rows).toHaveLength(1);
  });
});
