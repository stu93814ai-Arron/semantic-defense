import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FLOW_WINDOW_MS, type FlowMetadataEvent } from "@semantic-defense/contracts";
import { createFlowTables, insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { upsertCaseHit } from "../src/cases.js";
import { IntentChannelPool } from "../src/intent/channels.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { adviceIp, OK_OUTPUT, openFlow, resetAdviceRows } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * M4(b)：已有終態的目前窗不進候選。新窗仍要建議。實作前排除測試為 it.fails。
 * 總召 12/9 07:14 裁示。
 */

type Step = {
  runCaseAdviceStep: (db: ControlApi["db"], opts: {
    model: { advise: () => Promise<unknown> }; pool: IntentChannelPool; now: () => number;
    log: { warn(): void; error(): void };
  }) => Promise<void>;
};

let app: ControlApi;
let calls = 0;

async function load(): Promise<Step> {
  const href = new URL("../src/case-advice.js", import.meta.url).href;
  return await import(href) as Step;
}

async function run(now: number): Promise<void> {
  const step = await load();
  await step.runCaseAdviceStep(app.db, {
    model: { advise: () => { calls += 1; return Promise.resolve(OK_OUTPUT); } },
    pool: new IntentChannelPool({ total: 8, chat: 2, analysis: 6 }),
    now: () => now,
    log: { warn() {}, error() {} },
  });
}

async function stamps(): Promise<Map<string, string>> {
  const rows = await app.db.query<{ case_id: string; attempted_at: string }>(
    "SELECT case_id, attempted_at FROM case_advice_attempts",
  );
  return new Map(rows.rows.map((row) => [row.case_id, String(row.attempted_at)]));
}

beforeAll(async () => {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(app.db);
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => { calls = 0; await resetAdviceRows(app); });

describe("已有終態不占上限", () => {
  it.fails("三十筆已建議的案件不改 attempted_at，新案件這一輪就處理", async () => {
    for (let n = 1; n <= 30; n += 1) await openFlow(app, adviceIp(n));
    await run(T0);
    await run(T0);
    const before = await stamps();
    const fresh = await openFlow(app, adviceIp(40));
    const seen = calls;
    await run(T0 + 1);
    const after = await stamps();
    let moved = 0;
    for (const [id, at] of before) if (after.get(id) !== at) moved += 1;
    expect(moved).toBe(0);
    expect(after.get(fresh)).toBe(String(T0 + 1));
    expect(calls - seen).toBe(1);
    const rows = await app.db.query<{ case_id: string }>("SELECT case_id FROM case_advice");
    expect(rows.rows.map((row) => row.case_id)).toContain(fresh);
  });
});

describe("新窗仍建議", () => {
  it("較高信心的下一窗會再寫一列", async () => {
    const ip = adviceIp(1);
    await openFlow(app, ip);
    await run(T0);
    const later = T0 + FLOW_WINDOW_MS;
    await app.db.tx((q) => upsertCaseHit(q, {
      src_ip: ip, sensor_id: "sensor-1", app_id: "app-1", window_start: later,
      confidence: 0.9, ontime_confidence: 0.9,
    }, T0));
    const flow: FlowMetadataEvent = {
      flow_id: randomUUID(), app_id: "app-1", ts: new Date(later).toISOString(), src_ip: ip, dst_ip: "10.0.0.1",
      src_port: 40000, dst_port: 443, protocol: "tcp", bytes_in: 1, bytes_out: 10, packets: 4, duration_ms: 1000,
    };
    expect(await insertFlowEvents(app.db, [{ sensorId: "sensor-1", receivedAt: T0, flow }])).toBe(1);
    await run(T0);
    const rows = await app.db.query("SELECT window_start FROM case_advice");
    expect(rows.rows).toHaveLength(2);
  });
});
