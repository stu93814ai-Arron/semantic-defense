import { afterEach, describe, expect, it } from "vitest";
import argon2 from "argon2";
import { ADMIN_API_PATHS, AdminUserSchema } from "@semantic-defense/contracts";
import { bootWithPhase2 } from "./helpers/boot-fixtures.js";
import { closeAfterEach } from "./helpers/pending.js";
import { cookieHeader, login } from "./helpers/session.js";
import type { ControlApi } from "./helpers/app.js";

const USERS = ADMIN_API_PATHS.adminUsers;
const NEW_PASS = "new-pass-create-1";

let app: ControlApi;
closeAfterEach(() => app);
afterEach(() => undefined);

async function boot(): Promise<ControlApi> {
  app = await bootWithPhase2(Date.now);
  return app;
}

async function as(username: string, password: string): Promise<string> {
  const r = await login(app, { username, password });
  expect(r.status, r.bodyText).toBe(200);
  return r.cookie!;
}

function post(cookie: string | undefined, body: Record<string, string>) {
  return app.inject({
    method: "POST",
    url: USERS,
    headers: { ...(cookie ? cookieHeader(cookie) : {}), "content-type": "application/json" },
    payload: body,
  });
}

describe("POST /api/admin/users", () => {
  it("platform_admin 可新建值班帳號，密碼雜湊保存，回應不含密碼", async () => {
    await boot();
    const res = await post(await as("admin1", "pass-admin-1"), {
      username: "Ops-New", password: NEW_PASS, role: "operator",
    });
    expect(res.statusCode, res.body).toBe(201);
    const created = AdminUserSchema.parse(res.json());
    expect(created).toMatchObject({ username: "ops-new", role: "operator" });
    expect(res.body).not.toContain(NEW_PASS);
    expect(res.body).not.toMatch(/password_hash|argon2/i);
    const row = await app.db.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE username = $1", ["ops-new"],
    );
    const hash = row.rows[0]?.password_hash ?? "";
    expect(hash.startsWith("$argon2")).toBe(true);
    expect(hash).not.toContain(NEW_PASS);
    expect(await argon2.verify(hash, NEW_PASS)).toBe(true);
    const logged = await login(app, { username: "ops-new", password: NEW_PASS });
    expect(logged.status, logged.bodyText).toBe(200);
  });

  it("每次新建寫稽核，稽核不含密碼或雜湊", async () => {
    await boot();
    const res = await post(await as("admin1", "pass-admin-1"), {
      username: "owner-new", password: NEW_PASS, role: "app_owner",
    });
    expect(res.statusCode, res.body).toBe(201);
    const created = AdminUserSchema.parse(res.json());
    const audits = await app.db.query<{ action: string; actor: string; detail: Record<string, unknown> }>(
      "SELECT action, actor, detail FROM audit_events WHERE action = 'user.create' ORDER BY id",
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({
      action: "user.create",
      actor: "admin1",
      detail: { id: created.id, username: "owner-new", role: "app_owner" },
    });
    const dumped = JSON.stringify(audits.rows);
    expect(dumped).not.toContain(NEW_PASS);
    expect(dumped).not.toMatch(/password_hash|argon2/i);
  });

  it("重複帳號 409；system: 開頭與壞格式 400；皆不寫入", async () => {
    await boot();
    const cookie = await as("admin1", "pass-admin-1");
    expect((await post(cookie, { username: "operator1", password: NEW_PASS, role: "operator" })).statusCode).toBe(409);
    expect((await post(cookie, { username: "system:ops", password: NEW_PASS, role: "operator" })).statusCode).toBe(400);
    expect((await post(cookie, { username: "bad name", password: NEW_PASS, role: "operator" })).statusCode).toBe(400);
    const n = await app.db.query<{ n: string }>("SELECT count(*) AS n FROM users");
    expect(Number(n.rows[0]?.n)).toBe(4);
  });

  it("未登入 401；operator 與 app_owner 403", async () => {
    await boot();
    const body = { username: "ops-x", password: NEW_PASS, role: "operator" };
    expect((await post(undefined, body)).statusCode).toBe(401);
    expect((await post(await as("operator1", "pass-operator-1"), body)).statusCode).toBe(403);
    expect((await post(await as("owner1", "pass-owner-1"), body)).statusCode).toBe(403);
  });
});
