/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀 S6 原始碼，確認碰不到自動上榜 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ADMIN_API_PATHS, CASE_FACTS_PATH, type FlowMetadataEvent, type IntentModelOutput } from "@semantic-defense/contracts";
import { insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { IntentChannelPool } from "../src/intent/channels.js";
import { runJudgeTick } from "../src/judge.js";
import { seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { useAdviceApp } from "./helpers/advice-app.js";
import { NOTE, resetAdviceRows } from "./helpers/advice-seed.js";
import { asOperator } from "./helpers/pending.js";
import { cookieHeader } from "./helpers/session.js";
import { MIN, T0 } from "./helpers/judge.js";

/**
 * S6 評估、fail-closed、去重、待審開案（軟體大總召 2026-12-26 12:35／16:52）。
 * 實作前以 it.fails 釘住。只走分析 semaphore；模型決定前不寫 case_hits。
 */

const SENSOR = "s-1";
const APP_ID = "app-1";
const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const FORBIDDEN = ["auto-trigger", "auto-blacklist", "blocklist-store", "blacklist.auto_list"];

type Model = { advise: (summary: unknown, signal: AbortSignal) => Promise<unknown> };
type Step = {
  runModelPendingStep: (db: ControlApi["db"], opts: {
    model: Model; pool: IntentChannelPool; now: () => number; log: { warn(obj: object, msg?: string): void; error(obj: object, msg?: string): void };
  }) => Promise<void>;
};

const app: ControlApi = useAdviceApp();
let calls = 0;

async function load(): Promise<Step> {
  return await import(new URL("../src/model-pending.js", import.meta.url).href) as Step;
}

function ipOf(n: number): string { return `64.0.113.${n}`; }

function output(score: number, intent: IntentModelOutput["intent_class"]): IntentModelOutput {
  return {
    model_score: score, intent_class: intent, recommend_list: intent !== "benign" && score >= 0.5,
    suggested_ttl_hours: intent !== "benign" && score >= 0.5 ? 12 : null, explanation: [NOTE],
  };
}

function modelOf(body: () => Promise<unknown>): Model {
  return { advise: () => { calls += 1; return body(); } };
}

async function putBand(ip: string, n = 20, u = 20): Promise<void> {
  const rows = Array.from({ length: n }, (_v, i) => ({
    sensorId: SENSOR, receivedAt: T0,
    flow: {
      flow_id: randomUUID(), app_id: APP_ID, ts: new Date(T0).toISOString(), src_ip: ip, dst_ip: "10.0.0.1",
      src_port: 40000, dst_port: 20 + (i % u), protocol: "tcp" as const, bytes_in: 1, bytes_out: 10,
      packets: 4, duration_ms: 1000,
    } satisfies FlowMetadataEvent,
  }));
  expect(await insertFlowEvents(app.db, rows)).toBe(n);
}

async function run(model: Model, pool = new IntentChannelPool({ total: 8, chat: 2, analysis: 6 })): Promise<void> {
  calls = 0;
  await (await load()).runModelPendingStep(app.db, {
    model, pool, now: () => T0, log: { warn() {}, error() {} },
  });
}

async function count(sql: string): Promise<number> {
  return Number((await app.db.query<{ n: string }>(sql)).rows[0]?.n ?? 0);
}

describe("S6 評估與 fail-closed", () => {
  it.fails("分析通道評估，每輪最多 20 次，聊天通道仍可取得", async () => {
    for (let n = 1; n <= 21; n += 1) await putBand(ipOf(n));
    const pool = new IntentChannelPool({ total: 8, chat: 2, analysis: 6 });
    await run(modelOf(() => Promise.resolve(output(0.2, "benign"))), pool);
    expect(calls).toBe(20);
    expect(await count("SELECT count(*) AS n FROM audit_events WHERE action = 'intent.model_eval'")).toBe(20);
    expect(pool.acquire("chat").ok).toBe(true);
    await run(modelOf(() => Promise.resolve(output(0.2, "benign"))), pool);
    expect(calls).toBe(1);
  });

  it.fails("忙碌、逾時以外的失敗、低分與 benign 都不開案，同一窗不重評", async () => {
    await putBand(ipOf(30));
    const busy = new IntentChannelPool({ total: 8, chat: 2, analysis: 6 });
    for (let n = 0; n < 6; n += 1) expect(busy.acquire("analysis").ok).toBe(true);
    await run(modelOf(() => Promise.resolve(output(0.9, "port_scan"))), busy);
    expect(calls).toBe(0);
    expect(await count("SELECT count(*) AS n FROM blacklist_cases")).toBe(0);
    expect(await count("SELECT count(*) AS n FROM case_hits")).toBe(0);
    await resetAdviceRows(app);
    await putBand(ipOf(31));
    await run(modelOf(() => Promise.reject(new Error("boom"))));
    expect(await count("SELECT count(*) AS n FROM blacklist_cases")).toBe(0);
    await resetAdviceRows(app);
    await putBand(ipOf(32));
    await run(modelOf(() => Promise.resolve({ model_score: "RAW" })));
    expect(await count("SELECT count(*) AS n FROM blacklist_cases")).toBe(0);
    await resetAdviceRows(app);
    await putBand(ipOf(33));
    await run(modelOf(() => Promise.resolve(output(0.49, "port_scan"))));
    expect(await count("SELECT count(*) AS n FROM blacklist_cases")).toBe(0);
    await run(modelOf(() => Promise.resolve(output(0.9, "port_scan"))));
    expect(calls).toBe(0);
    await resetAdviceRows(app);
    await putBand(ipOf(34));
    await run(modelOf(() => Promise.resolve(output(0.9, "benign"))));
    expect(await count("SELECT count(*) AS n FROM blacklist_cases")).toBe(0);
    expect(await count("SELECT count(*) AS n FROM case_hits")).toBe(0);
  });
});

describe("S6 待審開案", () => {
  it.fails("模型達標只開 pending，max_confidence 存規則分數，並寫 hits／advice／稽核", async () => {
    await putBand(ipOf(40));
    let hitsDuring = -1;
    await run(modelOf(async () => {
      hitsDuring = await count("SELECT count(*) AS n FROM case_hits");
      return output(0.8, "port_scan");
    }));
    expect(hitsDuring).toBe(0);
    const row = (await app.db.query<{ case_id: string; state: string; max_confidence: number; ip: string }>(
      "SELECT case_id, state, max_confidence, ip FROM blacklist_cases",
    )).rows[0];
    expect(row?.state).toBe("open");
    expect(row?.max_confidence).toBe(0.383333333);
    expect(await count("SELECT count(*) AS n FROM case_hits")).toBe(1);
    const advice = (await app.db.query<{ model_score: number }>("SELECT model_score FROM case_advice")).rows[0];
    expect(advice?.model_score).toBe(0.8);
    expect(await count("SELECT count(*) AS n FROM audit_events WHERE action = 'blacklist.model_open'")).toBe(1);
    expect(await count("SELECT count(*) AS n FROM blocklist_entries")).toBe(0);
    const audits = JSON.stringify((await app.db.query("SELECT action, detail FROM audit_events")).rows);
    expect(audits.includes("64.0.113")).toBe(false);
    expect(audits.includes("RAW")).toBe(false);
    await seedPhase2Fixtures(app);
    const cookie = cookieHeader(await asOperator(app));
    const adviceRes = await app.inject({
      method: "GET", url: ADMIN_API_PATHS.caseAdvice.replace(":caseId", row!.case_id), headers: cookie,
    });
    expect(adviceRes.statusCode).toBe(200);
    const factsRes = await app.inject({
      method: "GET", url: CASE_FACTS_PATH.replace(":caseId", row!.case_id), headers: cookie,
    });
    expect(factsRes.statusCode).toBe(200);
  });

  it.fails("規則其後跨過成案門檻仍能開案；駁回後同一窗不再重開", async () => {
    await putBand(ipOf(50));
    await run(modelOf(() => Promise.resolve(output(0.1, "benign"))));
    expect(await count("SELECT count(*) AS n FROM case_hits")).toBe(0);
    const extra = Array.from({ length: 30 }, (_v, i) => ({
      sensorId: SENSOR, receivedAt: T0 + 1,
      flow: {
        flow_id: randomUUID(), app_id: APP_ID, ts: new Date(T0).toISOString(), src_ip: ipOf(50), dst_ip: "10.0.0.1",
        src_port: 40000, dst_port: 1000 + i, protocol: "tcp" as const, bytes_in: 1, bytes_out: 0,
        packets: 1, duration_ms: 10,
      } satisfies FlowMetadataEvent,
    }));
    expect(await insertFlowEvents(app.db, extra)).toBe(30);
    await runJudgeTick(app.db, T0 + MIN);
    expect(await count("SELECT count(*) AS n FROM blacklist_cases WHERE state = 'open'")).toBe(1);
    await resetAdviceRows(app);
    await putBand(ipOf(51));
    await run(modelOf(() => Promise.resolve(output(0.8, "port_scan"))));
    const id = (await app.db.query<{ case_id: string }>("SELECT case_id FROM blacklist_cases")).rows[0]!.case_id;
    await app.db.query(
      "UPDATE blacklist_cases SET state = 'rejected', resolved_at = $2, resolved_by = 'operator1' WHERE case_id = $1",
      [id, T0 + 1],
    );
    await run(modelOf(() => Promise.resolve(output(0.8, "port_scan"))));
    expect(calls).toBe(0);
    expect(await count("SELECT count(*) AS n FROM blacklist_cases WHERE state = 'open'")).toBe(0);
  });

  it.fails("S6 原始碼碰不到自動上榜路徑", () => {
    const names = readdirSync(SRC).filter((name) => name.startsWith("model-pending") && name.endsWith(".ts"));
    expect(names.length).toBeGreaterThan(0);
    const blob = names.map((name) => readFileSync(join(SRC, name), "utf8")).join("\n");
    for (const token of FORBIDDEN) expect(blob.includes(token)).toBe(false);
    expect(blob.includes("intent.model_eval")).toBe(true);
    expect(blob.includes("blacklist.model_open")).toBe(true);
    expect(blob.includes("case_hits")).toBe(true);
  });
});
