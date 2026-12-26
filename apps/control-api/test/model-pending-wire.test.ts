import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { OK_OUTPUT } from "./helpers/advice-seed.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { advanceInterval, restoreClock, useIntervalClock, waitFor } from "./helpers/fake-interval.js";
import { DAY, MIN, T0, bootJudgeApp } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * S6 接在建議步驟之後的同一條單飛鏈。實作後 it.fails 已改回 it()。
 * 沒有模型或計時器關閉時不跑 S6。規則 1.0 的既有判定測試不在評估帶內。
 */

const IP = "64.0.113.80";
let app: ControlApi | undefined;

async function seedBand(target: ControlApi, ip = IP): Promise<void> {
  await target.db.query(
    `INSERT INTO sensor_tokens (sensor_id, token_hash, created_by, created_at, revoked_at, allowed_cidrs, allowed_app_ids)
     VALUES ('s-1', 'fake-hash-not-a-token', (SELECT min(id) FROM users), $1, NULL, '{0.0.0.0/0}', '{app-1}')
     ON CONFLICT (sensor_id) DO NOTHING`,
    [T0 - DAY],
  );
  const rows = Array.from({ length: 20 }, (_v, i) => ({
    sensorId: "s-1", receivedAt: T0 - 5 * MIN + 10_000,
    flow: {
      flow_id: randomUUID(), app_id: "app-1", ts: new Date(T0 - 5 * MIN).toISOString(), src_ip: ip,
      dst_ip: "10.0.0.1", src_port: 40000, dst_port: 20 + i, protocol: "tcp" as const,
      bytes_in: 1, bytes_out: 10, packets: 4, duration_ms: 1000,
    },
  }));
  expect(await insertFlowEvents(target.db, rows)).toBe(20);
}

async function casesOf(target: ControlApi): Promise<number> {
  return Number((await target.db.query<{ n: string }>("SELECT count(*) AS n FROM blacklist_cases")).rows[0]?.n ?? 0);
}

async function evalsOf(target: ControlApi): Promise<number> {
  return Number((await target.db.query<{ n: string }>(
    "SELECT count(*) AS n FROM audit_events WHERE action = 'intent.model_eval'",
  )).rows[0]?.n ?? 0);
}

afterEach(async () => {
  try { if (app) await app.close(); } finally { app = undefined; restoreClock(); }
});

describe("S6 接在建議步驟之後", () => {
  it("沒有模型時中帶分數不開案，也不寫模型評估", async () => {
    const seeder = await bootJudgeApp({ judgeIntervalMs: 0 });
    try { await seedBand(seeder); } finally { await seeder.close(); }
    useIntervalClock();
    app = await buildApp({
      idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0, judgeIntervalMs: 200,
    });
    await advanceInterval(600);
    expect(await casesOf(app)).toBe(0);
    expect(await evalsOf(app)).toBe(0);
  });

  it("計時器關閉時即使有模型也不跑 S6", async () => {
    app = await bootJudgeApp({
      judgeIntervalMs: 0, intentModel: { advise: () => Promise.resolve(OK_OUTPUT) },
    });
    await seedBand(app);
    expect(await casesOf(app)).toBe(0);
    expect(await evalsOf(app)).toBe(0);
  });

  it("有模型時同一條鏈在建議之後開出待審，且不寫入黑名單", async (ctx) => {
    const seeder = await bootJudgeApp({ judgeIntervalMs: 0 });
    try { await seedBand(seeder); } finally { await seeder.close(); }
    useIntervalClock();
    app = await buildApp({
      idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0, judgeIntervalMs: 200,
      intentModel: { advise: () => Promise.resolve(OK_OUTPUT) },
    });
    expect(await waitFor(async () => {
      const opened = await casesOf(app!);
      const evals = await evalsOf(app!);
      return { ok: opened >= 1 && evals >= 1, state: `cases=${opened} evals=${evals}` };
    }, ctx.signal)).toBe(true);
    const row = (await app.db.query<{ state: string; max_confidence: number }>(
      "SELECT state, max_confidence FROM blacklist_cases",
    )).rows[0];
    expect(row?.state).toBe("open");
    expect(row?.max_confidence).toBe(0.383333333);
    expect(Number((await app.db.query<{ n: string }>("SELECT count(*) AS n FROM blocklist_entries")).rows[0]?.n)).toBe(0);
    expect(Number((await app.db.query<{ n: string }>(
      "SELECT count(*) AS n FROM audit_events WHERE action = 'blacklist.model_open'",
    )).rows[0]?.n)).toBe(1);
  });
});
