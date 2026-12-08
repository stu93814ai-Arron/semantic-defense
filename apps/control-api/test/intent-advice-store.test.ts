import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CASE_ADVICE_ERROR_CODES, CaseAdviceSchema, type MonitorCaseSummary } from "@semantic-defense/contracts";
import { createFlowTables } from "@semantic-defense/flow-store/testing";
import { FakeIntentModel } from "../src/intent/fake.js";
import type { IntentRunResult } from "../src/intent/execute.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { OK_OUTPUT, openBare, resetAdviceRows } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * 建議列與稽核。實作前為 it.fails；實作後改回 it。
 * channel_busy 不進契約錯誤碼。身分由控制面填，不採用模型自報。
 */

const SHA = "ab".repeat(32);

type Store = {
  adviceIdentity: (model: {
    advise: (summary: MonitorCaseSummary, signal: AbortSignal) => Promise<unknown>;
    identity?: { id: string; version: string; kind: "fake" };
  }) => { id: string; version: string; kind: string };
  adviceFromRun: (run: IntentRunResult, model: { advise: () => Promise<unknown> }, sha: string, at: number) => unknown;
  busyAdvice: (sha: string, at: number) => unknown;
  insertCaseAdvice: (db: ControlApi["db"], row: {
    caseId: string; windowStart: number; advice: unknown; reason: "channel_busy" | null; at: number;
  }) => Promise<boolean>;
};

let app: ControlApi;

async function load(): Promise<Store> {
  const href = new URL("../src/case-advice.js", import.meta.url).href;
  return await import(href) as Store;
}

beforeAll(async () => {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
  await createFlowTables(app.db);
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => { await resetAdviceRows(app); });

describe("建議契約與寫入", () => {
  it("錯誤碼維持 timeout、invalid、unavailable", () => {
    expect([...CASE_ADVICE_ERROR_CODES]).toEqual(["timeout", "invalid", "unavailable"]);
  });

  it.fails("省略身分時用假模型，假模型自帶同一組身分", async () => {
    const store = await load();
    const bare = { advise: () => Promise.resolve(OK_OUTPUT) };
    expect(store.adviceIdentity(bare)).toEqual({ id: "fake-intent", version: "1", kind: "fake" });
    expect(store.adviceIdentity(new FakeIntentModel())).toEqual({ id: "fake-intent", version: "1", kind: "fake" });
  });

  it.fails("成功與失敗都過 CaseAdviceSchema，失敗的模型欄位是 null", async () => {
    const store = await load();
    const model = { advise: () => Promise.resolve(OK_OUTPUT) };
    const ok = store.adviceFromRun(
      { status: "ok", error_code: null, output: OK_OUTPUT, latency_ms: 3 }, model, SHA, T0,
    );
    expect(CaseAdviceSchema.parse(ok).model).toEqual({ id: "fake-intent", version: "1", kind: "fake" });
    const bad = store.adviceFromRun(
      { status: "invalid", error_code: "invalid", latency_ms: 1 }, model, SHA, T0,
    );
    expect(CaseAdviceSchema.parse(bad)).toMatchObject({ status: "invalid", model: null, model_score: null, explanation: null });
    expect(CaseAdviceSchema.parse(store.busyAdvice(SHA, T0))).toMatchObject({
      status: "unavailable", error_code: "unavailable", latency_ms: 0, model: null,
    });
  });

  it.fails("寫入與稽核同一交易，衝突不覆寫也不再寫稽核", async () => {
    const store = await load();
    const caseId = await openBare(app, "64.0.113.20");
    const advice = CaseAdviceSchema.parse(store.busyAdvice(SHA, T0));
    const row = { caseId, windowStart: T0, advice, reason: "channel_busy" as const, at: T0 };
    expect(await store.insertCaseAdvice(app.db, row)).toBe(true);
    expect(await store.insertCaseAdvice(app.db, row)).toBe(false);
    const audits = (await app.db.query<{ actor: string; sensor_id: string | null; detail: Record<string, unknown> }>(
      "SELECT actor, sensor_id, detail FROM audit_events WHERE action = 'intent.advice'",
    )).rows;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor: "system:intent", sensor_id: null });
    expect(Object.keys(audits[0]!.detail).sort()).toEqual([
      "case_id", "intent_class", "model_id", "model_kind", "model_score", "reason", "status", "summary_sha256",
    ]);
    expect(audits[0]!.detail.reason).toBe("channel_busy");
    expect(JSON.stringify(audits[0]!.detail)).not.toContain(NOTE_LEAK);
  });
});

const NOTE_LEAK = "這是測試用的固定說明不含網址";
