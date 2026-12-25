import { afterAll, beforeAll, beforeEach } from "vitest";
import { createFlowTables } from "@semantic-defense/flow-store/testing";
import { IntentChannelPool } from "../../src/intent/channels.js";
import { buildApp, type ControlApi } from "./app.js";
import { OK_OUTPUT, resetAdviceRows } from "./advice-seed.js";
import { T0 } from "./judge.js";
import { requireDatabaseUrl } from "./pg.js";

type AdviceLog = { warn(...args: unknown[]): void; error(...args: unknown[]): void };
type AdviceModel = { advise: (...args: unknown[]) => Promise<unknown> };

export type AdviceStepModule = {
  runCaseAdviceStep: (db: ControlApi["db"], opts: {
    model: AdviceModel; pool: IntentChannelPool; now: () => number; log: AdviceLog;
  }) => Promise<void>;
};

export async function loadAdviceStep<T = AdviceStepModule>(): Promise<T> {
  const href = new URL("../../src/case-advice.js", import.meta.url).href;
  return await import(href) as T;
}

export async function countAdviceFor(app: ControlApi, caseId: string): Promise<number> {
  const found = await app.db.query<{ n: string }>(
    "SELECT count(*) AS n FROM case_advice WHERE case_id = $1",
    [caseId],
  );
  return Number(found.rows[0]?.n ?? 0);
}

export async function runAdviceStep(app: ControlApi, opts: {
  model?: object;
  pool?: IntentChannelPool;
  now?: () => number;
  log?: AdviceLog;
  onAdvise?: () => void;
} = {}): Promise<void> {
  const step = await loadAdviceStep();
  const model = (opts.model ?? {
    advise: () => {
      opts.onAdvise?.();
      return Promise.resolve(OK_OUTPUT);
    },
  }) as AdviceModel;
  await step.runCaseAdviceStep(app.db, {
    model,
    pool: opts.pool ?? new IntentChannelPool({ total: 8, chat: 2, analysis: 6 }),
    now: opts.now ?? (() => T0),
    log: opts.log ?? { warn() {}, error() {} },
  });
}

/**
 * 建議／摘要測試共用 app：beforeAll 建庫與 flow 表、afterAll 關閉、beforeEach 重置。
 * 回傳 Proxy，讓既有測試繼續用 `app.db`（含 expect 列）。
 */
export function useAdviceApp(opts: {
  now?: () => number;
  reset?: (app: ControlApi) => Promise<void>;
  onBeforeEach?: () => void;
} = {}): ControlApi {
  let current: ControlApi | undefined;
  const need = (): ControlApi => {
    if (!current) throw new Error("advice 測試 app 尚未啟動");
    return current;
  };
  beforeAll(async () => {
    current = await buildApp({
      idleTimeoutMs: 60_000,
      databaseUrl: requireDatabaseUrl(),
      now: opts.now ?? (() => T0),
    });
    await createFlowTables(current.db);
  });
  afterAll(async () => { if (current) await current.close(); });
  beforeEach(async () => {
    opts.onBeforeEach?.();
    await (opts.reset ?? resetAdviceRows)(need());
  });
  return new Proxy({} as ControlApi, {
    get(_target, prop) {
      const app = need();
      const value = Reflect.get(app, prop, app);
      return typeof value === "function" ? value.bind(app) : value;
    },
  });
}
