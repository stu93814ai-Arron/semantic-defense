import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { closeAfterEach } from "./helpers/pending.js";
import {
  CASE_SOURCE_PATH, CaseSourceResponseSchema, FLOW_WINDOW_MS, type FlowMetadataEvent,
} from "@semantic-defense/contracts";
import { createFlowTables, insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { accumulateCase, upsertCaseHit } from "../src/cases.js";
import { buildApp, seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";
import { cookieHeader, login } from "./helpers/session.js";

/**
 * GET /api/cases/:caseId/source（總召 2026-12-25 15:15／15:16 裁示）。
 * 實作後 it.fails 已改回 it()。operator／platform_admin 200；app_owner 403；未登入 401；
 * 查無案件 404；非小寫 UUID 400。沒有資料時鍵省略。不外洩 tls_sni／tls_server_cert_sha256。
 */

const WIN = FLOW_WINDOW_MS;
const SENSOR = "sensor-1";
const APP = "app-1";
const SNI = "canary-o5c-sni.example";
const SNI_B = "canary-o5c-other.example";
const FP = "cafebabecafebabecafebabecafebabecafebabecafebabecafebabecafebabe";
const FP_B = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
const PATH = (caseId: string): string => CASE_SOURCE_PATH.replace(":caseId", caseId);
const MISSING = "00000000-0000-4000-8000-000000000099";
const BAD_SNI = "1.2.3.4";
const BAD_FP = "A".repeat(64);

type FlowIn = {
  ip: string; at: number; sensor?: string; appId?: string; sni?: string; cert?: string; flowId?: string;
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
    flow_id: row.flowId ?? randomUUID(), app_id: row.appId ?? APP, ts: new Date(row.at).toISOString(),
    src_ip: row.ip, dst_ip: "9.9.9.9", src_port: 40000, dst_port: 443, protocol: "tcp",
    bytes_in: 1, bytes_out: 10, packets: 2, duration_ms: 1000,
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
  const list = hits ?? [{ start: T0 }];
  for (const hit of list) await putHit(ip, hit.start, hit.sensor, hit.appId, hit.confidence);
  await putFlows(flows);
  return id;
}

function leak(body: string): void {
  expect(body).not.toContain(SNI);
  expect(body).not.toContain(SNI_B);
  expect(body).not.toContain(FP);
  expect(body).not.toContain(FP_B);
  expect(body).not.toContain("tls_sni");
  expect(body).not.toContain("tls_server_cert_sha256");
}

function onlyCase(body: unknown, id: string): void {
  expect(body).toEqual({ case_id: id });
  expect(Object.keys(body as object)).toEqual(["case_id"]);
  expect(JSON.stringify(body)).not.toContain("null");
}

async function auditCount(): Promise<number> {
  const r = await app.db.query<{ n: string }>("SELECT count(*) AS n FROM audit_events");
  return Number(r.rows[0]?.n ?? 0);
}

describe("GET /api/cases/:caseId/source 成功與省略鍵", () => {
  it("operator 讀到去重排序後的 tls_sni 與指紋，且不寫稽核", async () => {
    await boot();
    const ip = "64.0.113.11";
    const id = await seed(ip, [
      { ip, at: T0, sni: SNI_B, cert: FP_B },
      { ip, at: T0, sni: SNI, cert: FP },
      { ip, at: T0, sni: SNI, cert: FP },
    ]);
    const before = await auditCount();
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(200);
    const body = CaseSourceResponseSchema.parse(res.json());
    expect(body).toEqual({ case_id: id, tls_sni: [SNI, SNI_B].sort(), tls_server_cert_sha256: [FP, FP_B].sort() });
    expect(await auditCount()).toBe(before);
  });

  it("只有一欄有值時省略另一鍵，序列化不含 null", async () => {
    await boot();
    const ip = "64.0.113.12";
    const sniOnly = await seed(ip, [{ ip, at: T0, sni: SNI }]);
    const a = await get(sniOnly, await operator());
    expect(a.statusCode, a.body).toBe(200);
    expect(Object.keys(a.json()).sort()).toEqual(["case_id", "tls_sni"]);
    expect(a.body).not.toContain("null");
    await app.db.exec("TRUNCATE TABLE blacklist_cases, case_hits RESTART IDENTITY CASCADE");
    await app.db.exec("TRUNCATE TABLE flow_events");
    const certIp = "64.0.113.13";
    const certOnly = await seed(certIp, [{ ip: certIp, at: T0, cert: FP }]);
    const b = await get(certOnly, await operator());
    expect(b.statusCode, b.body).toBe(200);
    expect(Object.keys(b.json()).sort()).toEqual(["case_id", "tls_server_cert_sha256"]);
    expect(b.body).not.toContain("null");
  });

  it("兩欄皆空、列已清除、或 TLS 欄不齊時只回 case_id", async () => {
    await boot();
    const cookie = await operator();
    const emptyIp = "64.0.113.14";
    const emptyId = await seed(emptyIp, [{ ip: emptyIp, at: T0 }]);
    const empty = await get(emptyId, cookie);
    expect(empty.statusCode, empty.body).toBe(200);
    onlyCase(empty.json(), emptyId);
    await app.db.exec("TRUNCATE TABLE flow_events");
    const purged = await get(emptyId, cookie);
    expect(purged.statusCode, purged.body).toBe(200);
    onlyCase(purged.json(), emptyId);
    const colIp = "64.0.113.15";
    const colId = await seed(colIp, [{ ip: colIp, at: T0, sni: SNI, cert: FP }]);
    try {
      await app.db.exec("ALTER TABLE flow_events DROP COLUMN IF EXISTS tls_sni");
      await app.db.exec("ALTER TABLE flow_events DROP COLUMN IF EXISTS tls_server_cert_sha256");
      const missing = await get(colId, cookie);
      expect(missing.statusCode, missing.body).toBe(200);
      onlyCase(missing.json(), colId);
    } finally {
      await createFlowTables(app.db);
    }
  });
});

describe("GET /api/cases/:caseId/source 權限與不外洩", () => {
  it("未登入 401；app_owner 403 且本文不含原文；platform_admin 可讀來源資訊", async () => {
    await boot();
    const ip = "64.0.113.16";
    const id = await seed(ip, [{ ip, at: T0, sni: SNI, cert: FP }]);
    const anon = await get(id);
    expect(anon.statusCode, anon.body).toBe(401);
    leak(anon.body);
    const owner = await get(id, await as("owner1", "pass-owner-1"));
    expect(owner.statusCode, owner.body).toBe(403);
    leak(owner.body);
    const admin = await get(id, await as("admin1", "pass-admin-1"));
    expect(admin.statusCode, admin.body).toBe(200);
    expect(admin.body).toContain(SNI);
  });

  it("查無案件 404；大寫 UUID 與非 UUID 400；本文不含 TLS 值", async () => {
    await boot();
    const cookie = await operator();
    const missing = await get(MISSING, cookie);
    expect(missing.statusCode, missing.body).toBe(404);
    expect(missing.json()).toEqual({ error: "case_not_found" });
    leak(missing.body);
    const upper = await get("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa".toUpperCase(), cookie);
    expect(upper.statusCode, upper.body).toBe(400);
    expect(upper.json()).toEqual({ error: "請求格式錯誤" });
    leak(upper.body);
    const bad = await get("not-a-uuid", cookie);
    expect(bad.statusCode, bad.body).toBe(400);
    expect(bad.json()).toEqual({ error: "請求格式錯誤" });
    leak(bad.body);
  });
});

describe("GET /api/cases/:caseId/source 範圍、上限與已結案", () => {
  it("沒有建議仍 200；已結案仍可查", async () => {
    await boot();
    const ip = "64.0.113.17";
    const id = await seed(ip, [{ ip, at: T0, sni: SNI, cert: FP }]);
    const cookie = await operator();
    const open = await get(id, cookie);
    expect(open.statusCode, open.body).toBe(200);
    expect(CaseSourceResponseSchema.parse(open.json()).tls_sni).toEqual([SNI]);
    await app.db.query(
      "UPDATE blacklist_cases SET state = 'approved', resolved_by = 'operator1', resolved_at = $2 WHERE case_id = $1",
      [id, T0 + 60_000],
    );
    const closed = await get(id, cookie);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(CaseSourceResponseSchema.parse(closed.json())).toEqual({
      case_id: id, tls_sni: [SNI], tls_server_cert_sha256: [FP],
    });
  });

  it("只計入選定窗、案件 IP 與命中鍵上的流", async () => {
    await boot();
    const ip = "64.0.113.18";
    const other = "64.0.113.19";
    const id = await seed(ip, [
      { ip, at: T0, sni: SNI, cert: FP },
      { ip, at: T0 + WIN, sni: SNI_B, cert: FP_B },
      { ip: other, at: T0, sni: SNI_B, cert: FP_B },
      { ip, at: T0, sensor: "sensor-x", appId: "app-x", sni: SNI_B, cert: FP_B },
    ]);
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(200);
    expect(CaseSourceResponseSchema.parse(res.json())).toEqual({
      case_id: id, tls_sni: [SNI], tls_server_cert_sha256: [FP],
    });
  });

  it("超過 50 筆時依字典序截成前 50 筆", async () => {
    await boot();
    const ip = "64.0.113.20";
    const hosts = Array.from({ length: 51 }, (_, i) => `h${String(i).padStart(2, "0")}.example`);
    const fps = Array.from({ length: 51 }, (_, i) => i.toString(16).padStart(64, "0"));
    const rows = hosts.map((sni, i) => ({ ip, at: T0, sni, cert: fps.at(i) }));
    const id = await seed(ip, rows);
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(200);
    const body = CaseSourceResponseSchema.parse(res.json());
    expect(body.tls_sni).toEqual([...hosts].sort().slice(0, 50));
    expect(body.tls_server_cert_sha256).toEqual([...fps].sort().slice(0, 50));
    expect(body.tls_sni).toHaveLength(50);
  });
});

describe("GET /api/cases/:caseId/source 失敗關閉與建議隔離", () => {
  it("庫內值不合契約回固定 500，回應與 log 不含原文或指紋", async () => {
    await boot(true);
    const ip = "64.0.113.21";
    const id = await seed(ip, [{ ip, at: T0, sni: SNI, cert: FP }]);
    try {
      await app.db.query("UPDATE flow_events SET tls_sni = $1 WHERE tls_sni = $2", [BAD_SNI, SNI]);
      const sniBad = await get(id, await operator());
      expect(sniBad.statusCode, sniBad.body).toBe(500);
      expect(sniBad.json()).toEqual({ error: "伺服器錯誤" });
      expect(sniBad.body).not.toContain(BAD_SNI);
      expect(sniBad.body).not.toContain(SNI);
      expect(sniBad.body).not.toContain(FP);
      await app.db.query("UPDATE flow_events SET tls_sni = $1", [SNI]);
      await app.db.exec("ALTER TABLE flow_events DROP CONSTRAINT IF EXISTS flow_events_tls_cert_sha_check");
      await app.db.query("UPDATE flow_events SET tls_server_cert_sha256 = $1", [BAD_FP]);
      const fpBad = await get(id, await operator());
      expect(fpBad.statusCode, fpBad.body).toBe(500);
      expect(fpBad.json()).toEqual({ error: "伺服器錯誤" });
      expect(fpBad.body).not.toContain(BAD_FP);
      expect(fpBad.body).not.toContain(FP);
      const joined = lines.join("\n");
      expect(joined).not.toContain(BAD_SNI);
      expect(joined).not.toContain(BAD_FP);
      expect(joined).not.toContain(SNI);
      expect(joined).not.toContain(FP);
    } finally {
      await app.db.exec("TRUNCATE TABLE flow_events");
      await createFlowTables(app.db);
    }
  });

  it("成功查詢的 log 不含 canary；同案建議回應仍無 TLS 鍵", async () => {
    await boot(true);
    const ip = "64.0.113.22";
    const id = await seed(ip, [{ ip, at: T0, sni: SNI, cert: FP }]);
    await app.db.query(
      `INSERT INTO case_advice (
        case_id, window_start, status, error_code, model_id, model_version, model_kind,
        model_score, intent_class, recommend_list, ttl_hours, explanation,
        summary_sha256, latency_ms, created_at
      ) VALUES ($1,$2,'ok',NULL,'fake-intent','1','fake',0.5,'unknown',true,12,$3::jsonb,$4,15,$5)`,
      [id, T0, JSON.stringify(["說明不含網址"]), "ab".repeat(32), T0],
    );
    const cookie = await operator();
    const src = await get(id, cookie);
    expect(src.statusCode, src.body).toBe(200);
    expect(src.body).toContain(SNI);
    const advice = await app.inject({
      method: "GET", url: `/api/cases/${id}/advice`, headers: cookieHeader(cookie),
    });
    expect(advice.statusCode, advice.body).toBe(200);
    expect(advice.body).not.toContain("tls_sni");
    expect(advice.body).not.toContain("tls_server_cert_sha256");
    expect(advice.body).not.toContain(SNI);
    expect(advice.body).not.toContain(FP);
    const joined = lines.join("\n");
    expect(joined).not.toContain(SNI);
    expect(joined).not.toContain(FP);
  });
});
