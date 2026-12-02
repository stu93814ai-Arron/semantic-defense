import argon2 from "argon2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_API_PATHS } from "@semantic-defense/contracts";
import { insertUser } from "../src/users.js";
import { buildApp, seedPhase2Fixtures, type BuildAppOptions, type ControlApi } from "./helpers/app.js";
import { requireDatabaseUrl } from "./helpers/pg.js";
import { requireLoginCookie } from "./helpers/boot-fixtures.js";

/**
 * POST /api/chat/audit（總召 12/2 14:00 裁示，source 為 client_report）。
 * 新行為用 it.fails 釘住，不使用 TEST_ONLY_RED_OK。狀態機與速率另檔。
 */

const PATH = "/api/chat/audit";
const CLOCK0 = 1_800_000_000_000;
const DAY = 86_400_000;
const HOST = "admin.example.test";
const MISMATCH = { error: "重複的請求內容不一致" };
const MISSING = { error: "查無案件" };

type AuditRow = {
  action: string; actor: string; sensor_id: string | null; at: string; detail: Record<string, unknown>;
};

let clock = CLOCK0;
let seq = 1;
let app: ControlApi | undefined;

beforeEach(() => { clock = CLOCK0; seq = 1; });
afterEach(async () => {
  vi.unstubAllEnvs();
  if (!app) return;
  await app.close();
  app = undefined;
});

function uid(): string {
  return `00000000-0000-4000-8000-${(seq++).toString(16).padStart(12, "0")}`;
}

async function boot(): Promise<ControlApi> {
  const created = await buildApp({
    idleTimeoutMs: 7 * DAY, databaseUrl: requireDatabaseUrl(), now: () => clock,
  } as BuildAppOptions);
  await seedPhase2Fixtures(created);
  return created;
}

function body(conversationId: string, action: string, clientRequestId: string, caseId?: string) {
  return caseId === undefined
    ? { conversationId, action, clientRequestId }
    : { conversationId, action, clientRequestId, caseId };
}

function send(cookie: string | undefined, payload: unknown, extra?: Record<string, string>) {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (cookie) headers.cookie = cookie;
  return app!.inject({ method: "POST", url: PATH, headers, payload: payload as string });
}

async function chatRows(): Promise<AuditRow[]> {
  const r = await app!.db.query<AuditRow>(
    "SELECT action, actor, sensor_id, at, detail FROM audit_events WHERE action LIKE 'chat.%' ORDER BY id",
  );
  return r.rows;
}

async function operator2(): Promise<string> {
  await insertUser(app!.db, { username: "operator2", password_hash: await argon2.hash("pass-operator-2"), role: "operator" });
  return requireLoginCookie(app!, "operator2", "pass-operator-2");
}

describe("聊天稽核：寫入內容", () => {
  it.fails("operator 成功 201；稽核只有動作、actor、空 sensor、時間與四個 detail 欄", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const conversationId = uid();
    const clientRequestId = uid();
    const caseId = uid();
    await app.db.query(
      `INSERT INTO blacklist_cases (case_id, ip, state, max_confidence, hit_count, created_at, expires_at, last_hit_at)
       VALUES ($1, '203.0.113.10', 'open', 0.5, 1, $2, $3, $2)`,
      [caseId, clock, clock + DAY],
    );
    const res = await send(cookie, body(conversationId, "chat.opened", clientRequestId, caseId), {
      host: HOST, origin: `http://${HOST}`, "sec-fetch-site": "same-origin", "content-type": "application/json; charset=utf-8",
    });
    expect([res.statusCode, res.json()]).toEqual([201, { accepted: true, replay: false }]);
    const rows = await chatRows();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.at)).toBe(CLOCK0);
    expect(rows[0]).toMatchObject({
      action: "chat.opened", actor: "operator1", sensor_id: null,
      detail: { conversation_id: conversationId, case_id: caseId, client_request_id: clientRequestId, source: "client_report" },
    });
    expect(Object.keys(rows[0]!.detail).sort()).toEqual(["case_id", "client_request_id", "conversation_id", "source"]);
    const packed = JSON.stringify(res.json()) + JSON.stringify(rows[0]!.detail);
    expect(packed).not.toContain("203.0.113.10");
    expect(packed).not.toContain("operator");
  });
});

describe("聊天稽核：角色、來源、格式、案件", () => {
  it.fails("匿名 401、其餘角色 403；來源不符先於格式；格式先於查無案件；都不寫稽核", async () => {
    app = await boot();
    const anon = await send(undefined, body(uid(), "chat.opened", uid()));
    expect([anon.statusCode, anon.json()]).toEqual([401, { error: "未登入" }]);
    const owner = await requireLoginCookie(app, "owner1", "pass-owner-1");
    const admin = await requireLoginCookie(app, "admin1", "pass-admin-1");
    const op = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const ownerRes = await send(owner, { nope: 1 }, { host: HOST, origin: "https://evil.example" });
    const adminRes = await send(admin, body(uid(), "chat.opened", uid()));
    expect([ownerRes.statusCode, ownerRes.json()]).toEqual([403, { error: "權限不足" }]);
    expect([adminRes.statusCode, adminRes.json()]).toEqual([403, { error: "權限不足" }]);
    const extras: Array<Record<string, string>> = [
      { origin: "https://evil.example", host: HOST },
      { "sec-fetch-site": "cross-site", host: HOST },
    ];
    for (const extra of extras) {
      const badOrigin = await send(op, { broken: true }, extra);
      expect([badOrigin.statusCode, badOrigin.json()], JSON.stringify(extra)).toEqual([403, { error: "請求來源不符" }]);
    }
    const bad = await send(op, { conversationId: uid(), action: "nope", clientRequestId: uid(), text: "原文" });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: "請求格式錯誤" }]);
    expect(bad.body).not.toContain("原文");
    const missing = await send(op, body(uid(), "chat.opened", uid(), uid()));
    expect([missing.statusCode, missing.json()]).toEqual([404, MISSING]);
    expect(await chatRows()).toEqual([]);
  });
});

describe("聊天稽核：媒體類型與本文大小", () => {
  it.fails("非 JSON 為 415 且與既有路由相同本文；超過 1 KiB 為 413；剛好 1 KiB 仍進格式檢查", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const headers = { cookie, "content-type": "application/xml" };
    const probe = await app.inject({ method: "PUT", url: ADMIN_API_PATHS.thresholds, headers, payload: "<x/>" });
    const chat = await app.inject({ method: "POST", url: PATH, headers, payload: "<x/>" });
    expect(chat.statusCode).toBe(415);
    expect(chat.json()).toEqual(probe.json());
    const plain = await app.inject({
      method: "POST", url: PATH, headers: { cookie, "content-type": "text/plain" }, payload: "hello",
    });
    expect(plain.statusCode).toBe(415);
    expect(plain.json()).toEqual(probe.json());
    const over = await app.inject({
      method: "POST", url: PATH, headers: { cookie, "content-type": "application/json" }, payload: "Q".repeat(1025),
    });
    expect(over.statusCode).toBe(413);
    expect(over.body).not.toContain("QQQQ");
    const edge = await app.inject({
      method: "POST", url: PATH, headers: { cookie, "content-type": "application/json" }, payload: "Q".repeat(1024),
    });
    expect([edge.statusCode, edge.json()]).toEqual([400, { error: "請求格式錯誤" }]);
    expect(await chatRows()).toEqual([]);
  });
});

describe("聊天稽核：冪等", () => {
  it.fails("同 actor 同 clientRequestId：內容相同 200 replay，不同 409；別的 actor 可再用", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const other = await operator2();
    const conversationId = uid();
    const clientRequestId = uid();
    const first = body(conversationId, "chat.opened", clientRequestId);
    expect((await send(cookie, first)).statusCode).toBe(201);
    const replay = await send(cookie, { clientRequestId, action: "chat.opened", conversationId });
    expect([replay.statusCode, replay.json()]).toEqual([200, { accepted: true, replay: true }]);
    const changed = await send(cookie, body(uid(), "chat.opened", clientRequestId));
    expect([changed.statusCode, changed.json()]).toEqual([409, MISMATCH]);
    expect(changed.body).not.toContain(conversationId);
    expect((await send(other, body(uid(), "chat.opened", clientRequestId))).statusCode).toBe(201);
    expect(await chatRows()).toHaveLength(2);
  });

  it.fails("部分唯一索引擋下同一 actor 與 client_request_id，別的 actor 不受影響", async () => {
    app = await boot();
    const idx = await app.db.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE indexname = 'audit_chat_client_request'",
    );
    expect(idx.rows).toHaveLength(1);
    const def = idx.rows[0]!.indexdef.toLowerCase();
    expect(def).toContain("unique");
    expect(def).toContain("where");
    expect(idx.rows[0]!.indexdef).toContain("client_request_id");
    const detail = JSON.stringify({
      conversation_id: uid(), case_id: null, client_request_id: uid(), source: "client_report",
    });
    const sql = "INSERT INTO audit_events (action, actor, sensor_id, at, detail) VALUES ('chat.opened',$1,NULL,$2,$3::jsonb)";
    await app.db.query(sql, ["operator1", clock, detail]);
    await expect(app.db.query(sql, ["operator1", clock + 1, detail])).rejects.toThrow();
    await app.db.query(sql, ["operator2", clock, detail]);
  });
});

describe("聊天稽核：寫入失敗", () => {
  it.fails("稽核寫入失敗回 500 固定本文，沒有殘留、不含約束名", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    await app.db.exec("ALTER TABLE audit_events ADD CONSTRAINT t_no_chat CHECK (action <> 'chat.opened') NOT VALID");
    let res;
    try {
      res = await send(cookie, body(uid(), "chat.opened", uid()));
    } finally {
      await app.db.exec("ALTER TABLE audit_events DROP CONSTRAINT t_no_chat");
    }
    expect([res!.statusCode, res!.json()]).toEqual([500, { error: "伺服器錯誤" }]);
    expect(res!.body).not.toContain("t_no_chat");
    expect(res!.body).not.toContain("audit_events");
    expect(await chatRows()).toEqual([]);
  });
});
