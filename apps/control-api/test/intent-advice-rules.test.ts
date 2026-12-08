/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀判定原始碼，確認沒有接上模型分數 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { judgeFlows, type FlowMetadataEvent } from "@semantic-defense/contracts";
import { insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { AUTO_LIST_TTL_MS } from "../src/auto-blacklist.js";
import { IntentChannelPool } from "../src/intent/channels.js";
import { runJudgeTick } from "../src/judge.js";
import { approveReq, asOperator } from "./helpers/pending.js";
import type { ControlApi } from "./helpers/app.js";
import { NOTE, resetAdviceRows } from "./helpers/advice-seed.js";
import { AUTO_ON, DAY, MIN, T0, bootJudgeApp, flowEvent } from "./helpers/judge.js";

/**
 * O1：模型分數不開案、不改待審、不改自動上榜。白名單仍在模型之前。
 * 實作前為 it.fails；實作後改回 it。
 */

const IP = "64.0.113.20";
const SOURCES = ["judge.ts", "cases.ts", "auto-trigger.ts", "auto-blacklist.ts", "pending.ts", "blacklist.ts"];

type Model = { advise: () => Promise<unknown> };
type Side = { cases: unknown; blocks: unknown; audits: unknown };

let app: ControlApi;

async function step(model: Model): Promise<void> {
  const href = new URL("../src/case-advice.js", import.meta.url).href;
  const mod = await import(href) as { runCaseAdviceStep: (db: ControlApi["db"], opts: object) => Promise<void> };
  await mod.runCaseAdviceStep(app.db, {
    model, pool: new IntentChannelPool({ total: 8, chat: 2, analysis: 6 }), now: () => T0,
    log: { warn() {}, error() {} },
  });
}

function event(ip: string, ts: string, port: number, bytes: number, duration: number): FlowMetadataEvent {
  return {
    flow_id: randomUUID(), app_id: "app-1", ts, src_ip: ip, dst_ip: "10.0.0.1", src_port: 50000, dst_port: port,
    protocol: "tcp", bytes_in: 1, bytes_out: bytes, packets: 4, duration_ms: duration,
  };
}

function mildFlows(ip: string): FlowMetadataEvent[] {
  const ts = new Date(T0 - 5 * MIN).toISOString();
  const rows = Array.from({ length: 16 }, (_v, i) => event(ip, ts, 20 + i, 0, 10));
  rows.push(event(ip, ts, 36, 10, 1000), event(ip, ts, 37, 10, 1000));
  rows.push(event(ip, ts, 20, 10, 1000), event(ip, ts, 21, 10, 1000));
  return rows;
}

async function putFlows(rows: FlowMetadataEvent[], at: number): Promise<void> {
  const n = await insertFlowEvents(app.db, rows.map((flow) => ({ sensorId: "s-1", receivedAt: at, flow })));
  expect(n).toBe(rows.length);
}

async function tick(): Promise<void> {
  await runJudgeTick(app.db, T0, undefined, AUTO_ON);
}

function output(score: number, intent: string, list: boolean): Model {
  return {
    advise: () => Promise.resolve({
      model_score: score, intent_class: intent, recommend_list: list,
      suggested_ttl_hours: list ? 24 : null, explanation: [NOTE],
    }),
  };
}

async function snap(): Promise<Side> {
  const cases = (await app.db.query(
    "SELECT ip, state, max_confidence, hit_count, expires_at - created_at AS ttl, resolved_by FROM blacklist_cases ORDER BY ip",
  )).rows;
  const blocks = (await app.db.query(
    "SELECT ip, source, confidence, expires_at - created_at AS ttl FROM blocklist_entries ORDER BY ip",
  )).rows;
  const audits = (await app.db.query<{ action: string; actor: string; detail: unknown }>(
    "SELECT action, actor, detail FROM audit_events WHERE action <> 'intent.advice' ORDER BY id",
  )).rows.map((row) => ({
    action: row.action, actor: row.actor,
    detail: JSON.parse(JSON.stringify(row.detail).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "#")),
  }));
  return { cases, blocks, audits };
}

beforeAll(async () => {
  app = await bootJudgeApp();
  await app.db.query(
    `INSERT INTO sensor_tokens (sensor_id, token_hash, created_by, created_at, revoked_at, allowed_cidrs, allowed_app_ids)
     VALUES ('s-1', 'fake-hash-not-a-token', (SELECT min(id) FROM users), $1, NULL, '{0.0.0.0/0}', $2)`,
    [T0 - DAY, ["app-1", "app-2"]],
  );
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(async () => { await resetAdviceRows(app); });

describe("模型不干涉成案", () => {
  it("判定與上榜原始碼不讀建議表或模型分數", () => {
    for (const name of SOURCES) {
      const src = readFileSync(fileURLToPath(new URL(`../src/${name}`, import.meta.url)), "utf8");
      expect(src.includes("case_advice")).toBe(false);
      expect(src.includes("model_score")).toBe(false);
    }
  });

  it.fails("白名單在模型之前：不開案、不寫建議", async () => {
    await app.db.query(
      "INSERT INTO allowlist_entries VALUES ($1, $2, 'office', 'admin1', $3, NULL)",
      [randomUUID(), `${IP}/32`, T0 - DAY],
    );
    try {
      await putFlows(mildFlows(IP), T0 - 5 * MIN + 10_000);
      await tick();
      await step(output(1, "port_scan", true));
      expect((await snap()).cases).toEqual([]);
      expect((await app.db.query("SELECT 1 FROM case_advice")).rows).toEqual([]);
    } finally {
      await app.db.exec("DELETE FROM allowlist_entries WHERE cidr = '64.0.113.20/32'");
    }
  });

  it.fails("規則約 0.6 時高分與零分模型都不開榜，核准後與對照相同", async () => {
    expect(judgeFlows(mildFlows(IP))[0]?.confidence).toBe(0.6);
    await putFlows(mildFlows(IP), T0 - 5 * MIN + 10_000);
    await tick();
    const opened = await snap();
    expect(opened.cases).toMatchObject([{ ip: `${IP}/32`, state: "open", max_confidence: 0.6 }]);
    expect(opened.blocks).toEqual([]);
    await step(output(1, "port_scan", true));
    expect(await snap()).toEqual(opened);
    const id = (await app.db.query<{ case_id: string }>("SELECT case_id FROM blacklist_cases")).rows[0]!.case_id;
    expect((await approveReq(app, await asOperator(app), id)).statusCode).toBe(200);
    const withModel = await snap();
    expect(withModel.blocks).toMatchObject([{ ip: `${IP}/32`, source: "manual", ttl: String(AUTO_LIST_TTL_MS) }]);
    await resetAdviceRows(app);
    await putFlows(mildFlows(IP), T0 - 5 * MIN + 10_000);
    await tick();
    const controlId = (await app.db.query<{ case_id: string }>("SELECT case_id FROM blacklist_cases")).rows[0]!.case_id;
    expect((await approveReq(app, await asOperator(app), controlId)).statusCode).toBe(200);
    expect(await snap()).toEqual(withModel);
  });

  it.fails("零分模型壓不住高分規則，三窗兩應用仍自動上榜", async () => {
    const plan = [[25, "app-1"], [15, "app-2"], [5, "app-1"]] as const;
    for (const [off, appId] of plan) {
      await putFlows(Array.from({ length: 30 }, (_v, i) => flowEvent(IP, T0 - off * MIN, 1000 + i, true, appId)), T0 - off * MIN + 10_000);
    }
    await tick();
    await step(output(0, "benign", false));
    const withModel = await snap();
    expect(withModel.cases).toMatchObject([{ state: "auto_listed", resolved_by: "system:auto" }]);
    expect(withModel.blocks).toMatchObject([{ source: "auto" }]);
    await resetAdviceRows(app);
    for (const [off, appId] of plan) {
      await putFlows(Array.from({ length: 30 }, (_v, i) => flowEvent(IP, T0 - off * MIN, 1000 + i, true, appId)), T0 - off * MIN + 10_000);
    }
    await tick();
    expect(await snap()).toEqual(withModel);
  });
});
