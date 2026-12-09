import { afterEach, describe, expect, it } from "vitest";
import { insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { OK_OUTPUT } from "./helpers/advice-seed.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { advanceInterval, restoreClock, useIntervalClock, waitFor, type WaitSample } from "./helpers/fake-interval.js";
import { DAY, MIN, T0, bootJudgeApp, flowEvent } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * 計時器接線。模型省略時行為與以前相同。有模型時，tick 結束才跑建議，且不與 tick 重疊。
 * 實作後 it.fails 已改回 it()。判定 timer 只假造 setInterval，每次推進 200ms。
 */

const IP = "64.0.113.20";
let app: ControlApi | undefined;

async function waitUntil(check: () => Promise<WaitSample>, signal: AbortSignal): Promise<void> {
  await waitFor(check, signal);
}

async function seed(): Promise<void> {
  const seeder = await bootJudgeApp({ judgeIntervalMs: 0 });
  try {
    await seeder.db.query(
      `INSERT INTO sensor_tokens (sensor_id, token_hash, created_by, created_at, revoked_at, allowed_cidrs, allowed_app_ids)
       VALUES ('s-1', 'fake-hash-not-a-token', (SELECT min(id) FROM users), $1, NULL, '{0.0.0.0/0}', '{app-1}')`,
      [T0 - DAY],
    );
    const rows = Array.from({ length: 30 }, (_v, i) => ({
      flow: flowEvent(IP, T0 - 5 * MIN, 1000 + i, true), sensorId: "s-1", receivedAt: T0 - 5 * MIN + 10_000,
    }));
    expect(await insertFlowEvents(seeder.db, rows)).toBe(30);
  } finally {
    await seeder.close();
  }
}

async function cases(): Promise<number> {
  const r = await app!.db.query<{ n: string }>("SELECT count(*) AS n FROM blacklist_cases");
  return Number(r.rows[0]?.n ?? 0);
}

async function advice(): Promise<number> {
  const r = await app!.db.query<{ n: string }>("SELECT count(*) AS n FROM case_advice");
  return Number(r.rows[0]?.n ?? 0);
}

afterEach(async () => {
  try {
    if (app) await app.close();
  } finally {
    app = undefined;
    restoreClock();
  }
});

describe("建議步驟接在判定之後", () => {
  it("沒有模型時 tick 仍會開案，而且不寫建議", async (ctx) => {
    await seed();
    useIntervalClock();
    app = await buildApp({
      idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0, judgeIntervalMs: 200,
    });
    await waitUntil(async () => {
      const opened = await cases();
      return { ok: opened >= 1, state: `cases=${opened}` };
    }, ctx.signal);
    await advanceInterval(500);
    expect(await cases()).toBeGreaterThanOrEqual(1);
    expect(await advice()).toBe(0);
  });

  it("有模型時同一條不重疊的鏈會寫出一筆建議", async (ctx) => {
    await seed();
    useIntervalClock();
    app = await buildApp({
      idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0, judgeIntervalMs: 200,
      intentModel: { advise: () => Promise.resolve(OK_OUTPUT) },
    });
    await waitUntil(async () => {
      const advised = await advice();
      const opened = await cases();
      return { ok: advised >= 1, state: `advice=${advised} cases=${opened}` };
    }, ctx.signal);
    expect(await advice()).toBe(1);
    expect(await cases()).toBe(1);
  });
});
