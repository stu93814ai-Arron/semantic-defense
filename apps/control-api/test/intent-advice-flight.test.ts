import { expect, it } from "vitest";
import { insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { OK_OUTPUT } from "./helpers/advice-seed.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { restoreClock, useIntervalClock, waitFor } from "./helpers/fake-interval.js";
import { DAY, MIN, T0, bootJudgeApp, flowEvent } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * M4(a)：建議步驟獨立單飛。實作後 it.fails 已改回 it()。總召 12/9 07:14 裁示。
 * 判定 timer 只假造 setInterval，每次推進 200ms。
 */

const SKIP_LOG = "意圖建議步驟仍在進行";

function skips(app: ControlApi): number {
  return (app as ControlApi & { adviceSkipped?: number }).adviceSkipped ?? 0;
}

async function flows(app: ControlApi, ip: string, receivedAt: number): Promise<void> {
  const rows = Array.from({ length: 30 }, (_v, i) => ({
    flow: flowEvent(ip, T0 - 5 * MIN, 1000 + i, true), sensorId: "s-1", receivedAt,
  }));
  expect(await insertFlowEvents(app.db, rows)).toBe(30);
}

async function cases(app: ControlApi): Promise<number> {
  const r = await app.db.query<{ n: string }>("SELECT count(*) AS n FROM blacklist_cases");
  return Number(r.rows[0]?.n ?? 0);
}

it("判定 tick 不等建議步驟，兩次步驟不重疊，跳過時計數和日誌都增加", async (ctx) => {
  const seeder = await bootJudgeApp({ judgeIntervalMs: 0 });
  try {
    await seeder.db.query(
      `INSERT INTO sensor_tokens (sensor_id, token_hash, created_by, created_at, revoked_at, allowed_cidrs, allowed_app_ids)
       VALUES ('s-1', 'fake-hash-not-a-token', (SELECT min(id) FROM users), $1, NULL, '{0.0.0.0/0}', '{app-1}')`,
      [T0 - DAY],
    );
    await flows(seeder, "64.0.113.20", T0 - 5 * MIN + 10_000);
  } finally { await seeder.close(); }
  const lines: string[] = [];
  let calls = 0;
  const gate: { open: (value: unknown) => void } = { open: () => {} };
  useIntervalClock();
  try {
    const app = await buildApp({
      idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0, judgeIntervalMs: 200,
      intentModel: { advise: () => { calls += 1; return new Promise((resolve) => { gate.open = resolve; }); } },
      logger: { level: "info", stream: { write: (line: string) => { lines.push(line); } } },
    });
    try {
      expect(await waitFor(async () => {
        return { ok: calls >= 1, state: `calls=${calls}` };
      }, ctx.signal)).toBe(true);
      await flows(app, "64.0.113.21", T0 - 1_000);
      // 第二個案件提交後，beginAdvice 才在同一個 tick 的 .then 裡跳過。等跳過發生，避免讀到 0。
      expect(await waitFor(async () => {
        const opened = await cases(app);
        const skipped = skips(app);
        const skipLogs = lines.filter((line) => line.includes(SKIP_LOG)).length;
        return {
          ok: opened >= 2 && skipped > 0,
          state: `cases=${opened} skips=${skipped} calls=${calls} skipLogs=${skipLogs}`,
        };
      }, ctx.signal)).toBe(true);
      expect(calls).toBe(1);
      expect(skips(app)).toBeGreaterThan(0);
      const notes = lines.filter((line) => line.includes(SKIP_LOG));
      expect(notes.length).toBeGreaterThan(0);
      expect(notes.join("").includes("64.0.113")).toBe(false);
    } finally {
      gate.open(OK_OUTPUT);
      await app.close();
    }
  } finally {
    restoreClock();
  }
}, 20_000);
