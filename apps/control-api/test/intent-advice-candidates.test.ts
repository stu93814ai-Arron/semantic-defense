import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FLOW_WINDOW_MS, type FlowMetadataEvent } from "@semantic-defense/contracts";
import { createFlowTables, insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { upsertCaseHit } from "../src/cases.js";
import { buildMonitorCaseSummary } from "../src/intent/summary.js";
import { IntentChannelPool } from "../src/intent/channels.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { adviceIp, OK_OUTPUT, openBare, openFlow, resetAdviceRows } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * 候選 SQL 的選窗與摘要 pickWindow 一致。已結案案件不進候選。
 * 先寫入某一窗的 case_advice：SQL 只在選中該窗時不寫 attempt。
 */

const SENSOR = "sensor-1";
const APP = "app-1";
const SHA = "a".repeat(64);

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

async function run(): Promise<void> {
  const step = await load();
  await step.runCaseAdviceStep(app.db, {
    model: { advise: () => { calls += 1; return Promise.resolve(OK_OUTPUT); } },
    pool: new IntentChannelPool({ total: 8, chat: 2, analysis: 6 }),
    now: () => T0,
    log: { warn() {}, error() {} },
  });
}

async function summaryChoice(caseId: string): Promise<number | "no_window"> {
  const built = await buildMonitorCaseSummary(app.db, caseId);
  if (!built.ok) {
    expect(built.reason).toBe("no_window");
    return "no_window";
  }
  return Date.parse(built.summary.window_start);
}

async function caseClock(caseId: string): Promise<{ created: number; expires: number }> {
  const found = await app.db.query<{ created_at: string; expires_at: string }>(
    "SELECT created_at, expires_at FROM blacklist_cases WHERE case_id = $1",
    [caseId],
  );
  const row = found.rows[0];
  if (!row) throw new Error("missing case");
  return { created: Number(row.created_at), expires: Number(row.expires_at) };
}

async function addHit(ip: string, windowStart: number, confidence: number, seenAt: number): Promise<void> {
  await app.db.tx((q) => upsertCaseHit(q, {
    src_ip: ip, sensor_id: SENSOR, app_id: APP, window_start: windowStart,
    confidence, ontime_confidence: confidence,
  }, seenAt));
  const flow: FlowMetadataEvent = {
    flow_id: randomUUID(), app_id: APP, ts: new Date(windowStart).toISOString(), src_ip: ip, dst_ip: "10.0.0.1",
    src_port: 40000, dst_port: 443, protocol: "tcp", bytes_in: 1, bytes_out: 10, packets: 4, duration_ms: 1000,
  };
  expect(await insertFlowEvents(app.db, [{ sensorId: SENSOR, receivedAt: T0, flow }])).toBe(1);
}

async function wipeCaseAdvice(caseId: string): Promise<void> {
  await app.db.query("DELETE FROM case_advice_attempts WHERE case_id = $1", [caseId]);
  await app.db.query("DELETE FROM case_advice WHERE case_id = $1", [caseId]);
}

async function plantAdvice(caseId: string, windowStart: number): Promise<void> {
  await app.db.query(
    `INSERT INTO case_advice (case_id, window_start, status, error_code, summary_sha256, latency_ms, created_at)
     VALUES ($1, $2, 'unavailable', 'unavailable', $3, 0, $4)`,
    [caseId, windowStart, SHA, T0],
  );
}

async function attempted(caseId: string): Promise<boolean> {
  const found = await app.db.query<{ n: string }>(
    "SELECT count(*) AS n FROM case_advice_attempts WHERE case_id = $1",
    [caseId],
  );
  return Number(found.rows[0]?.n ?? 0) > 0;
}

async function probe(caseId: string, windowStart: number): Promise<"excluded" | "handled"> {
  await wipeCaseAdvice(caseId);
  const seen = calls;
  await plantAdvice(caseId, windowStart);
  await run();
  if (!(await attempted(caseId))) {
    expect(calls).toBe(seen);
    return "excluded";
  }
  expect(calls).toBe(seen + 1);
  return "handled";
}

async function adviceFor(caseId: string): Promise<number> {
  const found = await app.db.query<{ n: string }>(
    "SELECT count(*) AS n FROM case_advice WHERE case_id = $1",
    [caseId],
  );
  return Number(found.rows[0]?.n ?? 0);
}

beforeAll(async () => {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(app.db);
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => { calls = 0; await resetAdviceRows(app); });

describe("候選窗與摘要一致", () => {
  it("同分取較晚的窗", async () => {
    const ip = adviceIp(1);
    const id = await openFlow(app, ip);
    const later = T0 + FLOW_WINDOW_MS;
    await addHit(ip, later, 0.6, T0);
    expect(await summaryChoice(id)).toBe(later);
    expect(await probe(id, T0)).toBe("handled");
    expect(await probe(id, later)).toBe("excluded");
  });

  it("較晚窗信心較低時取較早較高的窗", async () => {
    const ip = adviceIp(2);
    const id = await openFlow(app, ip);
    const later = T0 + FLOW_WINDOW_MS;
    await addHit(ip, later, 0.4, T0);
    expect(await summaryChoice(id)).toBe(T0);
    expect(await probe(id, later)).toBe("handled");
    expect(await probe(id, T0)).toBe("excluded");
  });

  it("有效期邊界上的命中不進選窗", async () => {
    const ip = adviceIp(3);
    const id = await openFlow(app, ip);
    const later = T0 + FLOW_WINDOW_MS;
    const clock = await caseClock(id);
    await addHit(ip, later, 0.99, clock.expires);
    expect(await summaryChoice(id)).toBe(T0);
    expect(await probe(id, later)).toBe("handled");
    expect(await probe(id, T0)).toBe("excluded");
  });

  it("沒有命中窗時摘要是 no_window，案件仍進候選且不呼叫模型", async () => {
    const id = await openBare(app, adviceIp(4));
    expect(await summaryChoice(id)).toBe("no_window");
    const seen = calls;
    await run();
    expect(calls).toBe(seen);
    expect(await attempted(id)).toBe(true);
    expect(await adviceFor(id)).toBe(0);
  });
});

describe("已結案不進候選", () => {
  it("已結案但仍有窗內命中與流量的案件不呼叫模型、不寫建議、不寫 attempt", async () => {
    const id = await openFlow(app, adviceIp(5));
    const clock = await caseClock(id);
    await app.db.query(
      "UPDATE blacklist_cases SET state = 'rejected', resolved_at = $2, resolved_by = 'operator' WHERE case_id = $1",
      [id, clock.created + 1],
    );
    expect(await summaryChoice(id)).toBe(T0);
    const seen = calls;
    await run();
    expect(calls).toBe(seen);
    expect(await attempted(id)).toBe(false);
    expect(await adviceFor(id)).toBe(0);
  });
});
