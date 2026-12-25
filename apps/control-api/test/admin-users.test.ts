import { afterEach, describe, expect, it } from "vitest";
import { ADMIN_API_PATHS, AdminUserListSchema } from "@semantic-defense/contracts";
import { buildApp, seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { bootWithPhase2 } from "./helpers/boot-fixtures.js";
import { closeAfterEach } from "./helpers/pending.js";
import { cookieHeader, login } from "./helpers/session.js";

/**
 * GET /api/admin/users（僅 platform_admin，只讀）。
 * 實作後 it.fails 已改回 it()。不回 password_hash。
 */

const USERS = ADMIN_API_PATHS.adminUsers;
const VERSIONS = "/api/versions";
const SECRETS = ["password_hash", "argon2", "$argon2", "pass-operator-1", "pass-owner-1", "pass-owner-2", "pass-admin-1"];
const ACCOUNTS = [
  { username: "operator1", role: "operator" },
  { username: "owner1", role: "app_owner" },
  { username: "owner2", role: "app_owner" },
  { username: "admin1", role: "platform_admin" },
] as const;

let app: ControlApi;
const lines: string[] = [];

closeAfterEach(() => app);
afterEach(() => { lines.length = 0; });

async function boot(captureLog = false): Promise<ControlApi> {
  if (!captureLog) {
    app = await bootWithPhase2(Date.now);
    return app;
  }
  app = await buildApp({
    idleTimeoutMs: 60_000,
    logger: { level: "info" as const, stream: { write: (line: string) => { lines.push(line); } } },
  });
  await seedPhase2Fixtures(app);
  return app;
}

async function as(username: string, password: string): Promise<string> {
  const r = await login(app, { username, password });
  expect(r.status, r.bodyText).toBe(200);
  return r.cookie!;
}

function get(url: string, cookie?: string) {
  return app.inject({ method: "GET", url, headers: cookie ? cookieHeader(cookie) : {} });
}

describe("GET /api/admin/users", () => {
  it("admin1 讀到四個帳號，依 id 遞增，鍵只有 id、role、username", async () => {
    await boot();
    const res = await get(USERS, await as("admin1", "pass-admin-1"));
    expect(res.statusCode, res.body).toBe(200);
    const body = AdminUserListSchema.parse(res.json());
    expect(body.items.map((row) => ({ username: row.username, role: row.role }))).toEqual([...ACCOUNTS]);
    let prev = 0;
    for (const row of body.items) {
      expect(row.id).toBeGreaterThan(prev);
      prev = row.id;
      expect(Object.keys(row).sort()).toEqual(["id", "role", "username"]);
    }
  });

  it("回應不含 password_hash、argon2、測試密碼或 session id", async () => {
    await boot();
    const logged = await login(app, { username: "admin1", password: "pass-admin-1" });
    expect(logged.status, logged.bodyText).toBe(200);
    const sid = logged.cookie!.slice("sd_session=".length);
    expect(sid.length).toBeGreaterThan(0);
    const res = await get(USERS, logged.cookie);
    expect(res.statusCode, res.body).toBe(200);
    for (const secret of [...SECRETS, sid]) expect(res.body, secret).not.toContain(secret);
    const body = res.json() as { items: Record<string, unknown>[] };
    for (const item of body.items) expect(Object.keys(item)).not.toContain("password_hash");
  });

  it("未登入 401；operator1 與 owner1 403", async () => {
    await boot();
    expect((await get(USERS)).statusCode).toBe(401);
    expect((await get(USERS, await as("operator1", "pass-operator-1"))).statusCode).toBe(403);
    expect((await get(USERS, await as("owner1", "pass-owner-1"))).statusCode).toBe(403);
  });
});

describe("GET /api/admin/users W1d-1 殘留 Low", () => {
  const LEAK_ROLE = "role-leak-w1d1-9f3c";

  it("DB 無效 role 導致契約失敗時回固定 500，本文與 log 都不含該無效值", async () => {
    await boot(true);
    const cons = await app.db.query<{ conname: string }>(
      "SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%role%'",
    );
    const name = cons.rows[0]?.conname;
    if (!name) throw new Error("missing users role check");
    await app.db.exec(`ALTER TABLE users DROP CONSTRAINT ${name}`);
    await app.db.query("UPDATE users SET role = $1 WHERE username = 'operator1'", [LEAK_ROLE]);
    const res = await get(USERS, await as("admin1", "pass-admin-1"));
    expect(res.statusCode, res.body).toBe(500);
    expect(res.json()).toEqual({ error: "伺服器錯誤" });
    expect(res.body).not.toContain(LEAK_ROLE);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(LEAK_ROLE);
  });

  it("ORDER BY id：後插入的較小 id 仍排在前面", async () => {
    await boot();
    const hash = await app.db.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE username = 'admin1'",
    );
    const passwordHash = hash.rows[0]?.password_hash;
    if (!passwordHash) throw new Error("missing hash");
    await app.db.query(
      "INSERT INTO users (id, username, password_hash, role) VALUES (100, 'zeta-user', $1, 'operator'), (50, 'alpha-user', $1, 'operator')",
      [passwordHash],
    );
    const res = await get(USERS, await as("admin1", "pass-admin-1"));
    expect(res.statusCode, res.body).toBe(200);
    const ids = AdminUserListSchema.parse(res.json()).items.map((row) => row.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(ids.indexOf(50)).toBeLessThan(ids.indexOf(100));
  });
});

describe("GET /api/versions 維持占位", () => {
  it("admin1 讀取仍回 { items: [] }", async () => {
    await boot();
    const res = await get(VERSIONS, await as("admin1", "pass-admin-1"));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ items: [] });
  });
});
