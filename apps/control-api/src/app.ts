import Fastify, {
  type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions,
} from "fastify";
import argon2 from "argon2";
import { ADMIN_API_PATHS, AdminUserListSchema } from "@semantic-defense/contracts";
import { openDb, resolveDatabaseUrl, type Db } from "./db.js";
import {
  DUTY_ROLES, LOGIN_ERROR, LoginLimiter, OWNER_OR_ADMIN_ROLES, getDummyHash, newSessionId, readCookie, sessionCookie,
  type Role,
} from "./auth.js";
import { createAuthPreHandler } from "./authz.js";
import { registerSensorTokenRoutes } from "./sensor-tokens.js";
import { registerAuditRoute } from "./audit.js";
import { registerChatAuditRoutes, type ChatAuditGate } from "./chat-audit.js";
import type { IntentModel } from "./intent/model.js";
import { loadIntentModel } from "./intent-adapters/load.js";
import { IntentChannelPool, parseIntentChannels, type IntentChannelCounts } from "./intent/channels.js";
import { runCaseAdviceStep } from "./case-advice.js";
import { runModelPendingStep } from "./model-pending.js";
import { registerThresholdRoutes } from "./thresholds.js";
import { registerAutoListSettingRoutes } from "./auto-list-settings.js";
import { registerWhitelistRoutes } from "./whitelist.js";
import { registerBlacklistRoutes } from "./blacklist.js";
import { registerPendingRoutes } from "./pending.js";
import { registerPendingListRoute } from "./pending-list.js";
import { registerJudgmentsRoutes } from "./judgments-list.js";
import { registerCaseAdviceRoutes } from "./case-advice-route.js";
import { registerCaseSourceRoutes } from "./case-source-route.js";
import { registerCaseFactsRoutes } from "./case-facts-route.js";
import { registerFlowSummaryRoute } from "./flow-summary.js";
import { registerAdminUserCreateRoute } from "./admin-users-create.js";
import { hasUsernameCharset, normalizeUsername } from "./users.js";
import { badJsonError, installErrorHandler, pathOnly, safeErr, SERVER_ERROR_BODY, withSafeReqLog } from "./errors.js";
import { type TickOpts } from "./judge.js";
import { alertHealthCounts, deliverDueAlerts, enabledAlertChannels, type AlertChannel, type AlertSender } from "./alert-outbox.js";
import { judgeHealthCounts, parseJudgeAlertConfig, runJudgeTickWithAlerts, type JudgeAlertConfig } from "./judge-alerts.js";
import { parseWebhookConfig, webhookSender, type WebhookHooks } from "./alert-webhook.js";
import { parseSyslogConfig, syslogSender, type SyslogHooks } from "./alert-syslog.js";
import { parseSmtpConfig, smtpSender, type SmtpHooks } from "./alert-smtp.js";
import {
  resolveApproveInternalScope, resolveApprovePerHour, type ApproveGuardConfig, type ApproveInternalScope,
} from "./approve-guard.js";

export type BuildAppOptions = {
  idleTimeoutMs?: number;
  loginRateLimit?: { maxFailures: number; windowMs: number };
  /** 僅在可信反向代理後方開啟；預設 false，避免偽造 X-Forwarded-For 繞過速率限制。 */
  trustProxy?: boolean;
  /** Postgres 連線；省略則讀 DATABASE_URL。兩者皆無則啟動失敗。 */
  databaseUrl?: string;
  /** 可選時鐘（epoch ms）；省略則 Date.now。 */
  now?: () => number;
  /** 僅綁管理平面 listen；port 0 = 系統指派。不得另開流量 listener。 */
  management?: { host: string; port: number };
  /** Fastify logger 設定（可注入 stream 等）；省略＝Fastify 預設 logger（true）。預設 req 序列化不含 headers／body。 */
  logger?: FastifyServerOptions["logger"];
  /** 判定 tick 間隔（ms）；預設 5000，0＝關閉（測試直接呼叫 runJudgeTick）。 */
  judgeIntervalMs?: number;
  /** E3.A 熔斷上限 N：滑動 1 小時內 source=auto 最多 N 筆（正整數，預設 50；計畫 §6.3，這一刀不做管理頁）。 */
  autoBreakerPerHour?: number;
  /** 人工核准上限：每個 operator 滑動 1 小時最多幾筆（1–200）；省略則讀 SD_APPROVE_PER_HOUR，再省略為 50。 */
  approvePerHour?: number;
  /** 人工核准可封鎖的內網範圍；省略則讀 SD_APPROVE_INTERNAL_SCOPE，再省略為 APPROVE_INTERNAL_SCOPE_DEFAULT。 */
  approveInternalScope?: ApproveInternalScope;
  /** 僅測試覆寫 E3.A 自動上榜總開關（有傳入則 tick 不讀 DB；NODE_ENV 不是 test 時拒絕啟動）。生產不傳、無環境變數：每個 tick 讀 auto_list_settings（預設 false；缺列／讀失敗＝關）。 */
  autoListEnabled?: boolean;
  /** 僅測試覆寫：把三向交握佐證視為已就緒（省略＝HANDSHAKE_EVIDENCE_READY，false）。與 autoListEnabled 同受 NODE_ENV=test 限制。 */
  autoListHandshakeReady?: boolean;
  /** 測試用：ready／listen 前掛額外路由（例如無 roles 探針）。 */
  beforeReady?: (app: ControlApi) => void | Promise<void>;
  /** 僅測試：聊天稽核在鎖前／鎖後暫停。NODE_ENV 不是 test 時拒絕啟動。 */
  chatAuditGate?: ChatAuditGate;
  /** 僅測試注入意圖模型（省略＝未設定、停用）。NODE_ENV 不是 test 時傳入就拒絕啟動。 */
  intentModel?: IntentModel;
  /** 告警推送間隔（ms）；預設 1000，0＝關閉（測試直接呼叫 deliverDueAlerts）。 */
  alertDeliverIntervalMs?: number;
  /** 已啟用的告警通道；省略則依環境變數。 */
  alertChannels?: readonly AlertChannel[];
  /** 測試用發送器（未實作的通道不發送、不耗次數）。 */
  alertSenders?: Partial<Record<AlertChannel, AlertSender>>;
  /** 測試用：webhook 的 CA／lookup／時鐘。 */
  webhookHooks?: WebhookHooks;
  syslogHooks?: SyslogHooks;
  smtpHooks?: SmtpHooks;
};

export type ControlApi = FastifyInstance;

export type AuthRouteAuditEntry = {
  method: string;
  url: string;
  roles: Role[] | "public" | "any" | undefined;
};

declare module "fastify" {
  interface FastifyInstance {
    db: Db;
    /** onRoute 收集的已掛路由 roles 稽核表（測試用）。 */
    authRouteAudit: AuthRouteAuditEntry[];
    /** 未注入為 null（停用）。僅測試可注入。 */
    intentModel: IntentModel | null;
    /** 建議步驟仍在跑時又到判定 tick 的跳過次數。測試讀這個。 */
    adviceSkipped: number;
  }
  interface FastifyRequest { user?: import("./auth.js").SessionUser }
  interface FastifyContextConfig { roles?: Role[] | "public" | "any" }
}

type LoginBody = { username?: unknown; password?: unknown };
type Clock = () => number;

async function verifyCredentials(
  db: Db, username: string, password: string,
): Promise<number | undefined> {
  const norm = normalizeUsername(username);
  const r = hasUsernameCharset(norm)
    ? await db.query<{ id: number; password_hash: string }>(
      "SELECT id, password_hash FROM users WHERE username = $1", [norm],
    )
    : { rows: [] as Array<{ id: number; password_hash: string }> };
  const row = r.rows[0];
  const hash = row?.password_hash ?? (await getDummyHash());
  const ok = (await argon2.verify(hash, password).catch(() => false)) && !!row;
  return ok ? row!.id : undefined;
}

async function issueSession(
  db: Db, req: FastifyRequest, reply: FastifyReply,
  userId: number, now: Clock,
): Promise<{ ok: true }> {
  const old = readCookie(req);
  if (old) await db.query("DELETE FROM sessions WHERE id = $1", [old]);
  const sid = newSessionId();
  await db.query(
    "INSERT INTO sessions (id, user_id, last_seen) VALUES ($1,$2,$3)",
    [sid, userId, now()],
  );
  reply.header("set-cookie", sessionCookie(sid));
  return { ok: true };
}

function registerLogin(
  app: ControlApi, db: Db, limiter: LoginLimiter, now: Clock,
): void {
  app.post<{ Body: LoginBody }>(
    "/api/session/login",
    { config: { roles: "public" } },
    async (req, reply) => {
      const username = typeof req.body?.username === "string" ? req.body.username : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (await limiter.blocked(username, req.ip)) {
        return reply.code(429).send({ error: `${LOGIN_ERROR}，請稍後再試` });
      }
      const userId = await verifyCredentials(db, username, password);
      if (userId === undefined) {
        await limiter.fail(username, req.ip);
        return reply.code(401).send({ error: LOGIN_ERROR });
      }
      await limiter.reset(username, req.ip);
      return issueSession(db, req, reply, userId, now);
    },
  );
}

function registerSessionRoutes(app: ControlApi, db: Db): void {
  app.post("/api/session/logout", { config: { roles: "any" } }, async (req, reply) => {
    await db.query("DELETE FROM sessions WHERE id = $1", [readCookie(req)]);
    reply.header("set-cookie", sessionCookie("", 0));
    return { ok: true };
  });
  app.get("/api/session/me", { config: { roles: "any" } }, async (req) => {
    const { username, role } = req.user!;
    return { username, role };
  });
}

function registerRoleRoutes(app: ControlApi, db: Db, now: Clock): void {
  const empty = async () => ({ items: [] });
  const admin: Role[] = ["platform_admin"];
  app.get("/api/constraints", { config: { roles: DUTY_ROLES } }, empty);
  app.get("/api/versions", { config: { roles: admin } }, empty);
  app.get(ADMIN_API_PATHS.adminUsers, { config: { roles: admin } }, async (req, reply) => {
    const found = await db.query<{ id: number; username: string; role: string }>(
      "SELECT id, username, role FROM users ORDER BY id",
    );
    const parsed = AdminUserListSchema.safeParse({ items: found.rows });
    if (!parsed.success) {
      req.log.error({ method: req.method, url: pathOnly(req.url) }, "人員清單回應未過契約");
      return reply.code(500).send(SERVER_ERROR_BODY);
    }
    return parsed.data;
  });
  app.get("/api/health", { config: { roles: admin } }, async () => ({ status: "ok", alerts: await alertHealthCounts(db, now()), judge: await judgeHealthCounts(db) }));
}

async function findVisibleApp(
  db: Db, appId: string, user: { id: number; role: Role },
): Promise<{ id: string } | undefined> {
  if (user.role === "platform_admin") {
    return (await db.query<{ id: string }>("SELECT id FROM apps WHERE id = $1", [appId])).rows[0];
  }
  return (await db.query<{ id: string }>(
    "SELECT id FROM apps WHERE id = $1 AND owner_id = $2", [appId, user.id],
  )).rows[0];
}

function registerOwnerRoutes(app: ControlApi, db: Db): void {
  app.get<{ Params: { appId: string } }>("/api/apps/:appId", { config: { roles: OWNER_OR_ADMIN_ROLES } },
    async (req, reply) => {
      const a = await findVisibleApp(db, req.params.appId, req.user!);
      return a ? { id: a.id } : reply.code(404).send({ error: "查無應用" });
    });
  app.get<{ Params: { appId: string } }>("/api/apps/:appId/map", { config: { roles: OWNER_OR_ADMIN_ROLES } },
    async (req, reply) => {
      const a = await findVisibleApp(db, req.params.appId, req.user!);
      return a ? { appId: a.id, items: [] } : reply.code(404).send({ error: "查無應用" });
    });
}


/** 允許空 body 的 JSON parser，避免未掛載 POST+application/json 先被解析成 400。 */
function allowEmptyJson(app: ControlApi): void {
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (req, body, done) => {
      const raw = typeof body === "string" ? body : "";
      if (raw.length === 0) {
        done(null, null);
        return;
      }
      try {
        done(null, JSON.parse(raw) as unknown);
      } catch {
        // 不帶 parser 原文；錯誤處理以 400 固定 body 回應
        done(badJsonError(), undefined);
      }
    },
  );
}


/** onRoute 收集已掛路由的 method／url／roles，供稽核測試斷言。 */
function installRouteAudit(app: ControlApi): void {
  const audit: AuthRouteAuditEntry[] = [];
  app.decorate("authRouteAudit", audit);
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      if (method === "HEAD") continue;
      audit.push({
        method,
        url: route.url,
        roles: route.config?.roles,
      });
    }
  });
}

/** 熔斷上限必須是正整數（A 組領航員裁定）：0、負數、小數、NaN、Infinity 在啟動時就拋錯，不開 DB。 */
function assertBreakerLimit(n: number | undefined): void {
  if (n !== undefined && !(Number.isSafeInteger(n) && n > 0)) throw new Error("autoBreakerPerHour 必須是正整數");
}

/** 自動上榜的測試覆寫只能在 NODE_ENV=test 使用（資安提出；A 組領航員裁示）：否則拒絕啟動，訊息固定。 */
function assertTestOnlyAutoListOverrides(opts: BuildAppOptions): void {
  if (opts.autoListEnabled === undefined && opts.autoListHandshakeReady === undefined) return;
  if (process.env.NODE_ENV !== "test") {
    throw new Error("自動上榜的測試覆寫（autoListEnabled、autoListHandshakeReady）只能在 NODE_ENV=test 使用，拒絕啟動");
  }
}

/** 聊天稽核的併發閘門只能在測試使用，避免生產路徑被暫停。 */
function assertChatAuditGate(opts: BuildAppOptions): void {
  if (opts.chatAuditGate === undefined) return;
  if (process.env.NODE_ENV !== "test") {
    throw new Error("聊天稽核測試閘門只能在 NODE_ENV=test 使用，拒絕啟動");
  }
}

/** 意圖模型只供測試注入。省略代表停用；非 test 傳入就拒絕啟動。 */
function assertTestOnlyIntentModel(opts: BuildAppOptions): void {
  if (opts.intentModel === undefined) return;
  if (process.env.NODE_ENV !== "test") {
    throw new Error("意圖模型的測試注入（intentModel）只能在 NODE_ENV=test 使用，拒絕啟動");
  }
}

/** 測試注入優先；否則依控制程序環境變數。未設或 off 為 null。非法設定在開庫前拒絕。 */
function resolveIntentModel(opts: BuildAppOptions): IntentModel | null {
  if (opts.intentModel !== undefined) return opts.intentModel;
  return loadIntentModel(process.env);
}

const ADVICE_SKIP_LOG = "意圖建議步驟仍在進行";

function beginAdvice(
  app: ControlApi, db: Db, now: Clock, pool: IntentChannelPool,
  advising: { current: Promise<void> | undefined },
): void {
  if (app.intentModel === null) return;
  if (advising.current) {
    app.adviceSkipped += 1;
    app.log.warn({}, ADVICE_SKIP_LOG);
    return;
  }
  const model = app.intentModel;
  advising.current = runCaseAdviceStep(db, { model, pool, now, log: app.log })
    .then(() => runModelPendingStep(db, { model, pool, now, log: app.log }))
    .catch(() => { app.log.error({}, "意圖建議步驟失敗"); })
    .finally(() => { advising.current = undefined; });
}

/** 判定 tick 自己不重疊。建議是另一條單飛鏈：tick 提交後才啟動，判定不等它。 */
function startJudgeTimer(
  app: ControlApi, db: Db, now: Clock, ms: number, opts: TickOpts, cfg: JudgeAlertConfig, pool: IntentChannelPool,
): () => Promise<void> {
  if (ms <= 0) return async () => {};
  let judging: Promise<unknown> | undefined;
  const advising: { current: Promise<void> | undefined } = { current: undefined };
  const t = setInterval(() => {
    if (judging) return;
    judging = runJudgeTickWithAlerts(db, now(), app.log, opts, cfg)
      .catch((err: unknown) => app.log.error({ err: safeErr(err as Parameters<typeof safeErr>[0]) }, "judge tick failed"))
      .then(() => { beginAdvice(app, db, now, pool, advising); })
      .finally(() => { judging = undefined; });
  }, ms);
  return async () => { clearInterval(t); await judging; await advising.current; };
}

/** 定期發送到期 outbox（同一實例不重疊）；發送在交易外。 */
function startAlertTimer(app: ControlApi, db: Db, now: Clock, ms: number, senders: Partial<Record<AlertChannel, AlertSender>>): () => Promise<void> {
  if (ms <= 0) return async () => {};
  let inflight: Promise<unknown> | undefined;
  const t = setInterval(() => {
    inflight ??= deliverDueAlerts(db, now(), senders, app.log, { clock: now })
      .catch((err: unknown) => app.log.error({ err: safeErr(err as Parameters<typeof safeErr>[0]) }, "alert delivery failed"))
      .finally(() => { inflight = undefined; });
  }, ms);
  return async () => { clearInterval(t); await inflight; };
}

async function readyOrListen(app: ControlApi, opts: BuildAppOptions): Promise<void> {
  if (opts.beforeReady) await opts.beforeReady(app);
  if (opts.management) await app.listen({ host: opts.management.host, port: opts.management.port });
  else await app.ready();
}

function defaultSenders(opts: BuildAppOptions): Partial<Record<AlertChannel, AlertSender>> {
  const senders: Partial<Record<AlertChannel, AlertSender>> = { ...opts.alertSenders };
  const webhook = parseWebhookConfig(process.env);
  if (webhook && !senders.webhook) senders.webhook = webhookSender(webhook, opts.webhookHooks ?? {});
  const syslog = parseSyslogConfig(process.env);
  if (syslog && !senders.syslog) senders.syslog = syslogSender(syslog, opts.syslogHooks ?? {});
  const smtp = parseSmtpConfig(process.env);
  if (smtp && !senders.email) senders.email = smtpSender(smtp, opts.smtpHooks ?? {});
  return senders;
}

function hookTimers(
  app: ControlApi, db: Db, now: Clock, opts: BuildAppOptions, judgeAlerts: JudgeAlertConfig, channels: IntentChannelCounts,
): void {
  const alertChannels = enabledAlertChannels(process.env, opts.alertChannels);
  const tickOpts = {
    autoBreakerPerHour: opts.autoBreakerPerHour, autoListEnabled: opts.autoListEnabled,
    autoListHandshakeReady: opts.autoListHandshakeReady, alertChannels,
  };
  const stopJudge = startJudgeTimer(
    app, db, now, opts.judgeIntervalMs ?? 5000, tickOpts, judgeAlerts, new IntentChannelPool(channels),
  );
  const stopAlert = startAlertTimer(app, db, now, opts.alertDeliverIntervalMs ?? 1000, defaultSenders(opts));
  app.addHook("onClose", async () => { await stopJudge(); await stopAlert(); await db.close(); });
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<ControlApi> {
  assertBreakerLimit(opts.autoBreakerPerHour);
  assertTestOnlyAutoListOverrides(opts);
  assertChatAuditGate(opts);
  assertTestOnlyIntentModel(opts);
  const intentModel = resolveIntentModel(opts);
  const guard: ApproveGuardConfig = {
    perHour: resolveApprovePerHour(process.env, opts.approvePerHour),
    internalScope: resolveApproveInternalScope(process.env, opts.approveInternalScope),
    channels: enabledAlertChannels(process.env, opts.alertChannels),
  };
  const judgeAlerts = parseJudgeAlertConfig(process.env);
  parseWebhookConfig(process.env);
  parseSyslogConfig(process.env);
  const smtp = parseSmtpConfig(process.env);
  // 通道設定不合法就在開資料庫前拒絕啟動。都沒設則用預設，不改既有路由。
  const intentChannels = parseIntentChannels(process.env);
  const idleTimeoutMs = opts.idleTimeoutMs ?? 30 * 60_000;
  const rl = opts.loginRateLimit ?? { maxFailures: 5, windowMs: 60_000 };
  const now = opts.now ?? Date.now;
  const app = Fastify({ trustProxy: opts.trustProxy ?? false, logger: withSafeReqLog(opts.logger) });
  if (smtp?.allowPlaintext) app.log.warn({ smtp_plaintext: true }, "smtp plaintext allowed");
  app.log.info({ approve_per_hour: guard.perHour, approve_internal_scope: guard.internalScope }, "approve guard");
  try {
    const db = await openDb(resolveDatabaseUrl(opts.databaseUrl), { now, log: app.log });
    const limiter = new LoginLimiter(db, rl.maxFailures, rl.windowMs, now);
    installErrorHandler(app);
    allowEmptyJson(app);
    app.decorate("db", db);
    app.decorate("intentModel", intentModel);
    app.decorate("adviceSkipped", 0);
    installRouteAudit(app);
    hookTimers(app, db, now, opts, judgeAlerts, intentChannels);
    app.addHook("preHandler", createAuthPreHandler(db, idleTimeoutMs, now));
    registerLogin(app, db, limiter, now);
    registerSessionRoutes(app, db);
    registerRoleRoutes(app, db, now);
    registerOwnerRoutes(app, db);
    registerSensorTokenRoutes(app, db, now);
    registerAuditRoute(app, db);
    registerChatAuditRoutes(app, db, now, opts.chatAuditGate);
    registerThresholdRoutes(app, db, now);
    registerAutoListSettingRoutes(app, db, now, opts.autoListHandshakeReady);
    registerWhitelistRoutes(app, db, now);
    registerBlacklistRoutes(app, db, now);
    registerPendingListRoute(app, db, now);
    registerJudgmentsRoutes(app, db, now, () => app.intentModel);
    registerPendingRoutes(app, db, now, guard);
    registerCaseAdviceRoutes(app, db);
    registerCaseSourceRoutes(app, db);
    registerCaseFactsRoutes(app, db);
    registerFlowSummaryRoute(app, db);
    registerAdminUserCreateRoute(app, db, now);
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not Found" }));
    await readyOrListen(app, opts);
    return app;
  } catch (err) {
    await app.close();
    throw err;
  }
}
