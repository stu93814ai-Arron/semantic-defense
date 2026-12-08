import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFlowTables } from "@semantic-defense/flow-store/testing";
import { IntentChannelPool } from "../src/intent/channels.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { adviceIp, OK_OUTPUT, openFlow, pinCaseId, resetAdviceRows } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * M2：一個案件寫入失敗不得中斷本輪，下輪也不先重打它。實作後 it.fails 已改回 it()。
 */

const FAIL = "00000000-0000-4000-8000-000000000001";

type Log = { warn(obj: object, msg?: string): void; error(obj: object, msg?: string): void };
type Step = {
  runCaseAdviceStep: (db: ControlApi["db"], opts: {
    model: { advise: () => Promise<unknown> };
    pool: IntentChannelPool; now: () => number; log: Log;
  }) => Promise<void>;
};

let app: ControlApi;

function cid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

async function load(): Promise<Step> {
  const href = new URL("../src/case-advice.js", import.meta.url).href;
  return await import(href) as Step;
}

async function run(): Promise<void> {
  const step = await load();
  await step.runCaseAdviceStep(app.db, {
    model: { advise: () => Promise.resolve(OK_OUTPUT) },
    pool: new IntentChannelPool({ total: 8, chat: 2, analysis: 6 }),
    now: () => T0,
    log: { warn() {}, error() {} },
  });
}

async function advised(): Promise<string[]> {
  const rows = await app.db.query<{ case_id: string }>("SELECT case_id FROM case_advice ORDER BY case_id");
  return rows.rows.map((row) => row.case_id);
}

async function firstCandidate(): Promise<string> {
  const rows = await app.db.query<{ case_id: string }>(
    `SELECT c.case_id FROM blacklist_cases c
     LEFT JOIN case_advice_attempts a ON a.case_id = c.case_id
     WHERE c.state = 'open'
     ORDER BY a.attempted_at ASC NULLS FIRST, c.case_id
     LIMIT 1`,
  );
  return rows.rows[0]!.case_id;
}

beforeAll(async () => {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(app.db);
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => { await resetAdviceRows(app); });

describe("單一案件失敗", () => {
  it("後面的案件同一輪仍會寫入，下一輪不會先重打失敗的那筆", async () => {
    for (let n = 1; n <= 21; n += 1) await pinCaseId(app, await openFlow(app, adviceIp(n)), cid(n));
    await app.db.exec(`CREATE OR REPLACE FUNCTION sd_test_block_one() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.action = 'intent.advice' AND NEW.detail->>'case_id' = '${FAIL}' THEN
    RAISE EXCEPTION 'blocked';
  END IF;
  RETURN NEW;
END $fn$`);
    await app.db.exec(
      "CREATE TRIGGER sd_test_block_one BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION sd_test_block_one()",
    );
    try {
      await run();
      const ids = await advised();
      expect(ids).toHaveLength(19);
      expect(ids).not.toContain(FAIL);
      expect(ids).not.toContain(cid(21));
      expect(await firstCandidate()).toBe(cid(21));
      await run();
      expect(await advised()).toContain(cid(21));
      expect(await advised()).not.toContain(FAIL);
    } finally {
      await app.db.exec("DROP TRIGGER IF EXISTS sd_test_block_one ON audit_events");
      await app.db.exec("DROP FUNCTION IF EXISTS sd_test_block_one()");
    }
  });
});
