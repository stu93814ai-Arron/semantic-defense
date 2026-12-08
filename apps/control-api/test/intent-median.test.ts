import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { judgeFlows, medianOf, type FlowMetadataEvent, type MonitorCaseSummary } from "@semantic-defense/contracts";
import { createFlowTables, insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { accumulateCase, upsertCaseHit } from "../src/cases.js";
import { buildMonitorCaseSummary } from "../src/intent/summary.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * 中位數與 (sensor, app) 合併。實作後 it.fails 已改回 it()。
 * 總召 12/9 04:19 裁示、04:21 釐清：共用平均，摘要欄位再無條件進位。
 */

const APP = "app-1";

let control: ControlApi;

type Row = { port: number; packets: number; sensor?: string; app?: string };

async function reset(): Promise<void> {
  await control.db.exec("TRUNCATE TABLE blacklist_cases, case_hits, flow_events RESTART IDENTITY CASCADE");
}

async function seed(ip: string, rows: Row[]): Promise<MonitorCaseSummary> {
  await control.db.tx((q) => accumulateCase(q, { ip, confidence: 0.6, late: false }, T0));
  const places = new Set(rows.map((row) => `${row.sensor ?? "sensor-1"}\t${row.app ?? APP}`));
  for (const place of places) {
    const [sensor, appId] = place.split("\t");
    await control.db.tx((q) => upsertCaseHit(q, {
      src_ip: ip, sensor_id: sensor!, app_id: appId!, window_start: T0, confidence: 0.6, ontime_confidence: 0.6,
    }, T0));
  }
  const flows = rows.map((row) => ({
    sensorId: row.sensor ?? "sensor-1",
    receivedAt: T0,
    flow: {
      flow_id: randomUUID(), app_id: row.app ?? APP, ts: new Date(T0).toISOString(), src_ip: ip, dst_ip: "10.0.0.1",
      src_port: 40000, dst_port: row.port, protocol: "tcp" as const, bytes_in: 1, bytes_out: 10,
      packets: row.packets, duration_ms: 1000,
    } satisfies FlowMetadataEvent,
  }));
  expect(await insertFlowEvents(control.db, flows)).toBe(rows.length);
  const built = await buildMonitorCaseSummary(control.db, (
    await control.db.query<{ case_id: string }>("SELECT case_id FROM blacklist_cases")
  ).rows[0]!.case_id);
  expect(built.ok).toBe(true);
  if (!built.ok) throw new Error("summary missing");
  return built.summary;
}

beforeAll(async () => {
  control = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(control.db);
});
afterAll(async () => { if (control) await control.close(); });
beforeEach(async () => { await reset(); });

describe("平均後進位", () => {
  it("封包中位數 2.5 進位成 3 且 h 為真；3.5 進位成 4 且 h 為假", async () => {
    const low = [1, 1, 1, 1, 2, 3, 4, 4, 4, 4];
    const summary = await seed("64.0.113.70", low.map((packets, i) => ({ port: 20 + i, packets })));
    expect(summary.n).toBeGreaterThanOrEqual(5);
    expect(summary.u).toBeGreaterThanOrEqual(10);
    expect(medianOf(low)).toBe(2.5);
    expect(summary.packets.median).toBe(3);
    expect(summary.h).toBe(medianOf(low) <= 3);
    await reset();
    const high = [1, 1, 1, 1, 3, 4, 5, 5, 5, 5];
    const upper = await seed("64.0.113.71", high.map((packets, i) => ({ port: 20 + i, packets })));
    expect(upper.n).toBeGreaterThanOrEqual(5);
    expect(upper.u).toBeGreaterThanOrEqual(10);
    expect(medianOf(high)).toBe(3.5);
    expect(upper.packets.median).toBe(4);
    expect(upper.h).toBe(medianOf(high) <= 3);
  });
});

describe("(sensor, app) 合併", () => {
  it("單一組的 n／u／s／h／信心／理由與 judgeFlows 逐欄相同", async () => {
    const rows = [1, 2, 3, 4, 5].map((packets) => ({ port: 443, packets }));
    const summary = await seed("64.0.113.72", rows);
    const [verdict] = judgeFlows(rows.map((row) => ({
      flow_id: "x", app_id: APP, ts: new Date(T0).toISOString(), src_ip: "64.0.113.72", dst_ip: "10.0.0.1",
      src_port: 1, dst_port: row.port, protocol: "tcp" as const, bytes_in: 0, bytes_out: 10,
      packets: row.packets, duration_ms: 1000,
    })));
    expect(summary).toMatchObject({
      n: verdict!.n, u: verdict!.u, s: verdict!.s, h: verdict!.h,
      confidence: verdict!.confidence, reasons: verdict!.reasons,
    });
    expect(summary.app_count).toBe(1);
    expect(summary.sensor_count).toBe(1);
  });

  it("多組的 n 是筆數和、u 是埠聯集，組數另計", async () => {
    const summary = await seed("64.0.113.73", [
      { port: 20, packets: 4, sensor: "sensor-a", app: "app-a" },
      { port: 21, packets: 4, sensor: "sensor-a", app: "app-a" },
      { port: 21, packets: 4, sensor: "sensor-b", app: "app-b" },
      { port: 22, packets: 4, sensor: "sensor-b", app: "app-b" },
    ]);
    expect(summary.n).toBe(4);
    expect(summary.u).toBe(3);
    expect(summary.app_count).toBe(2);
    expect(summary.sensor_count).toBe(2);
  });
});
