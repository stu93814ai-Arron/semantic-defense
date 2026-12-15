import { afterEach, describe, expect, it } from "vitest";
import { ADMIN_API_PATHS, CaseAdviceResponseSchema } from "@semantic-defense/contracts";
import { loadThresholds } from "../src/thresholds.js";
import { buildApp, seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { adviceIp, NOTE, openBare } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";
import { cookieHeader, login } from "./helpers/session.js";

/**
 * GET /api/cases/:caseId/advice（operator，只讀）。
 * 本提交用 it.fails 釘住契約行為。路由尚未註冊時，fastify 回預設 404，本文是 { error: "Not Found" }，不是契約形狀。
 */

const SHA = "ab".repeat(32);
const PATH = (caseId: string): string => ADMIN_API_PATHS.caseAdvice.replace(":caseId", caseId);
const MISSING_ID = "00000000-0000-4000-8000-000000000099";
const LEAK = "advice-row-leak-9f3c";

type Status = "ok" | "timeout" | "invalid" | "unavailable";
type Kind = "fake" | "local" | "grok";
type AdviceSeed = {
  windowStart: number;
  createdAt: number;
  status: Status;
  kind?: Kind;
  modelId?: string;
  modelVersion?: string;
  modelScore?: number;
  intentClass?: "unknown" | "port_scan";
  latencyMs?: number;
  sha?: string;
  explanation?: string[];
};

let app: ControlApi;
const lines: string[] = [];

afterEach(async () => {
  lines.length = 0;
  if (app) await app.close();
});

async function boot(captureLog = false): Promise<ControlApi> {
  app = await buildApp({
    idleTimeoutMs: 60_000,
    databaseUrl: requireDatabaseUrl(),
    now: () => T0,
    ...(captureLog ? { logger: { level: "info" as const, stream: { write: (line: string) => { lines.push(line); } } } } : {}),
  });
  await seedPhase2Fixtures(app);
  return app;
}

async function as(username: string, password: string): Promise<string> {
  const r = await login(app, { username, password });
  expect(r.status, r.bodyText).toBe(200);
  return r.cookie!;
}

const operator = (): Promise<string> => as("operator1", "pass-operator-1");

function get(caseId: string, cookie?: string) {
  return app.inject({
    method: "GET",
    url: PATH(caseId),
    headers: cookie ? cookieHeader(cookie) : {},
  });
}

function adviceParams(caseId: string, row: AdviceSeed): unknown[] {
  const sha = row.sha ?? SHA;
  const latency = row.latencyMs ?? 15;
  if (row.status !== "ok") {
    return [
      caseId, row.windowStart, row.status, row.status,
      null, null, null, null, null, null, null, null, sha, latency, row.createdAt,
    ];
  }
  return [
    caseId, row.windowStart, "ok", null,
    row.modelId ?? "fake-intent", row.modelVersion ?? "1", row.kind ?? "fake",
    row.modelScore ?? 0.5, row.intentClass ?? "unknown", true, 12,
    JSON.stringify(row.explanation ?? [NOTE]), sha, latency, row.createdAt,
  ];
}

async function insertAdvice(caseId: string, row: AdviceSeed): Promise<void> {
  await app.db.query(
    `INSERT INTO case_advice (
      case_id, window_start, status, error_code, model_id, model_version, model_kind,
      model_score, intent_class, recommend_list, ttl_hours, explanation,
      summary_sha256, latency_ms, created_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)`,
    adviceParams(caseId, row),
  );
}

async function counts(): Promise<{ audit: number; advice: number }> {
  const r = await app.db.query<{ audit: string; advice: string }>(
    "SELECT (SELECT count(*) FROM audit_events) AS audit, (SELECT count(*) FROM case_advice) AS advice",
  );
  const row = r.rows[0];
  if (!row) throw new Error("counts");
  return { audit: Number(row.audit), advice: Number(row.advice) };
}

describe("GET /api/cases/:caseId/advice 成功回應", () => {
  it.fails("operator 讀有建議的案件：200、rule_score 等於 max_confidence、thresholds 為目前門檻、不寫入", async () => {
    await boot();
    const id = await openBare(app, adviceIp(1));
    await app.db.query(
      "UPDATE blacklist_cases SET state = 'approved', resolved_by = 'operator1', resolved_at = $2, max_confidence = 0.75 WHERE case_id = $1",
      [id, T0],
    );
    await app.db.query(
      "INSERT INTO thresholds (id, case_threshold, auto_threshold) VALUES (TRUE, 0.5, 0.75)",
    );
    await insertAdvice(id, {
      windowStart: 10, createdAt: T0, status: "ok", kind: "grok",
      modelId: "grok-intent", modelVersion: "2026.12", modelScore: 0.5, intentClass: "port_scan", latencyMs: 21,
    });
    const before = await counts();
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(200);
    const body = CaseAdviceResponseSchema.parse(res.json());
    const stored = await app.db.query<{ max_confidence: number }>(
      "SELECT max_confidence FROM blacklist_cases WHERE case_id = $1", [id],
    );
    expect(body.rule_score).toBe(stored.rows[0]?.max_confidence);
    expect(body.rule_score).toBe(0.75);
    expect(body.thresholds).toEqual({ case: 0.5, auto: 0.75 });
    expect(body.thresholds).toEqual(await loadThresholds(app.db));
    expect(await counts()).toEqual(before);
  });
});

describe("GET /api/cases/:caseId/advice 契約形狀", () => {
  it.fails("ok、timeout、invalid、unavailable 的形狀符合契約，失敗狀態的模型欄位為 null", async () => {
    await boot();
    const cookie = await operator();
    const okId = await openBare(app, adviceIp(2));
    await insertAdvice(okId, {
      windowStart: 1, createdAt: T0, status: "ok", kind: "grok",
      modelId: "grok-intent", modelVersion: "2026.12", modelScore: 0.5, intentClass: "port_scan",
      latencyMs: 21, sha: "cd".repeat(32),
    });
    const ok = await get(okId, cookie);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(CaseAdviceResponseSchema.parse(ok.json())).toMatchObject({
      status: "ok", error_code: null,
      model: { id: "grok-intent", version: "2026.12", kind: "grok" },
      summary_sha256: "cd".repeat(32), latency_ms: 21, created_at: new Date(T0).toISOString(),
      model_score: 0.5, intent_class: "port_scan", recommend_list: true, suggested_ttl_hours: 12,
      explanation: [NOTE],
    });
    let n = 30;
    for (const status of ["timeout", "invalid", "unavailable"] as const) {
      const id = await openBare(app, adviceIp(n));
      n += 1;
      await insertAdvice(id, { windowStart: 1, createdAt: T0, status, latencyMs: 4 });
      const res = await get(id, cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(CaseAdviceResponseSchema.parse(res.json())).toMatchObject({
        status, error_code: status, model: null, model_score: null, intent_class: null,
        recommend_list: null, suggested_ttl_hours: null, explanation: null,
        summary_sha256: SHA, latency_ms: 4, created_at: new Date(T0).toISOString(),
      });
    }
  });

  it.fails("model.kind 原樣輸出 fake、local、grok", async () => {
    await boot();
    const cookie = await operator();
    let n = 40;
    for (const kind of ["fake", "local", "grok"] as const) {
      const id = await openBare(app, adviceIp(n));
      n += 1;
      await insertAdvice(id, { windowStart: 1, createdAt: T0, status: "ok", kind, modelId: `${kind}-intent` });
      const res = await get(id, cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(CaseAdviceResponseSchema.parse(res.json()).model).toEqual({ id: `${kind}-intent`, version: "1", kind });
    }
  });

  it.fails("同一案件多窗：回 created_at 最新的列；時間相同取較大的 window_start", async () => {
    await boot();
    const id = await openBare(app, adviceIp(5));
    await insertAdvice(id, { windowStart: 9_000, createdAt: T0, status: "timeout", latencyMs: 1 });
    await insertAdvice(id, { windowStart: 10, createdAt: T0 + 20_000, status: "invalid", latencyMs: 2 });
    await insertAdvice(id, { windowStart: 20, createdAt: T0 + 20_000, status: "unavailable", latencyMs: 3 });
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(200);
    expect(CaseAdviceResponseSchema.parse(res.json())).toMatchObject({
      status: "unavailable", error_code: "unavailable", latency_ms: 3,
      created_at: new Date(T0 + 20_000).toISOString(),
    });
  });
});

describe("GET /api/cases/:caseId/advice 找不到與權限", () => {
  it.fails("不存在的 UUID 回 404 case_not_found", async () => {
    await boot();
    const res = await get(MISSING_ID, await operator());
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: "case_not_found" });
  });

  it.fails("非 UUID（case-fixture-1）回 404 case_not_found", async () => {
    await boot();
    const res = await get("case-fixture-1", await operator());
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: "case_not_found" });
  });

  it.fails("案件存在但沒有建議列回 404 advice_not_ready", async () => {
    await boot();
    const id = await openBare(app, adviceIp(6));
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: "advice_not_ready" });
  });

  it.fails("未登入 401；app_owner 與 platform_admin 403", async () => {
    await boot();
    const id = await openBare(app, adviceIp(7));
    await insertAdvice(id, { windowStart: 1, createdAt: T0, status: "ok" });
    const anon = await get(id);
    expect(anon.statusCode, anon.body).toBe(401);
    const owner = await get(id, await as("owner1", "pass-owner-1"));
    expect(owner.statusCode, owner.body).toBe(403);
    const admin = await get(id, await as("admin1", "pass-admin-1"));
    expect(admin.statusCode, admin.body).toBe(403);
  });

  it.fails("契約驗不過回固定 500，回應與 log 不含列內容", async () => {
    await boot(true);
    const id = await openBare(app, adviceIp(8));
    await insertAdvice(id, {
      windowStart: 1, createdAt: T0, status: "ok", explanation: [LEAK],
    });
    const before = await counts();
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(500);
    expect(res.json()).toEqual({ error: "伺服器錯誤" });
    expect(res.body).not.toContain(LEAK);
    expect(lines.join("\n")).not.toContain(LEAK);
    expect(await counts()).toEqual(before);
  });
});
