import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ADMIN_API_PATHS, ChatAuditRequestSchema, type ChatAuditRequest } from "@semantic-defense/contracts";
import type { Db, Queryable } from "./db.js";
import { writeAudit } from "./audit.js";
import type { Role } from "./auth.js";
import { sameOriginRequest } from "./same-origin.js";

/**
 * POST /api/chat/audit（總召 12/2 14:00 裁示）。
 * 順序：角色 → 同源 → 媒體類型與 strict → 案件存在 → 寫入。狀態機與速率另接在寫入前。
 * 稽核 detail 只有 conversation_id、case_id、client_request_id、source。
 */
const OPERATOR: Role[] = ["operator"];
const MISMATCH = { error: "重複的請求內容不一致" };
const MISSING = { error: "查無案件" };
const CHAT_ACTIONS = "('chat.opened','chat.message_sent','chat.closed')";

type Outcome = { kind: "accepted" } | { kind: "replay" } | { kind: "mismatch" };
type Prior = { action: string; detail: Record<string, unknown> };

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

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

async function decide(q: Queryable, actor: string, body: ChatAuditRequest, at: number): Promise<Outcome> {
  const prior = await findPrior(q, actor, body.clientRequestId);
  if (prior) return sameContent(prior, body) ? { kind: "replay" } : { kind: "mismatch" };
  await writeAudit(q, { action: body.action, actor, sensor_id: null, at, detail: auditDetail(body) });
  return { kind: "accepted" };
}

async function caseMissing(db: Db, caseId: string | undefined): Promise<boolean> {
  if (caseId === undefined) return false;
  const r = await db.query("SELECT 1 FROM blacklist_cases WHERE case_id = $1", [caseId]);
  return r.rows.length === 0;
}

async function accept(db: Db, actor: string, body: ChatAuditRequest, at: number): Promise<Outcome> {
  try {
    return await db.tx((q) => decide(q, actor, body, at));
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const prior = await findPrior(db, actor, body.clientRequestId);
    if (!prior) throw err;
    return sameContent(prior, body) ? { kind: "replay" } : { kind: "mismatch" };
  }
}

function sendOutcome(reply: FastifyReply, outcome: Outcome): FastifyReply {
  if (outcome.kind === "accepted") return reply.code(201).send({ accepted: true, replay: false });
  if (outcome.kind === "replay") return reply.code(200).send({ accepted: true, replay: true });
  return reply.code(409).send(MISMATCH);
}

export function registerChatAuditRoutes(app: FastifyInstance, db: Db, now: () => number): void {
  app.post(ADMIN_API_PATHS.chatAudit, { bodyLimit: 1024, config: { roles: OPERATOR } }, async (req, reply) => {
    if (!sameOriginRequest(req)) return reply.code(403).send({ error: "請求來源不符" });
    if (!isJson(req)) throw unsupportedMedia();
    const parsed = ChatAuditRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "請求格式錯誤" });
    if (await caseMissing(db, parsed.data.caseId)) return reply.code(404).send(MISSING);
    return sendOutcome(reply, await accept(db, req.user!.username, parsed.data, now()));
  });
}
