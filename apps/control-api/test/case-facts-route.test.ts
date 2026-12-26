import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { closeAfterEach } from "./helpers/pending.js";
import {
  CASE_FACTS_PATH, CaseFactsResponseSchema, FLOW_WINDOW_MS, type FlowMetadataEvent,
} from "@semantic-defense/contracts";
import { createFlowTables, insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { accumulateCase, upsertCaseHit } from "../src/cases.js";
import { buildApp, seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";
import { cookieHeader, login } from "./helpers/session.js";

/**
 * GET /api/cases/:caseId/facts（軟體大總召 2026-12-26 12:35，ask-jntz3a）。
 * 實作前以 it.fails 釘住。operator 200；app_owner／platform_admin 403；未登入 401；
 * 查無案件 404；非小寫 UUID 400。沒有窗或流時只回 case_id 與 src_ip。不外洩 TLS 欄。
 */

const WIN = FLOW_WINDOW_MS;
const SENSOR = "sensor-1";
const APP = "app-1";
const SNI = "canary-facts-sni.example";
const FP = "cafebabecafebabecafebabecafebabecafebabecafebabecafebabecafebabe";
const PATH = (caseId: string): string => CASE_FACTS_PATH.replace(":caseId", caseId);
const MISSING = "00000000-0000-4000-8000-000000000099";
const START = new Date(T0).toISOString();
const END = new Date(T0 + WIN).toISOString();

type FlowIn = {
  ip: string; at: number; dst?: string; port?: number; sensor?: string; appId?: string;
  bytesIn?: number; bytesOut?: number; packets?: number; sni?: string; cert?: string;
};

let app: ControlApi;
const lines: string[] = [];
closeAfterEach(() => app);
afterEach(() => { lines.length = 0; });

async function boot(captureLog = false): Promise<void> {
  app = await buildApp({
    idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0,
    ...(captureLog ? { logger: { level: "info" as const, stream: { write: (line: string) => { lines.push(line); } } } } : {}),
  });
  await seedPhase2Fixtures(app);
  await createFlowTables(app.db);
}

async function as(username: string, password: string): Promise<string> {
  const r = await login(app, { username, password });
  expect(r.status, r.bodyText).toBe(200);
  return r.cookie!;
}

const operator = (): Promise<string> => as("operator1", "pass-operator-1");

function get(caseId: string, cookie?: string) {
  return app.inject({ method: "GET", url: PATH(caseId), headers: cookie ? cookieHeader(cookie) : {} });
}

function toFlow(row: FlowIn): FlowMetadataEvent {
  const flow: FlowMetadataEvent = {
    flow_id: randomUUID(), app_id: row.appId ?? APP, ts: new Date(row.at).toISOString(),
    src_ip: row.ip, dst_ip: row.dst ?? "9.9.9.9", src_port: 40000, dst_port: row.port ?? 443, protocol: "tcp",
    bytes_in: row.bytesIn ?? 1, bytes_out: row.bytesOut ?? 10, packets: row.packets ?? 2, duration_ms: 1000,
  };
  if (row.sni !== undefined) flow.tls_sni = row.sni;
  if (row.cert !== undefined) flow.tls_server_cert_sha256 = row.cert;
  return flow;
}

async function openCase(ip: string): Promise<string> {
  const row = await app.db.tx((q) => accumulateCase(q, { ip, confidence: 0.6, late: false }, T0));
  return row.case_id;
}

async function putHit(ip: string, start: number, sensor = SENSOR, appId = APP, confidence = 0.6): Promise<void> {
  await app.db.tx((q) => upsertCaseHit(q, {
    src_ip: ip, sensor_id: sensor, app_id: appId, window_start: start,
    confidence, ontime_confidence: confidence,
  }, T0));
}

async function putFlows(rows: FlowIn[]): Promise<void> {
  const n = await insertFlowEvents(app.db, rows.map((row) => ({
    sensorId: row.sensor ?? SENSOR, receivedAt: row.at, flow: toFlow(row),
  })));
  expect(n).toBe(rows.length);
}

async function seed(ip: string, flows: FlowIn[], hits?: { start: number; sensor?: string; appId?: string; confidence?: number }[]): Promise<string> {
  const id = await openCase(ip);
  for (const hit of hits ?? [{ start: T0 }]) await putHit(ip, hit.start, hit.sensor, hit.appId, hit.confidence);
  await putFlows(flows);
  return id;
}

function leak(body: string): void {
  expect(body).not.toContain(SNI);
  expect(body).not.toContain(FP);
  expect(body).not.toContain("tls_sni");
  expect(body).not.toContain("tls_server_cert_sha256");
  expect(body).not.toContain("resolved_by");
}

function onlyHost(body: unknown, id: string, ip: string): void {
  expect(body).toEqual({ case_id: id, src_ip: ip });
  expect(JSON.stringify(body)).not.toContain("null");
}

async function auditCount(): Promise<number> {
  const r = await app.db.query<{ n: string }>("SELECT count(*) AS n FROM audit_events");
  return Number(r.rows[0]?.n ?? 0);
}

describe("GET /api/cases/:caseId/facts 成功與省略鍵", () => {
  it.fails("operator 讀到窗內加總、目的端與間隔，src_ip 去掉前綴，且不寫稽核", async () => {
    await boot();
    const ip = "64.0.113.31";
    const id = await seed(ip, [
      { ip, at: T0, dst: "9.9.9.8", port: 443, bytesIn: 3, bytesOut: 30, packets: 4, sni: SNI, cert: FP },
      { ip, at: T0 + 10, dst: "9.9.9.9", port: 80, bytesIn: 5, bytesOut: 7, packets: 1 },
      { ip, at: T0 + 40, dst: "9.9.9.8", port: 443, bytesIn: 2, bytesOut: 3, packets: 2 },
    ]);
    const before = await auditCount();
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(200);
    const body = CaseFactsResponseSchema.parse(res.json());
    expect(body).toEqual({
      case_id: id, src_ip: ip, window_start: START, window_end: END, flow_count: 3,
      packet_count: 7, bytes_out: 40, bytes_in: 10, dst_ips: ["9.9.9.8", "9.9.9.9"], dst_ports: [80, 443],
      distinct_dst_ips: 2, distinct_dst_ports: 2, distinct_apps: 1,
      interval_median_ms: 20, interval_min_ms: 10, interval_max_ms: 30,
    });
    leak(res.body);
    expect(await auditCount()).toBe(before);
  });

  it.fails("單一流省略間隔；沒有命中、沒有流、或沒有 flow_events 表時只回 case_id 與 src_ip", async () => {
    await boot();
    const cookie = await operator();
    const oneIp = "64.0.113.32";
    const oneId = await seed(oneIp, [{ ip: oneIp, at: T0 }]);
    const one = await get(oneId, cookie);
    expect(one.statusCode, one.body).toBe(200);
    expect(CaseFactsResponseSchema.parse(one.json()).flow_count).toBe(1);
    expect(Object.keys(one.json())).not.toContain("interval_median_ms");
    expect(one.body).not.toContain("null");
    const bareIp = "64.0.113.33";
    const bareId = await openCase(bareIp);
    const bare = await get(bareId, cookie);
    expect(bare.statusCode, bare.body).toBe(200);
    onlyHost(bare.json(), bareId, bareIp);
    await app.db.exec("TRUNCATE TABLE flow_events");
    const purged = await get(oneId, cookie);
    expect(purged.statusCode, purged.body).toBe(200);
    onlyHost(purged.json(), oneId, oneIp);
    try {
      await app.db.exec("DROP TABLE flow_events");
      const missing = await get(oneId, cookie);
      expect(missing.statusCode, missing.body).toBe(200);
      onlyHost(missing.json(), oneId, oneIp);
    } finally {
      await createFlowTables(app.db);
    }
  });
});

describe("GET /api/cases/:caseId/facts 權限與不外洩", () => {
  it.fails("未登入 401；app_owner 與 platform_admin 403；本文不含 TLS 或 resolved_by", async () => {
    await boot();
    const ip = "64.0.113.34";
    const id = await seed(ip, [{ ip, at: T0, sni: SNI, cert: FP }]);
    const anon = await get(id);
    expect(anon.statusCode, anon.body).toBe(401);
    leak(anon.body);
    const owner = await get(id, await as("owner1", "pass-owner-1"));
    expect(owner.statusCode, owner.body).toBe(403);
    leak(owner.body);
    const admin = await get(id, await as("admin1", "pass-admin-1"));
    expect(admin.statusCode, admin.body).toBe(403);
    leak(admin.body);
  });

  it.fails("查無案件 404；大寫 UUID 與非 UUID 400；本文不含輸入", async () => {
    await boot();
    const cookie = await operator();
    const missing = await get(MISSING, cookie);
    expect(missing.statusCode, missing.body).toBe(404);
    expect(missing.json()).toEqual({ error: "case_not_found" });
    const upper = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa".toUpperCase();
    const badUpper = await get(upper, cookie);
    expect(badUpper.statusCode, badUpper.body).toBe(400);
    expect(badUpper.json()).toEqual({ error: "請求格式錯誤" });
    expect(badUpper.body).not.toContain(upper);
    const bad = await get("not-a-uuid", cookie);
    expect(bad.statusCode, bad.body).toBe(400);
    expect(bad.json()).toEqual({ error: "請求格式錯誤" });
    expect(bad.body).not.toContain("not-a-uuid");
  });
});

describe("GET /api/cases/:caseId/facts 範圍、上限與已結案", () => {
  it.fails("已結案仍可查；只計入選定窗、案件 IP 與命中鍵上的流", async () => {
    await boot();
    const ip = "64.0.113.35";
    const other = "64.0.113.36";
    const id = await seed(ip, [
      { ip, at: T0, dst: "9.9.9.9", port: 443 },
      { ip, at: T0 + WIN, dst: "8.8.8.8", port: 53 },
      { ip: other, at: T0, dst: "8.8.8.8", port: 53 },
      { ip, at: T0, sensor: "sensor-x", appId: "app-x", dst: "1.1.1.1", port: 22 },
    ], [{ start: T0, confidence: 0.6 }, { start: T0 + WIN, confidence: 0.5 }]);
    const cookie = await operator();
    const open = await get(id, cookie);
    expect(open.statusCode, open.body).toBe(200);
    expect(CaseFactsResponseSchema.parse(open.json())).toMatchObject({
      src_ip: ip, flow_count: 1, dst_ips: ["9.9.9.9"], dst_ports: [443], window_start: START,
    });
    await app.db.query(
      "UPDATE blacklist_cases SET state = 'approved', resolved_by = 'operator1', resolved_at = $2 WHERE case_id = $1",
      [id, T0 + 60_000],
    );
    const closed = await get(id, cookie);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(CaseFactsResponseSchema.parse(closed.json()).flow_count).toBe(1);
    leak(closed.body);
  });

  it.fails("信心同分取較晚窗；超過 50 筆目的端截成排序後前 50，distinct 仍為真值", async () => {
    await boot();
    const ip = "64.0.113.37";
    const later = T0 + WIN;
    const id = await seed(ip, [
      { ip, at: T0, dst: "1.0.0.1", port: 1 },
      { ip, at: later, dst: "9.9.9.9", port: 443 },
    ], [{ start: T0, confidence: 0.7 }, { start: later, confidence: 0.7 }]);
    const cookie = await operator();
    const tie = await get(id, cookie);
    expect(tie.statusCode, tie.body).toBe(200);
    expect(CaseFactsResponseSchema.parse(tie.json()).window_start).toBe(new Date(later).toISOString());
    await app.db.exec("TRUNCATE TABLE blacklist_cases, case_hits RESTART IDENTITY CASCADE");
    await app.db.exec("TRUNCATE TABLE flow_events");
    const capIp = "64.0.113.38";
    const rows = Array.from({ length: 51 }, (_, i) => ({
      ip: capIp, at: T0, dst: `10.0.${i}.1`, port: i + 1,
    }));
    const capId = await seed(capIp, rows);
    const cap = await get(capId, cookie);
    expect(cap.statusCode, cap.body).toBe(200);
    const body = CaseFactsResponseSchema.parse(cap.json());
    const ips = rows.map((row) => row.dst).sort();
    expect(body.dst_ips).toEqual(ips.slice(0, 50));
    expect(body.dst_ports).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(body.distinct_dst_ips).toBe(51);
    expect(body.distinct_dst_ports).toBe(51);
    expect(body.flow_count).toBe(51);
  });
});

describe("GET /api/cases/:caseId/facts 失敗關閉", () => {
  it.fails("庫內目的 IP 不合契約回固定 500，回應與 log 不含原文", async () => {
    await boot(true);
    const ip = "64.0.113.39";
    const id = await seed(ip, [{ ip, at: T0, dst: "9.9.9.9", sni: SNI, cert: FP }]);
    await app.db.query("UPDATE flow_events SET dst_ip = $1", ["not-an-ip"]);
    const bad = await get(id, await operator());
    expect(bad.statusCode, bad.body).toBe(500);
    expect(bad.json()).toEqual({ error: "伺服器錯誤" });
    expect(bad.body).not.toContain("not-an-ip");
    leak(bad.body);
    const joined = lines.join("\n");
    expect(joined).not.toContain("not-an-ip");
    expect(joined).not.toContain(SNI);
    expect(joined).not.toContain(FP);
  });

  it.fails("偶數間隔四捨五入；成功查詢的 log 不含 canary", async () => {
    await boot(true);
    const ip = "64.0.113.40";
    const id = await seed(ip, [
      { ip, at: T0, sni: SNI, cert: FP },
      { ip, at: T0 + 10 },
      { ip, at: T0 + 21 },
    ]);
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(200);
    expect(CaseFactsResponseSchema.parse(res.json())).toMatchObject({
      flow_count: 3, interval_median_ms: 11, interval_min_ms: 10, interval_max_ms: 11,
    });
    const joined = lines.join("\n");
    expect(joined).not.toContain(SNI);
    expect(joined).not.toContain(FP);
  });
});
