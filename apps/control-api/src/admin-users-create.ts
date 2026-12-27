import argon2 from "argon2";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  ADMIN_API_PATHS, AdminUserCreateSchema, AdminUserSchema, type AdminUser, type AdminUserCreate,
} from "@semantic-defense/contracts";
import type { Db } from "./db.js";
import { writeAudit } from "./audit.js";
import type { Role } from "./auth.js";
import { assertCreatableUsername, insertUser, normalizeUsername } from "./users.js";

const ADMIN: Role[] = ["platform_admin"];

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

function usernameReject(username: string): string | undefined {
  try {
    assertCreatableUsername(username);
    return undefined;
  } catch (err) {
    if (err instanceof Error && err.message === "reserved username") return "不可使用 system: 開頭的帳號";
    return "帳號格式不符";
  }
}

async function persistUser(
  db: Db,
  body: AdminUserCreate,
  actor: string,
  at: number,
): Promise<AdminUser> {
  const passwordHash = await argon2.hash(body.password);
  const username = normalizeUsername(body.username);
  return db.tx(async (q) => {
    const id = await insertUser(q, { username, password_hash: passwordHash, role: body.role });
    await writeAudit(q, {
      action: "user.create",
      actor,
      sensor_id: null,
      at,
      detail: { id, username, role: body.role },
    });
    return { id, username, role: body.role };
  });
}

async function createUser(
  db: Db,
  now: () => number,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const parsed = AdminUserCreateSchema.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send({ error: "請求格式錯誤" });
  const rejected = usernameReject(parsed.data.username);
  if (rejected) return reply.code(400).send({ error: rejected });
  try {
    const created = await persistUser(db, parsed.data, req.user!.username, now());
    const out = AdminUserSchema.safeParse(created);
    if (!out.success) return reply.code(500).send({ error: "伺服器錯誤" });
    return reply.code(201).send(out.data);
  } catch (err) {
    if (isUniqueViolation(err)) return reply.code(409).send({ error: "帳號已存在" });
    throw err;
  }
}

/** POST /api/admin/users：僅 platform_admin 可新建；密碼雜湊後保存，稽核不含密碼。 */
export function registerAdminUserCreateRoute(app: FastifyInstance, db: Db, now: () => number): void {
  app.post(ADMIN_API_PATHS.adminUsers, { config: { roles: ADMIN } }, (req, reply) =>
    createUser(db, now, req, reply),
  );
}
