import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_API_PATHS } from "@semantic-defense/contracts";
import { insertUser } from "../src/users.js";
import { hashSeedPassword } from "../test-support/seed-password-hash.js";
import { buildApp, seedPhase2Fixtures, type BuildAppOptions, type ControlApi } from "./helpers/app.js";
import { requireDatabaseUrl } from "./helpers/pg.js";
import { requireLoginCookie } from "./helpers/boot-fixtures.js";

/**
 * POST /api/chat/audit（總召 12/2 14:00 裁示：每分鐘 60、每對話每小時 600、source client_report）。
 * 每個時間窗第一筆 429 才寫稽核（總召 12/2 14:02）。實作後 it.fails 已改回 it()。
 * 不使用 TEST_ONLY_RED_OK。併發用閘門與鎖等待，不睡牆鐘。
 * classid 須與 chat-audit.ts 的鎖常數相同。
 * 同一 actor、同一內容、同一 clientRequestId 併發只留一筆：一個 201、一個 200 replay。
 */

const PATH = "/api/chat/audit";
const CLOCK0 = 1_800_000_000_000;
const DAY = 86_400_000;
const HOST = "admin.example.test";
const MISMATCH = { error: "重複的請求內容不一致" };
const MISSING = { error: "查無案件" };
const CONFLICT = { error: "對話狀態不允許此動作" };
const RATE = { error: "請求過於頻繁，請稍後再試" };
const REFUSE_GATE = "聊天稽核測試閘門只能在 NODE_ENV=test 使用，拒絕啟動";
const CHAT_ACTOR_LOCK = 872_364_216;
const CHAT_CONV_LOCK = 872_364_217;

type AuditRow = {
  action: string; actor: string; sensor_id: string | null; at: string; detail: Record<string, unknown>;
};
type ChatCtx = { conversationId: string; action: string; actor: string };
type Hit = { ctx: ChatCtx; release: () => void };
type GateOpts = { beforeLock?: (ctx: ChatCtx) => Promise<void>; afterLock?: (ctx: ChatCtx) => Promise<void> };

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

function topic<T>() {
  const items: T[] = [];
  const waiting: Array<(value: T) => void> = [];
  return {
    push(value: T): void {
      const next = waiting.shift();
      if (next) next(value);
      else items.push(value);
    },
    take(): Promise<T> {
      const ready = items.shift();
      if (ready !== undefined) return Promise.resolve(ready);
      return new Promise<T>((resolve) => { waiting.push(resolve); });
    },
  };
}

function createCtl() {
  let pass = true;
  const before = topic<Hit>();
  const after = topic<Hit>();
  const openers: Array<() => void> = [];
  const hold = (bus: { push(value: Hit): void }) => async (ctx: ChatCtx): Promise<void> => {
    if (pass) return;
    let release = (): void => {};
    const done = new Promise<void>((resolve) => { release = () => resolve(); });
    openers.push(release);
    bus.push({ ctx, release });
    await done;
  };
  return {
    gate: { beforeLock: hold(before), afterLock: hold(after) } satisfies GateOpts,
    arm(): void { pass = false; },
    releaseAll(): void { pass = true; for (const open of openers) open(); },
    nextBefore: (): Promise<Hit> => before.take(),
    nextAfter: (): Promise<Hit> => after.take(),
  };
}

async function boot(gate?: GateOpts, seed = true): Promise<ControlApi> {
  const created = await buildApp({
    idleTimeoutMs: 7 * DAY, databaseUrl: requireDatabaseUrl(), now: () => clock,
    ...(gate ? { chatAuditGate: gate } : {}),
  } as BuildAppOptions);
  if (seed) await seedPhase2Fixtures(created);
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

async function seedChat(actor: string, conversationId: string | null, n: number): Promise<void> {
  await app!.db.query(
    `INSERT INTO audit_events (action, actor, sensor_id, at, detail)
     SELECT 'chat.opened', $1, NULL, $2, jsonb_build_object(
       'conversation_id', COALESCE($3::text, gen_random_uuid()::text),
       'case_id', NULL, 'client_request_id', gen_random_uuid()::text, 'source', 'client_report')
     FROM generate_series(1, $4::int)`,
    [actor, clock, conversationId, n],
  );
}

/** 等 advisory lock 出現等待者。setImmediate 只讓出事件圈，不睡固定時間。 */
async function waitLockWaiter(classid: number): Promise<void> {
  for (;;) {
    const r = await app!.db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = $1 AND NOT granted",
      [classid],
    );
    if (Number(r.rows[0]?.n) > 0) return;
    await new Promise<void>((resolve) => { setImmediate(resolve); });
  }
}

/**
 * 只看本測試庫裡尚未授予的 actor advisory lock。
 * 另一個請求若已到 afterLock（沒有這把鎖），呼叫端設 stop.on，輪詢就此結束。
 */
async function actorLockWaitingHere(stop: { on: boolean }): Promise<boolean> {
  while (!stop.on) {
    let rows: unknown[];
    try {
      const found = await app!.db.query(
        `SELECT 1 AS ok FROM pg_locks
         WHERE locktype = 'advisory' AND classid = $1 AND NOT granted
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
         LIMIT 1`,
        [CHAT_ACTOR_LOCK],
      );
      rows = found.rows;
    } catch (err) {
      if (stop.on) return false;
      throw err;
    }
    if (rows.length > 0) return true;
    await new Promise<void>((resolve) => { setImmediate(resolve); });
  }
  return false;
}

/** 回應裡 replay 以外的欄位（含稽核 id、時間戳，若有）。 */
function withoutReplay(value: unknown): Record<string, unknown> {
  const entries = Object.entries((value ?? {}) as Record<string, unknown>).filter(([key]) => key !== "replay");
  return Object.fromEntries(entries);
}

async function operator2(): Promise<string> {
  await insertUser(app!.db, { username: "operator2", password_hash: await hashSeedPassword("pass-operator-2"), role: "operator" });
  return requireLoginCookie(app!, "operator2", "pass-operator-2");
}

describe("聊天稽核：寫入內容", () => {
  it("operator 成功 201；稽核只有動作、actor、空 sensor、時間與四個 detail 欄", async () => {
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
  it("匿名 401、app_owner 403；platform_admin 通過角色檢查；來源不符先於格式；格式先於查無案件；都不寫稽核", async () => {
    app = await boot();
    const anon = await send(undefined, body(uid(), "chat.opened", uid()));
    expect([anon.statusCode, anon.json()]).toEqual([401, { error: "未登入" }]);
    const owner = await requireLoginCookie(app, "owner1", "pass-owner-1");
    const admin = await requireLoginCookie(app, "admin1", "pass-admin-1");
    const op = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const ownerRes = await send(owner, { nope: 1 }, { host: HOST, origin: "https://evil.example" });
    const adminRes = await send(admin, body(uid(), "chat.opened", uid(), uid()));
    expect([ownerRes.statusCode, ownerRes.json()]).toEqual([403, { error: "權限不足" }]);
    expect([adminRes.statusCode, adminRes.json()]).toEqual([404, MISSING]);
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
  it("非 JSON 為 415 且與既有路由相同本文；超過 1 KiB 為 413；剛好 1 KiB 仍進格式檢查", async () => {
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
  it("同 actor 同 clientRequestId：內容相同 200 replay，不同 409；別的 actor 可再用", async () => {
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

  it("部分唯一索引擋下同一 actor 與 client_request_id，別的 actor 不受影響", async () => {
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
  it("稽核寫入失敗回 500 固定本文，沒有殘留、不含約束名", async () => {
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

describe("聊天稽核：狀態機", () => {
  it("未開不能送或關；開過才能送與關；關閉後與別的 actor 都 409 且不洩露是誰", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const other = await operator2();
    const conversationId = uid();
    const early = await send(cookie, body(conversationId, "chat.message_sent", uid()));
    expect([early.statusCode, early.json()]).toEqual([409, CONFLICT]);
    expect((await send(cookie, body(conversationId, "chat.closed", uid()))).statusCode).toBe(409);
    expect(await chatRows()).toEqual([]);
    expect((await send(cookie, body(conversationId, "chat.opened", uid()))).statusCode).toBe(201);
    expect((await send(cookie, body(conversationId, "chat.message_sent", uid()))).statusCode).toBe(201);
    expect((await send(cookie, body(conversationId, "chat.message_sent", uid()))).statusCode).toBe(201);
    const foreign = await send(other, body(conversationId, "chat.message_sent", uid()));
    expect([foreign.statusCode, foreign.json()]).toEqual([409, CONFLICT]);
    expect(JSON.stringify(foreign.json())).not.toContain("operator1");
    expect((await send(other, body(conversationId, "chat.opened", uid()))).statusCode).toBe(409);
    expect((await send(cookie, body(conversationId, "chat.closed", uid()))).statusCode).toBe(201);
    expect((await send(cookie, body(conversationId, "chat.message_sent", uid()))).statusCode).toBe(409);
    expect((await send(cookie, body(conversationId, "chat.closed", uid()))).statusCode).toBe(409);
    expect((await send(cookie, body(conversationId, "chat.opened", uid()))).statusCode).toBe(409);
    expect((await send(cookie, body(uid(), "chat.opened", uid()))).statusCode).toBe(201);
    expect((await chatRows()).map((row) => row.action)).toEqual([
      "chat.opened", "chat.message_sent", "chat.message_sent", "chat.closed", "chat.opened",
    ]);
  });
});

describe("聊天稽核：同一對話重複 opened（總召 12/14 13:35）", () => {
  it("三次送出各先 opened 再 message_sent：只寫一筆 chat.opened 與三筆 message_sent，第二次與第三次 opened 為 200 replay", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const conversationId = uid();
    const openRequestId = uid();
    const opened = body(conversationId, "chat.opened", openRequestId);
    for (const replay of [false, true, true]) {
      const again = await send(cookie, opened);
      expect([again.statusCode, again.json()]).toEqual([replay ? 200 : 201, { accepted: true, replay }]);
      const sent = await send(cookie, body(conversationId, "chat.message_sent", uid()));
      expect([sent.statusCode, sent.json()]).toEqual([201, { accepted: true, replay: false }]);
    }
    expect((await chatRows()).map((row) => row.action)).toEqual([
      "chat.opened", "chat.message_sent", "chat.message_sent", "chat.message_sent",
    ]);
  });
});

describe("聊天稽核：速率", () => {
  it("每 actor 每分鐘 60；併發的第一批 429 只寫一筆；重開 app 仍不寫；滿一分鐘後恢復", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    await seedChat("operator1", null, 59);
    const keep = body(uid(), "chat.opened", uid());
    expect((await send(cookie, keep)).statusCode).toBe(201);
    const replay = await send(cookie, keep);
    expect([replay.statusCode, replay.json()]).toEqual([200, { accepted: true, replay: true }]);
    const pair = await Promise.all([
      send(cookie, body(uid(), "chat.opened", uid())),
      send(cookie, body(uid(), "chat.opened", uid())),
    ]);
    expect(pair.map((r) => r.statusCode).sort()).toEqual([429, 429]);
    expect(pair[0]!.json()).toEqual(RATE);
    const limited = () => chatRows().then((rows) => rows.filter((row) => row.action === "chat.rate_limited"));
    const first = await limited();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      actor: "operator1", sensor_id: null, detail: { source: "client_report", reason: "actor_minute" },
    });
    expect(JSON.stringify(first[0]!.detail)).not.toContain("203.0.113");
    expect((await send(cookie, body(uid(), "chat.opened", uid()))).statusCode).toBe(429);
    expect(await limited()).toHaveLength(1);
    const saved = cookie;
    await app.close();
    app = undefined;
    app = await boot(undefined, false);
    expect((await send(saved, body(uid(), "chat.opened", uid()))).statusCode).toBe(429);
    expect(await limited()).toHaveLength(1);
    clock += 60_000;
    expect((await send(saved, body(uid(), "chat.opened", uid()))).statusCode).toBe(201);
  });

  it("同一對話每小時 600，超過回 429，該 actor 這個小時只寫一筆 conversation_hour", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const conversationId = uid();
    await seedChat("operator9", conversationId, 600);
    const first = await send(cookie, body(conversationId, "chat.message_sent", uid()));
    const second = await send(cookie, body(conversationId, "chat.message_sent", uid()));
    expect([first.statusCode, first.json()]).toEqual([429, RATE]);
    expect(second.statusCode).toBe(429);
    const limited = (await chatRows()).filter((row) => row.action === "chat.rate_limited");
    expect(limited).toHaveLength(1);
    expect(limited[0]!.detail.reason).toBe("conversation_hour");
    expect(limited[0]!.actor).toBe("operator1");
  });
});

describe("聊天稽核：併發 opened", () => {
  it("兩個 actor 同時 opened：只有先離開臨界區的成功，另一個 409 且不洩露是誰", async () => {
    const ctl = createCtl();
    app = await boot(ctl.gate);
    const pending: Array<Promise<unknown>> = [];
    try {
      const a = await requireLoginCookie(app, "operator1", "pass-operator-1");
      const b = await operator2();
      ctl.arm();
      const conversationId = uid();
      const firstHit = ctl.nextBefore();
      const ra = send(a, body(conversationId, "chat.opened", uid()));
      const rb = send(b, body(conversationId, "chat.opened", uid()));
      pending.push(ra, rb);
      const raced = await Promise.race([firstHit.then(() => "gated" as const), ra.then(() => "done" as const)]);
      expect(raced).toBe("gated");
      const winner = await firstHit;
      const loser = await ctl.nextBefore();
      winner.release();
      const held = await ctl.nextAfter();
      expect(held.ctx.actor).toBe(winner.ctx.actor);
      loser.release();
      await waitLockWaiter(CHAT_CONV_LOCK);
      held.release();
      (await ctl.nextAfter()).release();
      const results = await Promise.all([ra, rb]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      const denied = results.find((r) => r.statusCode === 409);
      expect(denied?.json()).toEqual(CONFLICT);
      expect(JSON.stringify(denied?.json())).not.toContain("operator");
      const rows = await chatRows();
      expect(rows.map((row) => row.action)).toEqual(["chat.opened"]);
      expect(rows[0]!.actor).toBe(winner.ctx.actor);
    } finally {
      ctl.releaseAll();
      await Promise.allSettled(pending);
    }
  });
});

describe("聊天稽核：併發關閉", () => {
  it("closed 與 message_sent 併發：先提交 closed 之後不會留下 message_sent", async () => {
    const ctl = createCtl();
    app = await boot(ctl.gate);
    const pending: Array<Promise<unknown>> = [];
    try {
      const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
      const conversationId = uid();
      expect((await send(cookie, body(conversationId, "chat.opened", uid()))).statusCode).toBe(201);
      ctl.arm();
      const rClose = send(cookie, body(conversationId, "chat.closed", uid()));
      const rMsg = send(cookie, body(conversationId, "chat.message_sent", uid()));
      pending.push(rClose, rMsg);
      const hitsPromise = Promise.all([ctl.nextBefore(), ctl.nextBefore()]);
      const raced = await Promise.race([
        hitsPromise.then(() => "gated" as const),
        Promise.race([rClose, rMsg]).then(() => "done" as const),
      ]);
      expect(raced).toBe("gated");
      const hits = await hitsPromise;
      const closeHit = hits.find((hit) => hit.ctx.action === "chat.closed");
      const msgHit = hits.find((hit) => hit.ctx.action === "chat.message_sent");
      expect(closeHit && msgHit).toBeTruthy();
      closeHit!.release();
      const held = await ctl.nextAfter();
      expect(held.ctx.action).toBe("chat.closed");
      msgHit!.release();
      await waitLockWaiter(CHAT_ACTOR_LOCK);
      held.release();
      const msgHeld = await ctl.nextAfter();
      expect(msgHeld.ctx.action).toBe("chat.message_sent");
      msgHeld.release();
      expect((await rClose).statusCode).toBe(201);
      expect((await rMsg).statusCode).toBe(409);
      expect((await chatRows()).map((row) => row.action)).toEqual(["chat.opened", "chat.closed"]);
    } finally {
      ctl.releaseAll();
      await Promise.allSettled(pending);
    }
  });
});

describe("聊天稽核：同請求併發", () => {
  it("同一 actor、同一內容、同一 clientRequestId：只寫一筆，201 與 200 replay 都接受且指向該列", async () => {
    const ctl = createCtl();
    app = await boot(ctl.gate);
    const pending: Array<Promise<unknown>> = [];
    const stop = { on: false };
    try {
      const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
      const conversationId = uid();
      const clientRequestId = uid();
      const payload = body(conversationId, "chat.opened", clientRequestId);
      ctl.arm();
      const ra = send(cookie, payload);
      const rb = send(cookie, payload);
      pending.push(ra, rb);
      const before = Promise.all([ctl.nextBefore(), ctl.nextBefore()]);
      const raced = await Promise.race([
        before.then(() => "gated" as const),
        Promise.race([ra, rb]).then(() => "done" as const),
      ]);
      expect(raced).toBe("gated");
      const [first, second] = await before;
      expect(first.ctx).toEqual({ conversationId, action: "chat.opened", actor: "operator1" });
      expect(second.ctx).toEqual(first.ctx);
      first.release();
      const held = await ctl.nextAfter();
      expect(held.ctx).toEqual(first.ctx);
      second.release();
      // 第二個進了臨界區才放行第一個：有鎖就等 advisory，沒鎖則停在 afterLock。不睡牆鐘。
      const secondAfter = ctl.nextAfter();
      await Promise.race([actorLockWaitingHere(stop), secondAfter]);
      stop.on = true;
      held.release();
      (await secondAfter).release();
      const results = await Promise.all([ra, rb]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
      const created = results.find((r) => r.statusCode === 201);
      const replayed = results.find((r) => r.statusCode === 200);
      expect(created?.json()).toEqual({ accepted: true, replay: false });
      expect(replayed?.json()).toEqual({ accepted: true, replay: true });
      expect(withoutReplay(created?.json())).toEqual(withoutReplay(replayed?.json()));
      const rows = await chatRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: "chat.opened", actor: "operator1",
        detail: {
          conversation_id: conversationId,
          case_id: null,
          client_request_id: clientRequestId,
          source: "client_report",
        },
      });
    } finally {
      stop.on = true;
      ctl.releaseAll();
      await Promise.allSettled(pending);
    }
  });
});

describe("聊天稽核：UUID 大小寫", () => {
  it("別的 actor 用大寫 conversationId：opened 與 message_sent 都 409，而且不寫稽核", async () => {
    app = await boot();
    const owner = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const other = await operator2();
    const conversationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const upper = conversationId.toUpperCase();
    expect((await send(owner, body(conversationId, "chat.opened", uid()))).statusCode).toBe(201);
    const opened = await send(other, body(upper, "chat.opened", uid()));
    const sent = await send(other, body(upper, "chat.message_sent", uid()));
    expect([opened.statusCode, opened.json()]).toEqual([409, CONFLICT]);
    expect([sent.statusCode, sent.json()]).toEqual([409, CONFLICT]);
    expect((await chatRows()).map((row) => row.action)).toEqual(["chat.opened"]);
    expect((await chatRows())[0]!.detail.conversation_id).toBe(conversationId);
  });

  it("同一 actor 用大寫 clientRequestId 重送是 replay；大寫 caseId 寫成小寫", async () => {
    app = await boot();
    const cookie = await requireLoginCookie(app, "operator1", "pass-operator-1");
    const conversationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const clientRequestId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const caseId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await app.db.query(
      `INSERT INTO blacklist_cases (case_id, ip, state, max_confidence, hit_count, created_at, expires_at, last_hit_at)
       VALUES ($1, '203.0.113.10', 'open', 0.5, 1, $2, $3, $2)`,
      [caseId, clock, clock + DAY],
    );
    const opened = await send(cookie, body(conversationId, "chat.opened", clientRequestId, caseId.toUpperCase()));
    expect(opened.statusCode).toBe(201);
    const replay = await send(cookie, body(
      conversationId, "chat.opened", clientRequestId.toUpperCase(), caseId.toUpperCase(),
    ));
    expect([replay.statusCode, replay.json()]).toEqual([200, { accepted: true, replay: true }]);
    const rows = await chatRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail.case_id).toBe(caseId);
    expect(rows[0]!.detail.client_request_id).toBe(clientRequestId);
    expect(rows[0]!.detail.conversation_id).toBe(conversationId);
  });
});

describe("聊天稽核：測試閘門", () => {
  it("生產環境拒絕聊天稽核測試閘門", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const result = await buildApp({
      databaseUrl: requireDatabaseUrl(),
      chatAuditGate: { beforeLock: async () => {} },
    } as BuildAppOptions).then(async (started) => {
      await started.close();
      return "started";
    }, (err: unknown) => (err instanceof Error ? err.message : String(err)));
    expect(result).toBe(REFUSE_GATE);
  });
});
