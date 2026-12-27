import { afterEach, describe, expect, it } from "vitest";
import { closeAfterEach } from "./helpers/pending.js";
import { ADMIN_API_PATHS, CaseAdviceResponseSchema } from "@semantic-defense/contracts";
import { loadThresholds } from "../src/thresholds.js";
import { buildApp, seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { adviceIp, NOTE, openBare, pinCaseId } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";
import { cookieHeader, login } from "./helpers/session.js";

/**
 * GET /api/cases/:caseId/advice（operator，只讀）。
 * 實作後 it.fails 已改回 it()。路由不存在時 fastify 回預設 404，本文不是契約形狀。
 */

const SHA = "ab".repeat(32);
const SHA_A = "a1".repeat(32);
const SHA_B = "b2".repeat(32);
const NOTE_A = "甲案專用建議說明不含網址";
const NOTE_B = "乙案專用建議說明不含網址";
const QUERY_LEAK = "[LEAK]";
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

closeAfterEach(() => app);
afterEach(() => { lines.length = 0; });

async function boot(captureLog = false, quietTimers = false): Promise<ControlApi> {
  app = await buildApp({
    idleTimeoutMs: 60_000,
    databaseUrl: requireDatabaseUrl(),
    now: () => T0,
    // 新測試關掉背景 tick，避免判定／發送在斷言當下寫入另一筆建議或案件查詢。
    ...(quietTimers ? { judgeIntervalMs: 0, alertDeliverIntervalMs: 0 } : {}),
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

type QueryCall = { sql: string; params: unknown[] | undefined };

function watchQueries(): QueryCall[] {
  const calls: QueryCall[] = [];
  const orig = app.db.query.bind(app.db);
  app.db.query = async <T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> => {
    calls.push({ sql, params });
    return orig<T>(sql, params);
  };
  return calls;
}

type LogRec = { method?: string; url?: string; msg?: string; req?: { method?: string; url?: string } };

function logRecs(): LogRec[] {
  return lines.map((line) => JSON.parse(line) as LogRec);
}

function loggedUrls(recs: LogRec[]): string[] {
  return recs.flatMap((r) => [r.url, r.req?.url]).filter((u): u is string => typeof u === "string");
}

type AdviceSide = {
  modelId: string; version: string; kind: Kind; sha: string; latency: number; at: number;
  score: number; intent: "unknown" | "port_scan"; note: string; rule: number;
};

function adviceWant(s: AdviceSide, thresholds: { case: number; auto: number }) {
  return {
    status: "ok" as const, error_code: null,
    model: { id: s.modelId, version: s.version, kind: s.kind },
    summary_sha256: s.sha, latency_ms: s.latency, created_at: new Date(s.at).toISOString(),
    model_score: s.score, intent_class: s.intent, recommend_list: true, suggested_ttl_hours: 12,
    explanation: [s.note], rule_score: s.rule, thresholds,
  };
}

function leafStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out.push(String(value));
  else if (Array.isArray(value)) for (const item of value) leafStrings(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) leafStrings(item, out);
  return out;
}

function foreignMarkers(self: object, other: object): string[] {
  const mine = new Set(leafStrings(self));
  return leafStrings(other).filter((v) => !mine.has(v));
}

describe("GET /api/cases/:caseId/advice 成功回應", () => {
  it("operator 讀有建議的案件：200、rule_score 等於 max_confidence、thresholds 為目前門檻、不寫入", async () => {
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
  it("ok、timeout、invalid、unavailable 的形狀符合契約，失敗狀態的模型欄位為 null", async () => {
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

  it("model.kind 原樣輸出 fake、local、grok", async () => {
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

  it("同一案件多窗：回 created_at 最新的列；時間相同取較大的 window_start", async () => {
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
  it("不存在的 UUID 回 404 case_not_found", async () => {
    await boot();
    const res = await get(MISSING_ID, await operator());
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: "case_not_found" });
  });

  it("非 UUID（case-fixture-1）回 404 case_not_found", async () => {
    await boot();
    const res = await get("case-fixture-1", await operator());
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: "case_not_found" });
  });

  it("案件存在但沒有建議列回 404 advice_not_ready", async () => {
    await boot();
    const id = await openBare(app, adviceIp(6));
    const res = await get(id, await operator());
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: "advice_not_ready" });
  });

  it("未登入 401；app_owner 403；platform_admin 可讀", async () => {
    await boot();
    const id = await openBare(app, adviceIp(7));
    await insertAdvice(id, { windowStart: 1, createdAt: T0, status: "ok" });
    const anon = await get(id);
    expect(anon.statusCode, anon.body).toBe(401);
    const owner = await get(id, await as("owner1", "pass-owner-1"));
    expect(owner.statusCode, owner.body).toBe(403);
    const admin = await get(id, await as("admin1", "pass-admin-1"));
    expect(admin.statusCode, admin.body).toBe(200);
  });

  it("契約驗不過回固定 500，回應與 log 不含列內容", async () => {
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

describe("GET /api/cases/:caseId/advice 資安 Low（12/15 22:23 總召裁示）", () => {
  it("M17：查 A 只回 A 的建議且不含 B 的值，查 B 只回 B", async () => {
    await boot(false, true);
    const cookie = await operator();
    const idA = await openBare(app, adviceIp(70));
    const idB = await openBare(app, adviceIp(71));
    await app.db.query("UPDATE blacklist_cases SET max_confidence = $2 WHERE case_id = $1", [idA, 0.375]);
    await app.db.query("UPDATE blacklist_cases SET max_confidence = $2 WHERE case_id = $1", [idB, 0.875]);
    await insertAdvice(idA, {
      windowStart: 11, createdAt: T0, status: "ok", kind: "fake",
      modelId: "alpha-intent", modelVersion: "va1", modelScore: 0.25, intentClass: "port_scan",
      latencyMs: 141, sha: SHA_A, explanation: [NOTE_A],
    });
    await insertAdvice(idB, {
      windowStart: 22, createdAt: T0 + 60_000, status: "ok", kind: "local",
      modelId: "beta-intent", modelVersion: "vb2", modelScore: 0.625, intentClass: "unknown",
      latencyMs: 282, sha: SHA_B, explanation: [NOTE_B],
    });
    const thresholds = await loadThresholds(app.db);
    const wantA = adviceWant({
      modelId: "alpha-intent", version: "va1", kind: "fake", sha: SHA_A, latency: 141, at: T0,
      score: 0.25, intent: "port_scan", note: NOTE_A, rule: 0.375,
    }, thresholds);
    const wantB = adviceWant({
      modelId: "beta-intent", version: "vb2", kind: "local", sha: SHA_B, latency: 282, at: T0 + 60_000,
      score: 0.625, intent: "unknown", note: NOTE_B, rule: 0.875,
    }, thresholds);
    const resA = await get(idA, cookie);
    expect(resA.statusCode, resA.body).toBe(200);
    expect(CaseAdviceResponseSchema.parse(resA.json())).toEqual(wantA);
    for (const marker of foreignMarkers(wantA, wantB)) expect(resA.body, marker).not.toContain(marker);
    const resB = await get(idB, cookie);
    expect(resB.statusCode, resB.body).toBe(200);
    expect(CaseAdviceResponseSchema.parse(resB.json())).toEqual(wantB);
    for (const marker of foreignMarkers(wantB, wantA)) expect(resB.body, marker).not.toContain(marker);
  });

  it("存在案件的 id 轉成大寫回 404 case_not_found，且沒有查案件或建議", async () => {
    await boot(false, true);
    const id = await pinCaseId(app, await openBare(app, adviceIp(72)), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await insertAdvice(id, { windowStart: 1, createdAt: T0, status: "ok" });
    const cookie = await operator();
    const calls = watchQueries();
    const mark = calls.length;
    const res = await get(id.toUpperCase(), cookie);
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: "case_not_found" });
    const hit = calls.slice(mark).filter((c) => /blacklist_cases|case_advice/.test(c.sql));
    expect(hit).toEqual([]);
  });

  it("500 帶 ?x=[LEAK]：回應與 log 都不含查詢字串，log 只記 method 與 path", async () => {
    await boot(true, true);
    const id = await openBare(app, adviceIp(73));
    await insertAdvice(id, { windowStart: 1, createdAt: T0, status: "ok", explanation: [LEAK] });
    const res = await app.inject({
      method: "GET", url: `${PATH(id)}?x=${QUERY_LEAK}`, headers: cookieHeader(await operator()),
    });
    expect(res.statusCode, res.body).toBe(500);
    expect(res.json()).toEqual({ error: "伺服器錯誤" });
    expect(res.body).not.toContain(QUERY_LEAK);
    expect(res.body).not.toContain("?x=");
    const joined = lines.join("\n");
    expect(joined).not.toContain(QUERY_LEAK);
    expect(joined).not.toContain("?x=");
    const recs = logRecs();
    const err = recs.find((r) => r.msg === "案件建議回應未過契約");
    expect(err?.method).toBe("GET");
    expect(err?.url).toBe(PATH(id));
    const adviceUrls = loggedUrls(recs).filter((u) => u.includes("/advice"));
    expect(adviceUrls.length).toBeGreaterThan(0);
    expect(adviceUrls.every((u) => u === PATH(id))).toBe(true);
  });
});
