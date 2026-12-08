import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFlowTables } from "@semantic-defense/flow-store/testing";
import { IntentChannelPool } from "../src/intent/channels.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { adviceIp, OK_OUTPUT, openFlow, resetAdviceRows } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * M1：advise 忽略 signal 時，分析名額要留到它真正結束。
 * 結果仍在 4 秒回 timeout。實作後 it.fails 已改回 it()。
 */

type Log = { warn(obj: object, msg?: string): void; error(obj: object, msg?: string): void };
type Model = { advise: (summary: unknown, signal: AbortSignal) => Promise<unknown> };
type Step = {
  runCaseAdviceStep: (db: ControlApi["db"], opts: {
    model: Model; pool: IntentChannelPool; now: () => number; log: Log;
  }) => Promise<void>;
};

let app: ControlApi;
let live = 0;
let peak = 0;
const finish: Array<() => void> = [];

async function load(): Promise<Step> {
  const href = new URL("../src/case-advice.js", import.meta.url).href;
  return await import(href) as Step;
}

function slots(): IntentChannelPool {
  return new IntentChannelPool({ total: 2, chat: 1, analysis: 1 });
}

function model(): Model {
  return {
    advise: () => {
      live += 1;
      if (live > peak) peak = live;
      return new Promise((resolve) => {
        finish.push(() => { live -= 1; resolve(OK_OUTPUT); });
      });
    },
  };
}

async function run(pool: IntentChannelPool, hung: Model): Promise<void> {
  const step = await load();
  await step.runCaseAdviceStep(app.db, {
    model: hung, pool, now: () => T0, log: { warn() {}, error() {} },
  });
}

async function statuses(): Promise<string[]> {
  const rows = await app.db.query<{ status: string }>("SELECT status FROM case_advice");
  return rows.rows.map((row) => row.status);
}

beforeAll(async () => {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(app.db);
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => {
  live = 0;
  peak = 0;
  finish.splice(0, finish.length);
  await resetAdviceRows(app);
});

describe("忽略 signal 仍占名額", () => {
  it("多輪之後同時存活的分析工作不超過上限，滿載寫 unavailable，結束後額度恢復", async () => {
    const pool = slots();
    const hung = model();
    await openFlow(app, adviceIp(1));
    await openFlow(app, adviceIp(2));
    await run(pool, hung);
    expect(peak).toBeLessThanOrEqual(1);
    expect(finish).toHaveLength(1);
    expect(await statuses()).toEqual(expect.arrayContaining(["timeout", "unavailable"]));
    expect(pool.acquire("analysis").ok).toBe(false);
    await openFlow(app, adviceIp(3));
    await run(pool, hung);
    expect(finish).toHaveLength(1);
    expect((await statuses()).filter((status) => status === "unavailable")).toHaveLength(2);
    finish[0]!();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(pool.acquire("analysis").ok).toBe(true);
  }, 20_000);
});
