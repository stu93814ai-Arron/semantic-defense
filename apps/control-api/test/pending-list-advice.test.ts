import { describe, expect, it } from "vitest";
import { ADMIN_API_PATHS, PendingCandidateListSchema } from "@semantic-defense/contracts";
import type { ControlApi } from "./helpers/app.js";
import { NOTE } from "./helpers/advice-seed.js";
import { closeAfterEach, PENDING_NOW, bootPending, pendingOps } from "./helpers/pending.js";
import { cookieHeader } from "./helpers/session.js";

/**
 * B2：GET /api/blacklist/pending 併入最新 case_advice（總召 2026-12-25 20:33／20:37）。
 * 實作後 it.fails 已改回 it()。缺席省略三鍵，不為 null；畸形列 fail-closed 省略且不外洩。
 */

const SHA = "ce".repeat(32);
const MODEL = "pending-advice-model";
const LINE = NOTE;
const LEAK = "畸形說明外洩標記勿出現";
const BASE = ["case_id", "confidence", "created_at", "hit_count", "ip", "last_hit_at"];
const SECRETS = ["tls_sni", "tls_server_cert_sha256", "summary_sha256", "model_id", SHA, MODEL];

let app: ControlApi;
const logs = closeAfterEach(() => app);
const ops = pendingOps(() => app, logs);

type AdviceIn = {
  windowStart?: number; createdAt?: number;
  status?: "ok" | "timeout" | "invalid" | "unavailable";
  intentClass?: string | null; modelScore?: number; explanation?: unknown;
};

async function boot(): Promise<void> {
  app = await bootPending({}, logs);
}

function get(cookie?: string) {
  return app.inject({
    method: "GET", url: ADMIN_API_PATHS.blacklistPending,
    headers: cookie ? cookieHeader(cookie) : {},
  });
}

async function listOp() {
  return get(await ops.op());
}

async function putAdvice(caseId: string, row: AdviceIn = {}): Promise<void> {
  const status = row.status ?? "ok";
  const windowStart = row.windowStart ?? 1;
  const createdAt = row.createdAt ?? PENDING_NOW;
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

function itemByCase(body: unknown, caseId: string) {
  const parsed = PendingCandidateListSchema.parse(body);
  const item = parsed.items.find((row) => row.case_id === caseId);
  if (!item) throw new Error("missing pending item");
  return item;
}

function expectNoSecrets(raw: string): void {
  for (const token of SECRETS) expect(raw, token).not.toContain(token);
  expect(raw).not.toContain(":null");
  expect(logs.join("\n")).not.toContain(LINE);
  expect(logs.join("\n")).not.toContain(LEAK);
}

describe("待審列表帶出有效建議", () => {
  it.fails("status=ok 且 explanation 有效：回傳 intent_class、model_score、explanation", async () => {
    await boot();
    const id = await ops.seedCase({ ip: "64.0.113.21/32" });
    await putAdvice(id, { explanation: [LINE] });
    const r = await listOp();
    expect(r.statusCode, r.body).toBe(200);
    expect(itemByCase(r.json(), id)).toMatchObject({
      intent_class: "port_scan", model_score: 0.62, explanation: [LINE],
    });
    expectNoSecrets(r.body);
  });

  it.fails("status=ok 且 explanation 為 NULL：只帶 intent_class 與 model_score", async () => {
    await boot();
    const id = await ops.seedCase({ ip: "64.0.113.22/32" });
    await putAdvice(id, { explanation: null, modelScore: 0.4, intentClass: "unknown" });
    const r = await listOp();
    expect(r.statusCode, r.body).toBe(200);
    const item = itemByCase(r.json(), id);
    expect(item).toMatchObject({ intent_class: "unknown", model_score: 0.4 });
    expect(item).not.toHaveProperty("explanation");
    expect(Object.keys(item).sort()).toEqual([...BASE, "intent_class", "model_score"].sort());
    expectNoSecrets(r.body);
  });

  it.fails("多窗取 created_at 最新；時間相同取較大 window_start", async () => {
    await boot();
    const newer = await ops.seedCase({ ip: "64.0.113.23/32" });
    await putAdvice(newer, { windowStart: 9, createdAt: PENDING_NOW, modelScore: 0.11, explanation: ["舊窗建議說明不含網址"] });
    await putAdvice(newer, { windowStart: 10, createdAt: PENDING_NOW + 1_000, modelScore: 0.91, explanation: ["新窗建議說明不含網址"] });
    const tied = await ops.seedCase({ ip: "64.0.113.24/32" });
    await putAdvice(tied, { windowStart: 5, createdAt: PENDING_NOW + 2_000, modelScore: 0.22, intentClass: "benign" });
    await putAdvice(tied, { windowStart: 50, createdAt: PENDING_NOW + 2_000, modelScore: 0.82, intentClass: "repeated_probe" });
    const r = await listOp();
    expect(r.statusCode, r.body).toBe(200);
    expect(itemByCase(r.json(), newer)).toMatchObject({ model_score: 0.91, explanation: ["新窗建議說明不含網址"] });
    expect(itemByCase(r.json(), tied)).toMatchObject({ intent_class: "repeated_probe", model_score: 0.82 });
    expect(r.body).not.toContain("舊窗建議說明不含網址");
  });

  it.fails("列表以單次查詢帶出建議，SQL 不含 summary_sha256／model_id／flow_events", async () => {
    await boot();
    const id = await ops.seedCase({ ip: "64.0.113.25/32" });
    await putAdvice(id);
    const sqls: string[] = [];
    const orig = app.db.query.bind(app.db);
    app.db.query = async (sql, params) => { sqls.push(sql); return orig(sql, params); };
    const r = await listOp();
    expect(r.statusCode, r.body).toBe(200);
    const pendingSql = sqls.filter((sql) => /blacklist_cases/.test(sql) && /SELECT/i.test(sql));
    expect(pendingSql).toHaveLength(1);
    expect(pendingSql[0]).toMatch(/case_advice/);
    expect(pendingSql[0]).not.toMatch(/summary_sha256|model_id|flow_events|tls_sni/);
  });
});

describe("待審列表省略無效建議與權限", () => {
  it("無建議列：項目恰為六個基底鍵", async () => {
    await boot();
    const id = await ops.seedCase({ ip: "64.0.113.26/32" });
    const r = await listOp();
    expect(r.statusCode, r.body).toBe(200);
    expect(Object.keys(itemByCase(r.json(), id)).sort()).toEqual(BASE);
    expectNoSecrets(r.body);
  });

  it.each(["timeout", "invalid", "unavailable"] as const)("status=%s 省略全部建議鍵", async (status) => {
    await boot();
    const id = await ops.seedCase({ ip: "64.0.113.27/32" });
    await putAdvice(id, { status });
    const r = await listOp();
    expect(r.statusCode, r.body).toBe(200);
    expect(Object.keys(itemByCase(r.json(), id)).sort()).toEqual(BASE);
    expectNoSecrets(r.body);
  });

  it("較新列非 ok 時即使舊窗為 ok 也省略建議鍵", async () => {
    await boot();
    const id = await ops.seedCase({ ip: "64.0.113.28/32" });
    await putAdvice(id, { windowStart: 1, createdAt: PENDING_NOW, modelScore: 0.77 });
    await putAdvice(id, { windowStart: 2, createdAt: PENDING_NOW + 5_000, status: "timeout" });
    const r = await listOp();
    expect(r.statusCode, r.body).toBe(200);
    expect(Object.keys(itemByCase(r.json(), id)).sort()).toEqual(BASE);
    expect(r.body).not.toContain(LINE);
  });

  it.each([
    ["intent_class", "not_a_class"],
    ["explanation", []],
    ["explanation", [LEAK, "連到 203.0.113.10"]],
    ["explanation", LEAK],
  ] as const)("畸形儲存 %s 仍 200 且省略三鍵、不外洩", async (col, value) => {
    await boot();
    const id = await ops.seedCase({ ip: "64.0.113.29/32" });
    await putAdvice(id);
    if (col === "intent_class") {
      await app.db.query("UPDATE case_advice SET intent_class = $2 WHERE case_id = $1", [id, value]);
    } else {
      await app.db.query("UPDATE case_advice SET explanation = $2::jsonb WHERE case_id = $1", [id, JSON.stringify(value)]);
    }
    const r = await listOp();
    expect(r.statusCode, r.body).toBe(200);
    expect(PendingCandidateListSchema.safeParse(r.json()).success).toBe(true);
    expect(Object.keys(itemByCase(r.json(), id)).sort()).toEqual(BASE);
    expect(r.body).not.toContain(LEAK);
    expect(r.body).not.toContain("not_a_class");
    expectNoSecrets(r.body);
  });

  it("非 operator 讀待審列表：platform_admin／app_owner 403，匿名 401，且不回建議文字", async () => {
    await boot();
    const id = await ops.seedCase({ ip: "64.0.113.30/32" });
    await putAdvice(id, { explanation: [LINE] });
    for (const [u, p] of [["admin1", "pass-admin-1"], ["owner1", "pass-owner-1"]] as const) {
      const denied = await get(await ops.as(u, p));
      expect(denied.statusCode, u).toBe(403);
      expect(denied.body).not.toContain(LINE);
    }
    const anon = await get();
    expect(anon.statusCode).toBe(401);
    expect(anon.body).not.toContain(LINE);
  });
});
