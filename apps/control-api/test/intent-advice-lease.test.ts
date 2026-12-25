import { describe, expect, it } from "vitest";
import { IntentChannelPool } from "../src/intent/channels.js";
import { type ControlApi } from "./helpers/app.js";
import { runAdviceStep, useAdviceApp } from "./helpers/advice-app.js";
import { adviceIp, OK_OUTPUT, openFlow } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";

/**
 * M1：advise 忽略 signal 時，分析名額要留到它真正結束。
 * 結果仍在 4 秒回 timeout。實作後 it.fails 已改回 it()。
 */

type Model = { advise: (summary: unknown, signal: AbortSignal) => Promise<unknown> };

let live = 0;
let peak = 0;
const finish: Array<() => void> = [];
const app: ControlApi = useAdviceApp({
  onBeforeEach: () => {
    live = 0;
    peak = 0;
    finish.splice(0, finish.length);
  },
});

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
  await runAdviceStep(app, { model: hung, pool, now: () => T0 });
}

async function statuses(): Promise<string[]> {
  const rows = await app.db.query<{ status: string }>("SELECT status FROM case_advice");
  return rows.rows.map((row) => row.status);
}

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
