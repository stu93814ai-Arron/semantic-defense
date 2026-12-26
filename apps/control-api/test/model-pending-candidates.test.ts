import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { judgeFlows, parseMonitorCaseSummary, type FlowMetadataEvent } from "@semantic-defense/contracts";
import { insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { accumulateCase } from "../src/cases.js";
import { buildMonitorCaseSummary } from "../src/intent/summary.js";
import { type ControlApi } from "./helpers/app.js";
import { useAdviceApp } from "./helpers/advice-app.js";
import { resetAdviceRows } from "./helpers/advice-seed.js";
import { MIN, T0 } from "./helpers/judge.js";

/**
 * S6 候選窗與無案摘要（軟體大總召 2026-12-26 12:35 ask-jntz3a、16:52 ask-mb4vnt）。
 * 實作前以 it.fails 釘住。規則分數只收 [0.30, 成案門檻)；摘要不含 IP／SNI／指紋。
 */

const SENSOR = "s-1";
const APP_ID = "app-1";
const LOOKBACK = 30 * MIN;

type Cand = { ruleScore: number; windowStart: number; sha: string; summary: { case_id: string; confidence: number } };
type Scan = {
  MODEL_PENDING_PER_TICK: number;
  listModelPendingCandidates: (db: ControlApi["db"], now: number) => Promise<Cand[]>;
};
type WindowSummary = {
  buildMonitorWindowSummary: (
    q: ControlApi["db"],
    input: { caseId: string; ip: string; windowStart: number; sensorId: string; appId: string },
  ) => Promise<{ ok: true; summary: { case_id: string; n: number; confidence: number } } | { ok: false; reason: string }>;
};

const app: ControlApi = useAdviceApp();

async function loadScan(): Promise<Scan> {
  const href = new URL("../src/model-pending.js", import.meta.url).href;
  return await import(href) as Scan;
}

async function loadSummary(): Promise<WindowSummary> {
  const href = new URL("../src/intent/summary.js", import.meta.url).href;
  return await import(href) as WindowSummary;
}

function ipOf(n: number): string {
  return `64.0.113.${n}`;
}

function bandFlows(ip: string, n: number, u: number, at = T0): FlowMetadataEvent[] {
  return Array.from({ length: n }, (_v, i) => ({
    flow_id: randomUUID(), app_id: APP_ID, ts: new Date(at).toISOString(), src_ip: ip, dst_ip: "10.0.0.1",
    src_port: 40000, dst_port: 20 + (i % u), protocol: "tcp" as const, bytes_in: 1, bytes_out: 10,
    packets: 4, duration_ms: 1000,
  }));
}

async function put(ip: string, n: number, u: number, receivedAt: number, at = T0): Promise<void> {
  const rows = bandFlows(ip, n, u, at).map((flow) => ({ sensorId: SENSOR, receivedAt, flow }));
  expect(await insertFlowEvents(app.db, rows)).toBe(n);
}

async function listed(now = T0): Promise<Cand[]> {
  return (await loadScan()).listModelPendingCandidates(app.db, now);
}

describe("S6 候選帶與無案摘要", () => {
  it.fails("每輪上限 20，且只收 [0.30, 0.50) 的規則分數", async () => {
    const scan = await loadScan();
    expect(scan.MODEL_PENDING_PER_TICK).toBe(20);
    expect(judgeFlows(bandFlows(ipOf(1), 20, 20))[0]?.confidence).toBe(0.383333333);
    expect(judgeFlows(bandFlows(ipOf(2), 8, 8))[0]?.confidence).toBeLessThan(0.30);
    expect(judgeFlows(bandFlows(ipOf(3), 30, 30))[0]?.confidence).toBe(0.5);
    await put(ipOf(1), 20, 20, T0);
    await put(ipOf(2), 8, 8, T0);
    await put(ipOf(3), 30, 30, T0);
    const rows = await listed();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ruleScore).toBe(0.383333333);
    expect(rows[0]?.windowStart).toBe(T0);
  });

  it.fails("只掃近 30 分鐘收到的流，分數高的排前面，超過 20 筆截斷", async () => {
    await put(ipOf(1), 20, 20, T0 - LOOKBACK - 1);
    await put(ipOf(2), 25, 25, T0);
    await put(ipOf(3), 20, 20, T0);
    const two = await listed();
    expect(two.map((row) => row.ruleScore)).toEqual([0.441666667, 0.383333333]);
    await resetAdviceRows(app);
    for (let n = 1; n <= 21; n += 1) await put(ipOf(n), 20, 20, T0);
    expect(await listed()).toHaveLength(20);
  });

  it.fails("白名單、生效黑名單、已開案與已評估窗都不進候選", async () => {
    await put(ipOf(10), 20, 20, T0);
    await put(ipOf(11), 20, 20, T0);
    await put(ipOf(12), 20, 20, T0);
    await put(ipOf(13), 20, 20, T0);
    await app.db.query(
      "INSERT INTO allowlist_entries VALUES ($1, $2, 'office', 'admin1', $3, NULL)",
      [randomUUID(), `${ipOf(10)}/32`, T0 - MIN],
    );
    await app.db.query(
      `INSERT INTO blocklist_entries (entry_id, ip, source, confidence, case_id, created_at, expires_at, approved_by, approved_at)
       VALUES ($1, $2, 'manual', 0.6, $3, $4, $5, 'operator1', $4)`,
      [randomUUID(), `${ipOf(11)}/32`, randomUUID(), T0, T0 + 24 * 60 * MIN],
    );
    await app.db.tx((q) => accumulateCase(q, { ip: ipOf(12), confidence: 0.6, late: false }, T0));
    const before = await listed();
    expect(before).toHaveLength(1);
    const sha = before[0]!.sha;
    await app.db.query(
      "INSERT INTO audit_events (action, actor, sensor_id, at, detail) VALUES ($1, $2, NULL, $3, $4)",
      ["intent.model_eval", "system:intent", T0, JSON.stringify({ window_start: new Date(T0).toISOString(), summary_sha256: sha })],
    );
    expect(await listed()).toHaveLength(0);
    await app.db.exec("DELETE FROM allowlist_entries WHERE cidr = '64.0.113.10/32'");
  });

  it.fails("無案件列也能組出通過契約的摘要，且既有案件摘要仍可用", async () => {
    await put(ipOf(20), 20, 20, T0);
    const built = await (await loadSummary()).buildMonitorWindowSummary(app.db, {
      caseId: "pending-window-1", ip: ipOf(20), windowStart: T0, sensorId: SENSOR, appId: APP_ID,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(parseMonitorCaseSummary(built.summary).ok).toBe(true);
    expect(built.summary.n).toBe(20);
    expect(built.summary.confidence).toBe(0.383333333);
    const text = JSON.stringify(built.summary);
    expect(text.includes(ipOf(20))).toBe(false);
    expect(text.includes("tls_sni")).toBe(false);
    const caseId = (await app.db.tx((q) => accumulateCase(q, { ip: ipOf(21), confidence: 0.6, late: false }, T0))).case_id;
    await app.db.query(
      `INSERT INTO case_hits (src_ip, sensor_id, app_id, window_start, confidence, ontime_confidence, first_seen_at, updated_at)
       VALUES ($1, $2, $3, $4, 0.6, 0.6, $5, $5)`,
      [`${ipOf(21)}/32`, SENSOR, APP_ID, T0, T0],
    );
    await put(ipOf(21), 20, 20, T0);
    const existing = await buildMonitorCaseSummary(app.db, caseId);
    expect(existing.ok).toBe(true);
  });
});
