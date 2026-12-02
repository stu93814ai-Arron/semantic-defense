import { AUDIT_LIST_DEFAULT_LIMIT, AUDIT_LIST_MAX_LIMIT } from "@semantic-defense/contracts";
import type { FastifyInstance } from "fastify";
import type { Db, Queryable } from "./db.js";
import type { Role } from "./auth.js";

/**
 * 最小稽核：Postgres audit_events，append-only。
 * 欄位 action／actor（username）／sensor_id／at（epoch ms）／detail（非機密 JSON）。
 * 呼叫端不得傳入 token、secret 或 hash。
 */
export type AuditEvent = { action: string; actor: string; sensor_id: string | null; at: number; detail?: Record<string, unknown> };

/** 可傳 Db 或 tx 內的 Queryable；需與資料寫入同交易時請在 db.tx 內呼叫。 */
export async function writeAudit(db: Queryable, e: AuditEvent): Promise<number> {
  const r = await db.query<{ id: string }>(
    "INSERT INTO audit_events (action, actor, sensor_id, at, detail) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    [e.action, e.actor, e.sensor_id, e.at, JSON.stringify(e.detail ?? {})],
  );
  return Number(r.rows[0]!.id);
}

const ADMIN: Role[] = ["platform_admin"];
type Row = { action: string; actor: string; sensor_id: string | null; at: string; detail: Record<string, unknown> };

/** 以 id 倒序多取 1 筆判斷截斷，外層再依 id 升序，與原本「回全部」的順序相同。 */
const AUDIT_LIST_SQL = [
  "SELECT action, actor, sensor_id, at, detail",
  "FROM (",
  "SELECT id, action, actor, sensor_id, at, detail",
  "FROM audit_events",
  "ORDER BY id DESC",
  "LIMIT $1",
  ") AS latest",
  "ORDER BY id",
].join("\n");

function isDecimalInteger(raw: string): boolean {
  const body = raw.startsWith("-") ? raw.slice(1) : raw;
  if (body.length === 0) return false;
  for (let i = 0; i < body.length; i += 1) {
    const code = body.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

/** 負數與 0 夾到 1；超過上限夾到上限。只在位數不超過上限時才轉成 Number。 */
function clampAuditLimit(raw: string): number {
  if (raw.startsWith("-")) return 1;
  let digits = raw;
  while (digits.startsWith("0") && digits.length > 1) digits = digits.slice(1);
  if (digits === "0") return 1;
  const max = String(AUDIT_LIST_MAX_LIMIT);
  if (digits.length > max.length) return AUDIT_LIST_MAX_LIMIT;
  if (digits.length === max.length && digits > max) return AUDIT_LIST_MAX_LIMIT;
  return Number(digits);
}

function decoded(part: string): string | undefined {
  try {
    return decodeURIComponent(part.replaceAll("+", " "));
  } catch {
    return undefined;
  }
}

function limitValues(query: string): string[] | "bad" {
  const found: string[] = [];
  for (const part of query.split("&")) {
    if (part.length === 0) continue;
    const eq = part.indexOf("=");
    const key = decoded(eq === -1 ? part : part.slice(0, eq));
    if (key === undefined) return "bad";
    if (key !== "limit") continue;
    const value = decoded(eq === -1 ? "" : part.slice(eq + 1));
    if (value === undefined) return "bad";
    found.push(value);
  }
  return found;
}

/** 沒有 limit → null；重複、空字串、非整數、壞編碼 → "bad"。 */
function readLimit(url: string): string | null | "bad" {
  const q = url.indexOf("?");
  if (q === -1) return null;
  const hash = url.indexOf("#", q);
  const query = url.slice(q + 1, hash === -1 ? undefined : hash);
  const found = limitValues(query);
  if (found === "bad" || found.length > 1) return "bad";
  const only = found[0];
  if (only === undefined) return null;
  if (!isDecimalInteger(only)) return "bad";
  return only;
}

function resolveAuditListLimit(url: string): number | "bad" {
  const raw = readLimit(url);
  if (raw === "bad") return "bad";
  if (raw === null) return AUDIT_LIST_DEFAULT_LIMIT;
  return clampAuditLimit(raw);
}

export function registerAuditRoute(app: FastifyInstance, db: Db): void {
  app.get("/api/audit", { config: { roles: ADMIN } }, async (req, reply) => {
    const limit = resolveAuditListLimit(req.raw.url ?? req.url);
    if (limit === "bad") return reply.code(400).send({ error: "請求格式錯誤" });
    const r = await db.query<Row>(AUDIT_LIST_SQL, [limit + 1]);
    const truncated = r.rows.length > limit;
    const rows = truncated ? r.rows.slice(-limit) : r.rows;
    reply.header("X-Audit-Truncated", truncated ? "true" : "false");
    reply.header("X-Audit-Limit", String(limit));
    return { items: rows.map((row) => ({ ...row, at: Number(row.at) })) };
  });
}
