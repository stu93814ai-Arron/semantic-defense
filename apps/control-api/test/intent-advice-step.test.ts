/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀 channels 原始碼 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { CaseAdviceSchema } from "@semantic-defense/contracts";
import { createFlowTables } from "@semantic-defense/flow-store/testing";
import { IntentChannelPool } from "../src/intent/channels.js";
import { JUDGE_LOCK } from "../src/judge.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { adviceIp, OK_OUTPUT, openBare, openFlow, pinCaseId, resetAdviceRows } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * 建議步驟。實作後 it.fails 已改回 it()。
 * 模型在交易外。滿載只寫 unavailable，稽核 reason 固定 channel_busy，且只寫一筆。
 */

type Log = { warn(obj: object, msg?: string): void; error(obj: object, msg?: string): void };
type Model = { advise: (summary: unknown, signal: AbortSignal) => Promise<unknown>; identity?: { id: string; version: string; kind: "fake" } };
type Step = {
  ADVICE_PER_TICK: number;
  runCaseAdviceStep: (db: ControlApi["db"], opts: {
    model: Model; pool: IntentChannelPool; now: () => number; log: Log;
  }) => Promise<void>;
};

let app: ControlApi;
const calls = { n: 0 };
const LAST_CASE = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function lowCase(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

async function load(): Promise<Step> {
  const href = new URL("../src/case-advice.js", import.meta.url).href;
  return await import(href) as Step;
}

function pool(): IntentChannelPool {
  return new IntentChannelPool({ total: 8, chat: 2, analysis: 6 });
}

function modelOf(body: () => Promise<unknown>): Model {
  return {
    advise: () => {
      calls.n += 1;
      return body();
    },
  };
}

const okModel = () => modelOf(() => Promise.resolve(OK_OUTPUT));

const FAKE_STEP_MS = 200;

async function advanceFake(ms: number): Promise<void> {
  let left = ms;
  while (left > 0) {
    const step = Math.min(FAKE_STEP_MS, left);
    await vi.advanceTimersByTimeAsync(step);
    left -= step;
  }
}

/** 通道逾時是 setTimeout(4000)，latency 用 Date.now()。只在模型已進入後才推進，每步最多 200ms。 */
async function timeOutOnFakeClock(): Promise<{ settledAt3999: boolean; elapsed: number; row: Record<string, unknown> | undefined }> {
  let settled = false;
  let entered: () => void = () => {};
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const started = Date.now();
    const pending = run(modelOf(() => {
      entered();
      return new Promise(() => {});
    })).then(() => { settled = true; });
    await ready;
    await advanceFake(3_999);
    const settledAt3999 = settled;
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    return { settledAt3999, elapsed: Date.now() - started, row: (await adviceRows())[0] };
  } finally {
    vi.useRealTimers();
  }
}

async function run(model: Model, log?: Partial<Log>, slots: IntentChannelPool = pool()): Promise<void> {
  const step = await load();
  await step.runCaseAdviceStep(app.db, {
    model, pool: slots, now: () => T0,
    log: { warn() {}, error() {}, ...log },
  });
}

async function adviceRows(): Promise<Record<string, unknown>[]> {
  return (await app.db.query<Record<string, unknown>>(
    "SELECT status, error_code, model_id, model_score, intent_class, latency_ms, summary_sha256 FROM case_advice ORDER BY case_id",
  )).rows;
}

async function auditCount(): Promise<number> {
  const r = await app.db.query<{ n: string }>("SELECT count(*) AS n FROM audit_events WHERE action = 'intent.advice'");
  return Number(r.rows[0]?.n ?? 0);
}

beforeAll(async () => {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(app.db);
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => { calls.n = 0; await resetAdviceRows(app); });

describe("建議步驟", () => {
  it("通道原始碼不提 case_advice 或錯誤碼常數", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/intent/channels.ts", import.meta.url)), "utf8");
    expect(src.includes("case_advice")).toBe(false);
    expect(src.includes("CASE_ADVICE_ERROR_CODES")).toBe(false);
  });

  it("每輪最多 20 筆，第二輪才處理剩下的", async () => {
    const step = await load();
    expect(step.ADVICE_PER_TICK).toBe(20);
    for (let n = 1; n <= 30; n += 1) await openFlow(app, adviceIp(n));
    await run(okModel());
    expect(calls.n).toBe(20);
    expect(await adviceRows()).toHaveLength(20);
    await run(okModel());
    expect(calls.n).toBe(30);
    expect(await adviceRows()).toHaveLength(30);
  });

  it("摘要失敗不寫列、不呼叫模型，排最後的正常案件兩輪內會被處理", async () => {
    const warned: object[] = [];
    for (let n = 1; n <= 25; n += 1) await pinCaseId(app, await openBare(app, adviceIp(n)), lowCase(n));
    const good = await pinCaseId(app, await openFlow(app, adviceIp(40)), LAST_CASE);
    await run(okModel(), { warn: (obj) => { warned.push(obj); } });
    expect(warned.length + calls.n).toBeLessThanOrEqual(20);
    expect(calls.n).toBe(0);
    expect(await adviceRows()).toHaveLength(0);
    const mark = warned.length;
    const seen = calls.n;
    expect(warned.every((obj) => Object.keys(obj).sort().join() === "case_id,reason")).toBe(true);
    expect(JSON.stringify(warned).includes("64.0.113")).toBe(false);
    await run(okModel(), { warn: (obj) => { warned.push(obj); } });
    expect(warned.length - mark + calls.n - seen).toBeLessThanOrEqual(20);
    expect(calls.n).toBe(1);
    const rows = await app.db.query<{ case_id: string }>("SELECT case_id FROM case_advice");
    expect(rows.rows.map((row) => row.case_id)).toEqual([good]);
    const attempts = await app.db.query<{ n: string }>("SELECT count(*) AS n FROM case_advice_attempts");
    expect(Number(attempts.rows[0]?.n)).toBe(26);
  });

  it("沒有流量表時記 schema_mismatch，查詢不丟例外", async () => {
    const warned: { reason?: string }[] = [];
    await openFlow(app, adviceIp(1));
    await app.db.exec("DROP TABLE flow_events");
    try {
      await run(okModel(), { warn: (obj) => { warned.push(obj as { reason?: string }); } });
      expect(calls.n).toBe(0);
      expect(warned.map((item) => item.reason)).toEqual(["schema_mismatch"]);
      expect(await adviceRows()).toHaveLength(0);
    } finally {
      await createFlowTables(app.db);
    }
  });
});

describe("滿載與失敗", () => {
  it("滿載時案件與封鎖名單不變，20 列都不可用且每案稽核只寫一筆", async () => {
    const slots = pool();
    for (let n = 0; n < 6; n += 1) expect(slots.acquire("analysis").ok).toBe(true);
    for (let n = 1; n <= 20; n += 1) await openFlow(app, adviceIp(n));
    const before = await app.db.query("SELECT case_id, state, max_confidence FROM blacklist_cases ORDER BY case_id");
    const blocks = await app.db.query("SELECT * FROM blocklist_entries");
    await run(okModel(), undefined, slots);
    expect(calls.n).toBe(0);
    const rows = await adviceRows();
    expect(rows).toHaveLength(20);
    for (const row of rows) {
      expect(CaseAdviceSchema.parse({
        status: row.status, error_code: row.error_code, model: null,
        summary_sha256: row.summary_sha256, latency_ms: Number(row.latency_ms),
        created_at: new Date(T0).toISOString(), model_score: null, intent_class: null,
        recommend_list: null, suggested_ttl_hours: null, explanation: null,
      }).status).toBe("unavailable");
    }
    expect(await auditCount()).toBe(20);
    const reasons = await app.db.query<{ detail: { reason?: string } }>(
      "SELECT detail FROM audit_events WHERE action = 'intent.advice'",
    );
    expect(reasons.rows.every((row) => row.detail.reason === "channel_busy")).toBe(true);
    await run(okModel(), undefined, slots);
    expect(await auditCount()).toBe(20);
    const after = await app.db.query("SELECT case_id, state, max_confidence FROM blacklist_cases ORDER BY case_id");
    expect(after.rows).toEqual(before.rows);
    expect((await app.db.query("SELECT * FROM blocklist_entries")).rows).toEqual(blocks.rows);
  });
});

describe("失敗、逾時與回滾", () => {
  it("模型拒絕、回傳不合法、步驟例外都不改案件", async () => {
    await openFlow(app, adviceIp(1));
    const before = (await app.db.query("SELECT state, max_confidence FROM blacklist_cases")).rows;
    await run(modelOf(() => Promise.reject(new Error("boom"))));
    expect((await adviceRows())[0]?.status).toBe("unavailable");
    await resetAdviceRows(app);
    await openFlow(app, adviceIp(1));
    await run(modelOf(() => Promise.resolve({ model_score: "RAW" })));
    expect((await adviceRows())[0]?.status).toBe("invalid");
    const logs: { keys: string; msg: string }[] = [];
    await resetAdviceRows(app);
    await openFlow(app, adviceIp(1));
    await run({
      identity: { id: "bad id", version: "1", kind: "fake" },
      advise: () => Promise.resolve(OK_OUTPUT),
    }, { error: (obj, msg) => { logs.push({ keys: Object.keys(obj).sort().join(), msg: msg ?? "" }); } });
    expect(logs).toEqual([{ keys: "case_id", msg: "意圖建議案件失敗" }]);
    expect(JSON.stringify(logs).includes("bad")).toBe(false);
    expect(await adviceRows()).toHaveLength(0);
    expect((await app.db.query("SELECT state, max_confidence FROM blacklist_cases")).rows).toEqual(before);
  });

  it("通道逾時寫成 timeout，模型呼叫當下判定鎖仍可取得", async () => {
    await load();
    await openFlow(app, adviceIp(1));
    let release: (value: unknown) => void = () => {};
    const hung = new Promise((resolve) => { release = resolve; });
    let entered: () => void = () => {};
    const ready = new Promise<void>((resolve) => { entered = resolve; });
    const step = run(modelOf(() => { entered(); return hung; }));
    await ready;
    const client = new pg.Client({ connectionString: requireDatabaseUrl() });
    await client.connect();
    try {
      await client.query("BEGIN");
      const got = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_xact_lock($1) AS ok", [JUDGE_LOCK]);
      expect(got.rows[0]?.ok).toBe(true);
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
    release(OK_OUTPUT);
    await step;
    expect((await adviceRows())[0]?.status).toBe("ok");
    await resetAdviceRows(app);
    await openFlow(app, adviceIp(2));
    const timed = await timeOutOnFakeClock();
    expect(timed.settledAt3999).toBe(false);
    expect(timed.elapsed).toBeGreaterThanOrEqual(4000);
    expect(timed.elapsed).toBe(4000);
    const row = timed.row;
    expect(row?.status).toBe("timeout");
    expect(row?.model_id).toBeNull();
    expect(Number(row?.latency_ms)).toBeGreaterThanOrEqual(4000);
    expect(Number(row?.latency_ms)).toBe(4000);
  });

  it("稽核失敗會把建議列一起回滾", async () => {
    await openFlow(app, adviceIp(1));
    await app.db.exec(`CREATE OR REPLACE FUNCTION sd_test_block_advice() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.action = 'intent.advice' THEN RAISE EXCEPTION 'blocked'; END IF;
  RETURN NEW;
END $fn$`);
    await app.db.exec("CREATE TRIGGER sd_test_block_advice BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION sd_test_block_advice()");
    try {
      await run(okModel());
      expect(await adviceRows()).toHaveLength(0);
      expect(await auditCount()).toBe(0);
    } finally {
      await app.db.exec("DROP TRIGGER IF EXISTS sd_test_block_advice ON audit_events");
      await app.db.exec("DROP FUNCTION IF EXISTS sd_test_block_advice()");
    }
  });
});

const STEP_FAIL = "意圖建議步驟失敗";

async function installXactProbe(): Promise<void> {
  await dropXactProbe();
  await app.db.exec(
    "CREATE TABLE sd_test_s13_xact (kind TEXT NOT NULL, xact_id TEXT NOT NULL, backend_pid INTEGER NOT NULL)",
  );
  await app.db.exec(`CREATE OR REPLACE FUNCTION sd_test_s13_advice() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO sd_test_s13_xact (kind, xact_id, backend_pid)
  VALUES ('case_advice', pg_current_xact_id()::text, pg_backend_pid());
  RETURN NEW;
END $fn$`);
  await app.db.exec(`CREATE OR REPLACE FUNCTION sd_test_s13_audit() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.action = 'intent.advice' THEN
    INSERT INTO sd_test_s13_xact (kind, xact_id, backend_pid)
    VALUES ('audit_events', pg_current_xact_id()::text, pg_backend_pid());
  END IF;
  RETURN NEW;
END $fn$`);
  await app.db.exec(
    "CREATE TRIGGER sd_test_s13_advice AFTER INSERT ON case_advice FOR EACH ROW EXECUTE FUNCTION sd_test_s13_advice()",
  );
  await app.db.exec(
    "CREATE TRIGGER sd_test_s13_audit AFTER INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION sd_test_s13_audit()",
  );
}

async function dropXactProbe(): Promise<void> {
  await app.db.exec("DROP TRIGGER IF EXISTS sd_test_s13_advice ON case_advice");
  await app.db.exec("DROP TRIGGER IF EXISTS sd_test_s13_audit ON audit_events");
  await app.db.exec("DROP FUNCTION IF EXISTS sd_test_s13_advice()");
  await app.db.exec("DROP FUNCTION IF EXISTS sd_test_s13_audit()");
  await app.db.exec("DROP TABLE IF EXISTS sd_test_s13_xact");
}

async function restoreAttemptsTable(): Promise<void> {
  await app.db.exec(`CREATE TABLE IF NOT EXISTS case_advice_attempts (
  case_id UUID PRIMARY KEY REFERENCES blacklist_cases(case_id) ON DELETE CASCADE,
  attempted_at BIGINT NOT NULL
)`);
}

describe("建議與稽核同一交易", () => {
  it("建議列與 intent.advice 稽核在同一交易與同一後端", async () => {
    await openFlow(app, adviceIp(3));
    await installXactProbe();
    try {
      await run(okModel());
      const found = await app.db.query<{ kind: string; xact_id: string; backend_pid: string | number }>(
        "SELECT kind, xact_id, backend_pid FROM sd_test_s13_xact ORDER BY kind",
      );
      const advice = found.rows.find((row) => row.kind === "case_advice");
      const audit = found.rows.find((row) => row.kind === "audit_events");
      expect(found.rows.map((row) => row.kind).sort()).toEqual(["audit_events", "case_advice"]);
      expect(advice?.xact_id).toBe(audit?.xact_id);
      expect(String(advice?.backend_pid)).toBe(String(audit?.backend_pid));
      expect(typeof advice?.xact_id).toBe("string");
      expect(advice?.xact_id).not.toBe("");
    } finally {
      await dropXactProbe();
    }
  });
});

describe("步驟外層失敗", () => {
  it("候選查詢失敗時步驟仍 resolve，且只記一筆空物件的失敗日誌", async () => {
    const errors: { keys: string; msg: string }[] = [];
    await app.db.exec("DROP TABLE case_advice_attempts");
    try {
      let rejected = false;
      const step = await load();
      await step.runCaseAdviceStep(app.db, {
        model: okModel(), pool: pool(), now: () => T0,
        log: {
          warn() {},
          error(obj, msg) {
            errors.push({ keys: Object.keys(obj).sort().join(), msg: msg ?? "" });
          },
        },
      }).then(() => undefined, () => { rejected = true; });
      expect(rejected).toBe(false);
      expect(errors).toEqual([{ keys: "", msg: STEP_FAIL }]);
    } finally {
      await restoreAttemptsTable();
    }
  });
});
