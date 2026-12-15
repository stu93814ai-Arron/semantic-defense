import { afterEach, describe, expect, it } from "vitest";
import { ADMIN_API_PATHS, AdminUserListSchema } from "@semantic-defense/contracts";
import { buildApp, seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { cookieHeader, login } from "./helpers/session.js";

/**
 * GET /api/admin/users（僅 platform_admin，只讀）。
 * 清單測試用 it.fails：路由目前固定回 { items: [] }。實作後改回 it。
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

afterEach(async () => {
  if (app) await app.close();
});

async function boot(): Promise<ControlApi> {
  app = await buildApp({ idleTimeoutMs: 60_000 });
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
  it.fails("admin1 讀到四個帳號，依 id 遞增，鍵只有 id、role、username", async () => {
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

describe("GET /api/versions 維持占位", () => {
  it("admin1 讀取仍回 { items: [] }", async () => {
    await boot();
    const res = await get(VERSIONS, await as("admin1", "pass-admin-1"));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ items: [] });
  });
});
