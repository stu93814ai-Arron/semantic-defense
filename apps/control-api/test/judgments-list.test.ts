import { describe, expect, it } from "vitest";
import {
  IntentStatusSchema, JUDGMENTS_PATHS, JudgmentHistoryListSchema, JudgmentListSchema,
} from "@semantic-defense/contracts";
import { CASE_TTL_MS } from "../src/cases.js";
import { FakeIntentModel } from "../src/intent/fake.js";
import type { IntentModel } from "../src/intent/model.js";
import type { ControlApi } from "./helpers/app.js";
import { NOTE } from "./helpers/advice-seed.js";
import { closeAfterEach, PENDING_HOST, PENDING_NOW, bootPending, pendingOps } from "./helpers/pending.js";
import { cookieHeader } from "./helpers/session.js";

/**
 * B4：GET /api/judgments、/api/judgments/history、/api/intent/status。
 * 實作後 it.fails 已改回 it()。判斷列表沿用 B2 fail-closed；紀錄建議畸形不讓整表 500。
 */

const SHA = "ce".repeat(32);
const MODEL = "judgments-advice-model";
const LINE = NOTE;
const LEAK = "畸形說明外洩標記勿出現";
const NOW = PENDING_NOW;
const HOST = PENDING_HOST;
const iso = (ms: number): string => new Date(ms).toISOString();
const BASE = ["case_id", "confidence", "created_at", "hit_count", "ip", "last_hit_at"];
const HIST = [...BASE, "outcome", "resolved_at", "advice_status"];

let app: ControlApi;
const logs = closeAfterEach(() => app);
const ops = pendingOps(() => app, logs);

type AdviceIn = {
  windowStart?: number; createdAt?: number;
  status?: "ok" | "timeout" | "invalid" | "unavailable";
  intentClass?: string | null; modelScore?: number; explanation?: unknown;
};

async function boot(over: { intentModel?: IntentModel } = {}): Promise<void> {
  app = await bootPending(over, logs);
}

function get(url: string, cookie?: string) {
  return app.inject({ method: "GET", url, headers: cookie ? cookieHeader(cookie) : {} });
}

async function opGet(url: string) {
  return get(url, await ops.op());
}

async function putAdvice(caseId: string, row: AdviceIn = {}): Promise<void> {
  const status = row.status ?? "ok";
  const windowStart = row.windowStart ?? 1;
  const createdAt = row.createdAt ?? NOW;
  if (status !== "ok") {
    await app.db.query(
      `INSERT INTO case_advice (case_id, window_start, status, error_code, summary_sha256, latency_ms, created_at)
       VALUES ($1,$2,$3,$3,$4,4,$5)`,
      [caseId, windowStart, status, SHA, createdAt],
    );
    return;
  }
  const explanation = row.explanation === undefined ? [LINE] : row.explanation;
  await app.db.query(
    `INSERT INTO case_advice (
       case_id, window_start, status, error_code, model_id, model_version, model_kind,
       model_score, intent_class, recommend_list, ttl_hours, explanation,
       summary_sha256, latency_ms, created_at
     ) VALUES ($1,$2,'ok',NULL,$3,'1','fake',$4,$5,true,12,$6::jsonb,$7,9,$8)`,
    [caseId, windowStart, MODEL, row.modelScore ?? 0.62,
      row.intentClass === undefined ? "port_scan" : row.intentClass,
      explanation === null ? null : JSON.stringify(explanation), SHA, createdAt],
  );
}

function expectNoLeak(raw: string): void {
  for (const token of [SHA, MODEL, LEAK, "resolved_by", "tls_sni", "summary_sha256"]) {
    expect(raw, token).not.toContain(token);
  }
  expect(raw).not.toContain(":null");
}

describe("GET /api/judgments", () => {
  it("只回 open 且尚未到期；欄位符合 JudgmentList；終態與到期不出現", async () => {
    await boot();
    const openA = await ops.seedCase({ conf: 0.7, hits: 2, created: NOW - 120_000, lastHit: NOW - 30_000 });
    await ops.seedCase({ ip: "64.0.113.8/32", state: "open", created: NOW - CASE_TTL_MS });
    await ops.seedCase({ ip: "64.0.113.9/32", state: "approved", resolvedBy: "operator1", resolvedAt: NOW - 1_000 });
    const r = await opGet(JUDGMENTS_PATHS.judgments);
    expect(r.statusCode, r.body).toBe(200);
    expect(JudgmentListSchema.safeParse(r.json()).success).toBe(true);
    expect(r.json()).toEqual({
      items: [{
        ip: HOST, confidence: 0.7, case_id: openA,
        created_at: iso(NOW - 120_000), hit_count: 2, last_hit_at: iso(NOW - 30_000),
      }],
    });
  });

  it("判斷列表沿用 B2：ok 建議帶三鍵；無列或非 ok 省略且不為 null", async () => {
    await boot();
    const okId = await ops.seedCase({ ip: "64.0.113.21/32" });
    await putAdvice(okId, { explanation: [LINE] });
    const none = await ops.seedCase({ ip: "64.0.113.22/32" });
    const bad = await ops.seedCase({ ip: "64.0.113.23/32" });
    await putAdvice(bad, { status: "timeout" });
    const r = await opGet(JUDGMENTS_PATHS.judgments);
    expect(r.statusCode, r.body).toBe(200);
    const items = JudgmentListSchema.parse(r.json()).items;
    expect(items.find((row) => row.case_id === okId)).toMatchObject({
      intent_class: "port_scan", model_score: 0.62, explanation: [LINE],
    });
    expect(Object.keys(items.find((row) => row.case_id === none)!).sort()).toEqual(BASE);
    expect(Object.keys(items.find((row) => row.case_id === bad)!).sort()).toEqual(BASE);
    expectNoLeak(r.body);
  });

  it("app_owner 403；匿名 401；platform_admin 可讀", async () => {
    await boot();
    expect((await get(JUDGMENTS_PATHS.judgments, await ops.as("owner1", "pass-owner-1"))).statusCode).toBe(403);
    expect((await get(JUDGMENTS_PATHS.judgments)).statusCode).toBe(401);
    expect((await get(JUDGMENTS_PATHS.judgments, await ops.as("admin1", "pass-admin-1"))).statusCode).toBe(200);
  });
});

describe("GET /api/judgments/history 案件", () => {
  it("終態與已到期 open 入列；open 到期 outcome=expired 且 resolved_at=expires_at；依 resolved_at DESC", async () => {
    await boot();
    const approved = await ops.seedCase({
      ip: "64.0.113.31/32", state: "approved", resolvedBy: "operator1", resolvedAt: NOW - 3_000,
    });
    const expiredOpen = await ops.seedCase({ ip: "64.0.113.32/32", state: "open", created: NOW - CASE_TTL_MS });
    const rejected = await ops.seedCase({
      ip: "64.0.113.33/32", state: "rejected", resolvedBy: "operator1", resolvedAt: NOW - 1_000,
    });
    await ops.seedCase({ ip: "64.0.113.34/32" });
    const r = await opGet(JUDGMENTS_PATHS.judgmentsHistory);
    expect(r.statusCode, r.body).toBe(200);
    const items = JudgmentHistoryListSchema.parse(r.json()).items;
    expect(items.map((row) => row.case_id)).toEqual([expiredOpen, rejected, approved]);
    expect(items[0]).toMatchObject({ outcome: "expired", resolved_at: iso(NOW) });
    expect(items[1]).toMatchObject({ outcome: "rejected", resolved_at: iso(NOW - 1_000) });
    expectNoLeak(r.body);
  });

  it("history：app_owner 403；匿名 401；platform_admin 可讀", async () => {
    await boot();
    expect((await get(JUDGMENTS_PATHS.judgmentsHistory, await ops.as("owner1", "pass-owner-1"))).statusCode).toBe(403);
    expect((await get(JUDGMENTS_PATHS.judgmentsHistory)).statusCode).toBe(401);
    expect((await get(JUDGMENTS_PATHS.judgmentsHistory, await ops.as("admin1", "pass-admin-1"))).statusCode).toBe(200);
  });
});

describe("GET /api/judgments/history 建議與 limit", () => {
  it("無建議列：省略三鍵且 advice_status=not_ready；非 ok 帶該狀態", async () => {
    await boot();
    const none = await ops.seedCase({
      ip: "64.0.113.35/32", state: "approved", resolvedBy: "operator1", resolvedAt: NOW - 2_000,
    });
    const timed = await ops.seedCase({
      ip: "64.0.113.36/32", state: "rejected", resolvedBy: "operator1", resolvedAt: NOW - 1_000,
    });
    await putAdvice(timed, { status: "timeout" });
    const r = await opGet(JUDGMENTS_PATHS.judgmentsHistory);
    expect(r.statusCode, r.body).toBe(200);
    const items = JudgmentHistoryListSchema.parse(r.json()).items;
    const a = items.find((row) => row.case_id === none)!;
    const b = items.find((row) => row.case_id === timed)!;
    expect(a.advice_status).toBe("not_ready");
    expect(Object.keys(a).sort()).toEqual([...HIST].sort());
    expect(b.advice_status).toBe("timeout");
    expect(b).not.toHaveProperty("intent_class");
    expectNoLeak(r.body);
  });

  it("ok 且 explanation 為 null：帶兩鍵與 advice_status=ok；畸形仍 200 且 advice_status=invalid", async () => {
    await boot();
    const okNull = await ops.seedCase({
      ip: "64.0.113.37/32", state: "auto_listed", resolvedBy: "system:auto", resolvedAt: NOW - 2_000,
    });
    await putAdvice(okNull, { explanation: null, modelScore: 0.4, intentClass: "unknown" });
    const bad = await ops.seedCase({
      ip: "64.0.113.38/32", state: "expired", created: NOW - CASE_TTL_MS - 1, resolvedAt: NOW - 1,
    });
    await putAdvice(bad);
    await app.db.query("UPDATE case_advice SET explanation = $2::jsonb WHERE case_id = $1", [bad, JSON.stringify([LEAK, "連到 203.0.113.10"])]);
    const r = await opGet(JUDGMENTS_PATHS.judgmentsHistory);
    expect(r.statusCode, r.body).toBe(200);
    const items = JudgmentHistoryListSchema.parse(r.json()).items;
    const good = items.find((row) => row.case_id === okNull)!;
    expect(good).toMatchObject({ intent_class: "unknown", model_score: 0.4, advice_status: "ok" });
    expect(good).not.toHaveProperty("explanation");
    const malformed = items.find((row) => row.case_id === bad)!;
    expect(malformed.advice_status).toBe("invalid");
    expect(malformed).not.toHaveProperty("intent_class");
    expect(r.body).not.toContain(LEAK);
    expectNoLeak(r.body);
  });

  it("limit 預設 200、上限 1000、越界 clamp；非數字回預設且不回 400、不回顯輸入", async () => {
    await boot();
    await app.db.query(
      `INSERT INTO blacklist_cases (case_id, ip, state, max_confidence, hit_count, created_at, expires_at, last_hit_at, resolved_by, resolved_at)
       SELECT gen_random_uuid(), '64.3.' || ((g - 1) / 250) || '.' || (((g - 1) % 250) + 1) || '/32',
              'approved', 0.8, 1, $1::bigint, $1::bigint + 86400000, $1::bigint, 'operator1', $1::bigint + g
       FROM generate_series(1, 201) g`,
      [NOW - 10_000],
    );
    const def = await opGet(JUDGMENTS_PATHS.judgmentsHistory);
    expect(def.statusCode, def.body).toBe(200);
    expect(JudgmentHistoryListSchema.parse(def.json()).items).toHaveLength(200);
    const one = await opGet(`${JUDGMENTS_PATHS.judgmentsHistory}?limit=1`);
    expect(JudgmentHistoryListSchema.parse(one.json()).items).toHaveLength(1);
    const zero = await opGet(`${JUDGMENTS_PATHS.judgmentsHistory}?limit=0`);
    expect(JudgmentHistoryListSchema.parse(zero.json()).items).toHaveLength(1);
    const cap = await opGet(`${JUDGMENTS_PATHS.judgmentsHistory}?limit=1001`);
    expect(JudgmentHistoryListSchema.parse(cap.json()).items).toHaveLength(201);
    const bad = await opGet(`${JUDGMENTS_PATHS.judgmentsHistory}?limit=nope`);
    expect(bad.statusCode).toBe(200);
    expect(JudgmentHistoryListSchema.parse(bad.json()).items).toHaveLength(200);
    expect(bad.body).not.toContain("nope");
  });
});

describe("GET /api/intent/status", () => {
  it("未注入模型：enabled false 且省略 model；不查建議表", async () => {
    await boot();
    const sqls: string[] = [];
    const orig = app.db.query.bind(app.db);
    app.db.query = async (sql, params) => { sqls.push(sql); return orig(sql, params); };
    const r = await opGet(JUDGMENTS_PATHS.intentStatus);
    expect(r.statusCode, r.body).toBe(200);
    expect(IntentStatusSchema.parse(r.json())).toEqual({ enabled: false });
    expect(r.json()).not.toHaveProperty("model");
    expect(sqls.some((sql) => /case_advice|blacklist_cases/.test(sql))).toBe(false);
  });

  it("注入無 identity 的模型：enabled true 且預設 fake-intent；不合規 identity 省略 model", async () => {
    const bare: IntentModel = { advise: () => Promise.resolve({}) };
    await boot({ intentModel: bare });
    const r = await opGet(JUDGMENTS_PATHS.intentStatus);
    expect(r.statusCode, r.body).toBe(200);
    expect(IntentStatusSchema.parse(r.json())).toEqual({
      enabled: true, model: { id: "fake-intent", version: "1", kind: "fake" },
    });
    await app.close();
    const bad: IntentModel = {
      identity: { id: "bad id", version: "1", kind: "fake" },
      advise: () => Promise.resolve({}),
    };
    await boot({ intentModel: bad });
    const denied = await opGet(JUDGMENTS_PATHS.intentStatus);
    expect(denied.statusCode, denied.body).toBe(200);
    expect(IntentStatusSchema.parse(denied.json())).toEqual({ enabled: true });
    expect(denied.json()).not.toHaveProperty("model");
  });

  it("FakeIntentModel 回報其 identity；app_owner 403、匿名 401、platform_admin 可讀", async () => {
    await boot({ intentModel: new FakeIntentModel() });
    const r = await opGet(JUDGMENTS_PATHS.intentStatus);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ enabled: true, model: { id: "fake-intent", version: "1", kind: "fake" } });
    expect((await get(JUDGMENTS_PATHS.intentStatus, await ops.as("owner1", "pass-owner-1"))).statusCode).toBe(403);
    expect((await get(JUDGMENTS_PATHS.intentStatus, await ops.as("admin1", "pass-admin-1"))).statusCode).toBe(200);
    expect((await get(JUDGMENTS_PATHS.intentStatus)).statusCode).toBe(401);
  });
});

describe("判斷列表契約失敗與 constraints stub", () => {
  it("基底欄不合契約時 500 固定本文，log 只記 method 與 path", async () => {
    await boot();
    await ops.seedCase({ ip: "not-an-ip" });
    const r = await opGet(`${JUDGMENTS_PATHS.judgments}?x=1`);
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ error: "伺服器錯誤" });
    expect(r.body).not.toContain("not-an-ip");
    const joined = logs.join("\n");
    expect(joined).toContain("GET");
    expect(joined).toContain("/api/judgments");
    expect(joined).not.toContain("x=1");
  });

  it("/api/constraints 仍為 operator 空清單 stub", async () => {
    await boot();
    const r = await opGet("/api/constraints");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ items: [] });
  });
});
