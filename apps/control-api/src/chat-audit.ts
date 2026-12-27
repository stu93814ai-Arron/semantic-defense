import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ADMIN_API_PATHS, ChatAuditRequestSchema, type ChatAuditRequest } from "@semantic-defense/contracts";
import type { Db, Queryable } from "./db.js";
import { writeAudit } from "./audit.js";
import { DUTY_ROLES, type Role } from "./auth.js";
import { sameOriginRequest } from "./same-origin.js";

/**
 * POST /api/chat/audit（總召 12/2 14:00 裁示）。
 * 順序：角色 → 同源 → strict → 案件存在 → 速率 → 狀態 → 寫入。前面拒絕不寫稽核。
 * 速率：每 actor 每分鐘 60、每對話每小時 600。每個時間窗只有第一筆 429 寫稽核（總召 12/2 14:02）。
 * 狀態從既有稽核推導。同一交易先鎖 actor、再鎖 conversation，然後才檢查與 INSERT。
 */
const OPERATOR: Role[] = DUTY_ROLES;
const MISMATCH = { error: "重複的請求內容不一致" };
const CONFLICT = { error: "對話狀態不允許此動作" };
const RATE = { error: "請求過於頻繁，請稍後再試" };
const MISSING = { error: "查無案件" };
const CHAT_ACTIONS = "('chat.opened','chat.message_sent','chat.closed')";
const ACTOR_LIMIT = 60;
const ACTOR_WINDOW_MS = 60_000;
const CONV_LIMIT = 600;
const CONV_WINDOW_MS = 3_600_000;
/** 兩參數 advisory lock 的 classid。不得與既有 872364201–215 重疊。 */
export const CHAT_ACTOR_LOCK = 872_364_216;
export const CHAT_CONV_LOCK = 872_364_217;

export type ChatAuditGateCtx = { conversationId: string; action: string; actor: string };
export type ChatAuditGate = {
  beforeLock?: (ctx: ChatAuditGateCtx) => Promise<void>;
  afterLock?: (ctx: ChatAuditGateCtx) => Promise<void>;
};

type RateReason = "actor_minute" | "conversation_hour";
type Outcome =
  | { kind: "accepted" } | { kind: "replay" } | { kind: "mismatch" }
  | { kind: "conflict" } | { kind: "limited"; reason: RateReason };
type Prior = { action: string; detail: Record<string, unknown> };
type Phase = { kind: "none" } | { kind: "open" | "closed"; owner: string };
type RateMemory = { minute: Map<string, number>; hour: Map<string, number> };

function unsupportedMedia(): FastifyError {
  return Object.assign(new Error("Unsupported Media Type"), {
    statusCode: 415, code: "FST_ERR_CTP_INVALID_MEDIA_TYPE",
  });
}

function isJson(req: FastifyRequest): boolean {
  const raw = req.headers["content-type"];
  if (typeof raw !== "string") return false;
  return raw.split(";")[0]?.trim().toLowerCase() === "application/json";
}

function auditDetail(body: ChatAuditRequest): Record<string, unknown> {
  return {
    conversation_id: body.conversationId,
    case_id: body.caseId ?? null,
    client_request_id: body.clientRequestId,
    source: "client_report",
  };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

async function lockKey(q: Queryable, classid: number, key: string): Promise<void> {
  await q.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [classid, key]);
}

async function findPrior(q: Queryable, actor: string, clientRequestId: string): Promise<Prior | undefined> {
  const r = await q.query<Prior>(
    `SELECT action, detail FROM audit_events
     WHERE actor = $1 AND action IN ${CHAT_ACTIONS}
       AND detail->>'source' = 'client_report' AND detail->>'client_request_id' = $2
     ORDER BY id LIMIT 1`,
    [actor, clientRequestId],
  );
  return r.rows[0];
}

function sameContent(prior: Prior, body: ChatAuditRequest): boolean {
  const d = prior.detail;
  return prior.action === body.action
    && d.conversation_id === body.conversationId
    && (d.case_id ?? null) === (body.caseId ?? null)
    && d.client_request_id === body.clientRequestId
    && d.source === "client_report";
}

async function countMatching(q: Queryable, where: string, params: unknown[]): Promise<number> {
  const r = await q.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_events
     WHERE action IN ${CHAT_ACTIONS} AND detail->>'source' = 'client_report' AND ${where}`,
    params,
  );
  return Number(r.rows[0]?.n ?? 0);
}

async function limitReason(q: Queryable, actor: string, conversationId: string, at: number): Promise<RateReason | undefined> {
  const actorN = await countMatching(q, "actor = $1 AND at > $2", [actor, at - ACTOR_WINDOW_MS]);
  if (actorN >= ACTOR_LIMIT) return "actor_minute";
  const convN = await countMatching(q, "detail->>'conversation_id' = $1 AND at > $2", [conversationId, at - CONV_WINDOW_MS]);
  if (convN >= CONV_LIMIT) return "conversation_hour";
  return undefined;
}

async function loadPhase(q: Queryable, conversationId: string): Promise<Phase> {
  const r = await q.query<{ action: string; actor: string }>(
    `SELECT action, actor FROM audit_events
     WHERE action IN ${CHAT_ACTIONS} AND detail->>'source' = 'client_report'
       AND detail->>'conversation_id' = $1
     ORDER BY id`,
    [conversationId],
  );
  let phase: Phase = { kind: "none" };
  for (const row of r.rows) {
    if (row.action === "chat.opened" && phase.kind === "none") phase = { kind: "open", owner: row.actor };
    else if (row.action === "chat.closed" && phase.kind === "open") phase = { kind: "closed", owner: phase.owner };
  }
  return phase;
}

async function allowed(q: Queryable, body: ChatAuditRequest, actor: string): Promise<boolean> {
  const phase = await loadPhase(q, body.conversationId);
  if (body.action === "chat.opened") return phase.kind === "none";
  return phase.kind === "open" && phase.owner === actor;
}

async function decide(q: Queryable, actor: string, body: ChatAuditRequest, at: number): Promise<Outcome> {
  const prior = await findPrior(q, actor, body.clientRequestId);
  if (prior) return sameContent(prior, body) ? { kind: "replay" } : { kind: "mismatch" };
  const reason = await limitReason(q, actor, body.conversationId, at);
  if (reason) return { kind: "limited", reason };
  if (!(await allowed(q, body, actor))) return { kind: "conflict" };
  await writeAudit(q, { action: body.action, actor, sensor_id: null, at, detail: auditDetail(body) });
  return { kind: "accepted" };
}

async function runLocked(
  db: Db, actor: string, body: ChatAuditRequest, at: number, gate: ChatAuditGate | undefined,
): Promise<Outcome> {
  return db.tx(async (q) => {
    const ctx = { conversationId: body.conversationId, action: body.action, actor };
    await gate?.beforeLock?.(ctx);
    await lockKey(q, CHAT_ACTOR_LOCK, actor);
    await lockKey(q, CHAT_CONV_LOCK, body.conversationId);
    await gate?.afterLock?.(ctx);
    return decide(q, actor, body, at);
  });
}

async function accept(
  db: Db, actor: string, body: ChatAuditRequest, at: number, gate: ChatAuditGate | undefined,
): Promise<Outcome> {
  try {
    return await runLocked(db, actor, body, at, gate);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const prior = await findPrior(db, actor, body.clientRequestId);
    if (!prior) throw err;
    return sameContent(prior, body) ? { kind: "replay" } : { kind: "mismatch" };
  }
}

function windowMs(reason: RateReason): number {
  return reason === "actor_minute" ? ACTOR_WINDOW_MS : CONV_WINDOW_MS;
}

function remembered(at: number | undefined, nowMs: number, span: number): boolean {
  return at !== undefined && nowMs >= at && nowMs - at < span;
}

async function recordRateLimited(
  db: Db, memory: RateMemory, actor: string, body: ChatAuditRequest, reason: RateReason, at: number,
): Promise<void> {
  const span = windowMs(reason);
  const seen = reason === "actor_minute" ? memory.minute : memory.hour;
  if (remembered(seen.get(actor), at, span)) return;
  const stamp = await db.tx(async (q) => {
    await lockKey(q, CHAT_ACTOR_LOCK, actor);
    const existing = await q.query<{ at: string }>(
      `SELECT at FROM audit_events
       WHERE action = 'chat.rate_limited' AND actor = $1 AND detail->>'reason' = $2 AND at > $3
       ORDER BY id LIMIT 1`,
      [actor, reason, at - span],
    );
    const row = existing.rows[0];
    if (row) return Number(row.at);
    await writeAudit(q, {
      action: "chat.rate_limited", actor, sensor_id: null, at,
      detail: { ...auditDetail(body), reason },
    });
    return at;
  });
  seen.set(actor, stamp);
}

async function caseMissing(db: Db, caseId: string | undefined): Promise<boolean> {
  if (caseId === undefined) return false;
  const r = await db.query("SELECT 1 FROM blacklist_cases WHERE case_id = $1", [caseId]);
  return r.rows.length === 0;
}

function sendOutcome(reply: FastifyReply, outcome: Outcome): FastifyReply {
  if (outcome.kind === "accepted") return reply.code(201).send({ accepted: true, replay: false });
  if (outcome.kind === "replay") return reply.code(200).send({ accepted: true, replay: true });
  return reply.code(409).send(MISMATCH);
}

export function registerChatAuditRoutes(
  app: FastifyInstance, db: Db, now: () => number, gate?: ChatAuditGate,
): void {
  const memory: RateMemory = { minute: new Map(), hour: new Map() };
  app.post(ADMIN_API_PATHS.chatAudit, { bodyLimit: 1024, config: { roles: OPERATOR } }, async (req, reply) => {
    if (!sameOriginRequest(req)) return reply.code(403).send({ error: "請求來源不符" });
    if (!isJson(req)) throw unsupportedMedia();
    const parsed = ChatAuditRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "請求格式錯誤" });
    if (await caseMissing(db, parsed.data.caseId)) return reply.code(404).send(MISSING);
    const at = now();
    const outcome = await accept(db, req.user!.username, parsed.data, at, gate);
    if (outcome.kind === "limited") {
      await recordRateLimited(db, memory, req.user!.username, parsed.data, outcome.reason, at);
      return reply.code(429).send(RATE);
    }
    if (outcome.kind === "conflict") return reply.code(409).send(CONFLICT);
    return sendOutcome(reply, outcome);
  });
}
