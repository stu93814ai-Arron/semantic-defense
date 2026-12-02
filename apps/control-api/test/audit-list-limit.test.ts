import { afterEach, describe, expect, it } from "vitest";
import type { ControlApi } from "./helpers/app.js";
import { bootWithPhase2, requireLoginCookie } from "./helpers/boot-fixtures.js";
import { cookieHeader } from "./helpers/session.js";

/**
 * GET /api/audit 筆數上限（總召 12/2 14:02 裁示：完整分頁留到第 9 階段）。
 * 省略 limit 預設 200；大於 1000 夾到 1000；小於 1 夾到 1。
 * 非十進位整數字串回 400。最新＝id 倒序取 N+1，SQL LIMIT；回應仍依 id 升序。
 * 截斷只放標頭，body 維持 { items }。實作後 it.fails 已改回 it()。
 */

const NOW = Date.parse("2026-12-02T06:02:00Z");
const BAD = { error: "請求格式錯誤" };
const ITEM_KEYS = ["action", "actor", "at", "detail", "sensor_id"];

const INVALID_URLS = [
  "/api/audit?limit=abc",
  "/api/audit?limit=1.5",
  "/api/audit?limit=",
  "/api/audit?limit",
  "/api/audit?limit=1&limit=2",
  "/api/audit?limit=2&limit=2",
  "/api/audit?foo=1&limit=1&limit=2",
  "/api/audit?limit=+10",
  "/api/audit?limit=%2B10",
  "/api/audit?limit=1e2",
  "/api/audit?limit=1.0",
  "/api/audit?limit=%20",
  "/api/audit?limit=3%20",
  "/api/audit?limit=%",
  "/api/audit?limit=1%2E5",
  "/api/audit?limit=--1",
];

let app: ControlApi | undefined;

afterEach(async () => {
  if (!app) return;
  await app.db.exec("TRUNCATE TABLE audit_events RESTART IDENTITY");
  await app.close();
  app = undefined;
});

async function boot(): Promise<void> {
  app = await bootWithPhase2(() => NOW);
}

async function adminCookie(): Promise<string> {
  return requireLoginCookie(app!, "admin1", "pass-admin-1");
}

async function insertAudits(n: number): Promise<void> {
  await app!.db.query(
    `INSERT INTO audit_events (action, actor, sensor_id, at, detail)
     SELECT 'probe', 'admin1', NULL, g, jsonb_build_object('n', g)
     FROM generate_series(1, $1::int) AS g`,
    [n],
  );
}

async function auditCount(): Promise<number> {
  const r = await app!.db.query<{ n: string }>("SELECT count(*)::text AS n FROM audit_events");
  return Number(r.rows[0]!.n);
}

type QueryCall = { sql: string; params: unknown[] | undefined };

function watchQueries(): QueryCall[] {
  const calls: QueryCall[] = [];
  const db = app!.db;
  const orig = db.query.bind(db);
  db.query = async <T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> => {
    calls.push({ sql, params });
    return orig<T>(sql, params);
  };
  return calls;
}

type Item = {
  action: string; actor: string; sensor_id: string | null; at: number; detail: Record<string, unknown>;
};

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

async function getAudit(url: string, cookie?: string) {
  return app!.inject({ method: "GET", url, headers: cookie ? cookieHeader(cookie) : {} });
}

function expectSqlLimit(sql: string, params: unknown[] | undefined, nPlusOne: number, url: string): void {
  expect(sql, url).toContain("ORDER BY id DESC");
  expect(sql, url).toContain("LIMIT $1");
  expect(sql, url).not.toMatch(/LIMIT\s+\d/);
  expect(sql.trimEnd().endsWith("ORDER BY id"), url).toBe(true);
  expect(params, url).toEqual([nPlusOne]);
}

async function expectPage(
  cookie: string,
  calls: QueryCall[],
  url: string,
  want: { at: number[]; truncated: "true" | "false"; limit: string; sql: number },
): Promise<void> {
  const before = calls.length;
  const res = await getAudit(url, cookie);
  expect(res.statusCode, url).toBe(200);
  const body = res.json() as { items: Item[] };
  expect(Object.keys(body).sort(), url).toEqual(["items"]);
  expect(body.items.map((row) => row.at), url).toEqual(want.at);
  expect(res.headers["x-audit-truncated"], url).toBe(want.truncated);
  expect(res.headers["x-audit-limit"], url).toBe(want.limit);
  const added = calls.slice(before).filter((c) => c.sql.includes("FROM audit_events"));
  expect(added, url).toHaveLength(1);
  expectSqlLimit(added[0]!.sql, added[0]!.params, want.sql, url);
}

describe("GET /api/audit 筆數上限：權限與預設", () => {
  it("權限與角色不變：匿名 401、operator 403，非法 limit 也不改成 400", async () => {
    await boot();
    expect((await getAudit("/api/audit?limit=1")).statusCode).toBe(401);
    expect((await getAudit("/api/audit?limit=abc")).statusCode).toBe(401);
    const op = await requireLoginCookie(app!, "operator1", "pass-operator-1");
    expect((await getAudit("/api/audit?limit=1", op)).statusCode).toBe(403);
    expect((await getAudit("/api/audit?limit=abc", op)).statusCode).toBe(403);
  });

  // 實作後 it.fails 已改回 it()。省略 limit 取最新 200 筆，並標出有沒有截斷。
  it("省略 limit 預設 200；超過就留最新 200 筆並標 truncated", async () => {
    await boot();
    const cookie = await adminCookie();
    await insertAudits(201);
    const calls = watchQueries();
    await expectPage(cookie, calls, "/api/audit", {
      at: range(2, 201), truncated: "true", limit: "200", sql: 201,
    });
    await expectPage(cookie, calls, "/api/audit?", {
      at: range(2, 201), truncated: "true", limit: "200", sql: 201,
    });
    await expectPage(cookie, calls, "/api/audit?foo=1", {
      at: range(2, 201), truncated: "true", limit: "200", sql: 201,
    });
    await expectPage(cookie, calls, "/api/audit?limit=0200", {
      at: range(2, 201), truncated: "true", limit: "200", sql: 201,
    });
    await expectPage(cookie, calls, "/api/audit?limit=1000", {
      at: range(1, 201), truncated: "false", limit: "1000", sql: 1001,
    });
    const body = (await getAudit("/api/audit", cookie)).json() as { items: Item[] };
    expect(Object.keys(body.items[0]!).sort()).toEqual(ITEM_KEYS);
    expect(body.items[0]).toEqual({
      action: "probe", actor: "admin1", sensor_id: null, at: 2, detail: { n: 2 },
    });
    expect(await auditCount()).toBe(201);
  });

  // 實作後 it.fails 已改回 it()。大於 1000 夾到 1000；剛好 1000 不再往下夾。
  it("大於 1000 夾到 1000，剛好 1000 不再往下夾", async () => {
    await boot();
    const cookie = await adminCookie();
    await insertAudits(1001);
    const calls = watchQueries();
    const capped = { at: range(2, 1001), truncated: "true" as const, limit: "1000", sql: 1001 };
    await expectPage(cookie, calls, "/api/audit?limit=1001", capped);
    await expectPage(cookie, calls, "/api/audit?limit=99999", capped);
    await expectPage(cookie, calls, "/api/audit?limit=0001001", capped);
    await expectPage(cookie, calls, "/api/audit?limit=99999999999999999999", capped);
    await expectPage(cookie, calls, "/api/audit?limit=1000", capped);
    await expectPage(cookie, calls, "/api/audit?limit=999", {
      at: range(3, 1001), truncated: "true", limit: "999", sql: 1000,
    });
  });
});

describe("GET /api/audit 筆數上限：夾值、非法值與截斷", () => {
  // 實作後 it.fails 已改回 it()。0 與負數夾到 1，回最新一筆。
  it("0 與負數夾到 1，回最新一筆且 truncated", async () => {
    await boot();
    const cookie = await adminCookie();
    await insertAudits(3);
    const calls = watchQueries();
    const one = { at: [3], truncated: "true" as const, limit: "1", sql: 2 };
    await expectPage(cookie, calls, "/api/audit?limit=0", one);
    await expectPage(cookie, calls, "/api/audit?limit=00", one);
    await expectPage(cookie, calls, "/api/audit?limit=-4", one);
    await expectPage(cookie, calls, "/api/audit?limit=-0", one);
    await expectPage(cookie, calls, "/api/audit?limit=-01", one);
  });

  // 實作後 it.fails 已改回 it()。非整數字串、空字串與重複參數回請求格式錯誤。
  it("不是十進位整數字串（含空字串與重複參數）回 400，沿用請求格式錯誤", async () => {
    await boot();
    const cookie = await adminCookie();
    const calls = watchQueries();
    for (const url of INVALID_URLS) {
      const res = await getAudit(url, cookie);
      expect(res.statusCode, url).toBe(400);
      expect(res.json(), url).toEqual(BAD);
      expect(res.headers["x-audit-truncated"], url).toBeUndefined();
      expect(res.headers["x-audit-limit"], url).toBeUndefined();
      expect(res.body, url).not.toContain("audit_events");
    }
    expect(calls.filter((c) => c.sql.includes("FROM audit_events"))).toEqual([]);
    expect(await auditCount()).toBe(0);
  });

  // 實作後 it.fails 已改回 it()。筆數剛好等於 N 時 truncated 為 false，仍依 id 升序。
  it("筆數剛好等於 N 時 truncated 為 false，排序仍依 id 升序", async () => {
    await boot();
    const cookie = await adminCookie();
    await insertAudits(3);
    const calls = watchQueries();
    await expectPage(cookie, calls, "/api/audit?limit=3", {
      at: [1, 2, 3], truncated: "false", limit: "3", sql: 4,
    });
  });

  // 實作後 it.fails 已改回 it()。多 1 筆時 truncated 為 true，回最新 N 筆並依 id 升序。
  it("多 1 筆時 truncated 為 true，回傳最新 N 筆且順序與現在的 id 升序一致", async () => {
    await boot();
    const cookie = await adminCookie();
    await insertAudits(4);
    const calls = watchQueries();
    await expectPage(cookie, calls, "/api/audit?limit=3&extra=1", {
      at: [2, 3, 4], truncated: "true", limit: "3", sql: 4,
    });
  });
});

describe("GET /api/audit 百分號編碼", () => {
  // 行為保全：URLSearchParams 不丟例外。%zz 留給 isDecimalInteger；%35 是字元 5。
  it("limit=%zz 回 400，limit=%35 等於 5", async () => {
    await boot();
    const cookie = await adminCookie();
    await insertAudits(6);
    const bad = await getAudit("/api/audit?limit=%zz", cookie);
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual(BAD);
    expect(bad.headers["x-audit-truncated"]).toBeUndefined();
    expect(bad.headers["x-audit-limit"]).toBeUndefined();
    const calls = watchQueries();
    await expectPage(cookie, calls, "/api/audit?limit=%35", {
      at: [2, 3, 4, 5, 6], truncated: "true", limit: "5", sql: 6,
    });
  });
});
