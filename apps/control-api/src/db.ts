import pg from "pg";
import { CRITICAL_ALLOWLIST_ACTOR, CRITICAL_ALLOWLIST_REASON, parseCriticalAllowlist } from "./critical-allowlist.js";
import { revokeContainedBlocks } from "./revoke-contained.js";
import { writeAudit } from "./audit.js";
import { ALLOWLIST_COLS, toAllowlistEntry, type AllowlistRow } from "./allowlist-row.js";
import { ALERT_KINDS } from "./alert-outbox.js";
import { hasUsernameCharset, normalizeUsername } from "./users.js";

const ALERT_KIND_CHECK = "alert_outbox_kind_check";
/** kind CHECK 一律由 ALERT_KINDS 產生；建表與既有庫升級共用。 */
const ALERT_KIND_SQL = `CHECK (kind IN (${ALERT_KINDS.map((k) => `'${k}'`).join(",")}))`;

/** 可換驅動的精簡查詢介面；生產與測試皆走 Postgres（via databaseUrl／DATABASE_URL）。 */
export type Db = {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<unknown>;
  close(): Promise<void>;
  /** 交易：同一 client 上 BEGIN → fn → COMMIT；fn 拋錯則 ROLLBACK 後原樣拋出；最後一律 release。 */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** 同一條連線上執行（給 flow-store ensureFlowSchema 的 session lock／CONCURRENTLY）。 */
  withSession<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
};

/** 只能查詢的介面（Db 本身或交易中的 client）；稽核等寫入函式吃這個，才能放進 tx。 */
export type Queryable = Pick<Db, "query">;

/** 種子刪除時的 warn（只帶筆數，不含 IP／CIDR）。 */
export type SeedLog = { warn: (obj: Record<string, unknown>, msg: string) => void };

/** 第 2 階段 schema 語句（逐條執行，搭配 advisory lock 避免並行建表競態）。 */
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('operator','app_owner','platform_admin'))
)`,
  `CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  note TEXT NOT NULL DEFAULT ''
)`,
  `CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  last_seen BIGINT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS login_failures (
  username TEXT NOT NULL,
  ip TEXT NOT NULL,
  failure_count INTEGER NOT NULL,
  window_started_at BIGINT NOT NULL,
  PRIMARY KEY (username, ip)
)`,
  `CREATE TABLE IF NOT EXISTS sensor_tokens (
  sensor_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  revoked_at BIGINT NULL,
  allowed_cidrs TEXT[] NOT NULL CHECK (cardinality(allowed_cidrs) >= 1),
  allowed_app_ids TEXT[] NOT NULL CHECK (cardinality(allowed_app_ids) >= 1)
)`,
  `CREATE TABLE IF NOT EXISTS thresholds (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  case_threshold DOUBLE PRECISION NOT NULL,
  auto_threshold DOUBLE PRECISION NOT NULL,
  CHECK (0.30 <= case_threshold AND case_threshold < auto_threshold AND 0.70 <= auto_threshold AND auto_threshold <= 1)
)`,
  `CREATE TABLE IF NOT EXISTS allowlist_entries (
  entry_id UUID PRIMARY KEY,
  cidr TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  created_by TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NULL CHECK (expires_at IS NULL OR expires_at > created_at)
)`,
  // 安裝種子：同一 CIDR 只允許一筆 created_by=system:install（供 ON CONFLICT DO NOTHING）。
  "CREATE UNIQUE INDEX IF NOT EXISTS allowlist_install_cidr ON allowlist_entries (cidr) WHERE created_by = 'system:install'",
  `CREATE TABLE IF NOT EXISTS blocklist_entries (
  entry_id UUID PRIMARY KEY,
  ip TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual','auto')),
  confidence DOUBLE PRECISION NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  case_id UUID NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL CHECK (expires_at > created_at),
  approved_by TEXT NOT NULL,
  approved_at BIGINT NOT NULL CHECK (approved_at >= created_at AND approved_at <= expires_at),
  revoked_at BIGINT NULL CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  ended_at BIGINT NULL CHECK (ended_at IS NULL OR ended_at >= created_at)
)`,
  // ended_at：只放 DB、不進契約（過期 sweep 設 expires_at；撤回設撤回時間）。同 IP 至多一筆 ended_at IS NULL。
  // 註：IF NOT EXISTS 不會幫舊表加 ended_at 欄；本階段不做 migration。
  "CREATE UNIQUE INDEX IF NOT EXISTS blocklist_one_active ON blocklist_entries (ip) WHERE ended_at IS NULL",
  // 成案流程 commit 10（計畫 §5）：E3.A 冷卻查「同 IP 最近撤回」。
  "CREATE INDEX IF NOT EXISTS blocklist_ip_revoked ON blocklist_entries (ip, revoked_at)",
  // 成案流程 commit 11（計畫 §5／§6.3）：熔斷數滑動 1 小時的 auto 筆數；auto_breaker 單列只記開關（判斷轉換寫稽核）。
  "CREATE INDEX IF NOT EXISTS blocklist_auto_created ON blocklist_entries (created_at) WHERE source = 'auto'",
  // 核准防護：每個 operator 滑動 1 小時的 manual 核准數（approve-guard.ts assertUnderApproveCap）。
  "CREATE INDEX IF NOT EXISTS blocklist_manual_approver ON blocklist_entries (approved_by, created_at) WHERE source = 'manual'",
  "CREATE TABLE IF NOT EXISTS auto_breaker (id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id), opened_at BIGINT NULL)",
  "INSERT INTO auto_breaker (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING",
  // 核准防護：approve_volume 每段只告一次的旗標（單列；approve-guard.ts maybeEnqueueApproveVolume）。
  "CREATE TABLE IF NOT EXISTS approve_guard (id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id), volume_held BOOLEAN NOT NULL DEFAULT FALSE)",
  "INSERT INTO approve_guard (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING",
  "ALTER TABLE auto_breaker ADD COLUMN IF NOT EXISTS volume_held BOOLEAN NOT NULL DEFAULT FALSE",
  // 自動上榜總開關（單列，預設關閉；無環境變數。A 組領航員裁示，未經使用者確認）。
  "CREATE TABLE IF NOT EXISTS auto_list_settings (id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id), enabled BOOLEAN NOT NULL DEFAULT FALSE)",
  "INSERT INTO auto_list_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING",
  // 成案流程 commit 6（計畫 §5）：待審與命中明細。註：IF NOT EXISTS 不會改舊表；本階段不做 migration。
  `CREATE TABLE IF NOT EXISTS blacklist_cases (
  case_id UUID PRIMARY KEY,
  ip TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','approved','rejected','expired','auto_listed')),
  max_confidence DOUBLE PRECISION NOT NULL CHECK (max_confidence >= 0 AND max_confidence <= 1),
  hit_count INTEGER NOT NULL CHECK (hit_count >= 1),
  has_late BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL CHECK (expires_at = created_at + 86400000),
  last_hit_at BIGINT NOT NULL CHECK (last_hit_at >= created_at),
  resolved_by TEXT NULL,
  resolved_at BIGINT NULL,
  CHECK ((state = 'open') = (resolved_at IS NULL))
)`,
  "CREATE UNIQUE INDEX IF NOT EXISTS blacklist_cases_one_open ON blacklist_cases (ip) WHERE state = 'open'",
  `CREATE TABLE IF NOT EXISTS case_hits (
  src_ip TEXT NOT NULL,
  sensor_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  window_start BIGINT NOT NULL,
  confidence DOUBLE PRECISION NOT NULL,
  ontime_confidence DOUBLE PRECISION NULL,
  first_seen_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (src_ip, sensor_id, app_id, window_start)
)`,
  "CREATE INDEX IF NOT EXISTS case_hits_ip_window ON case_hits (src_ip, window_start)",
  // 判定 tick 進度（計畫 §2／§5）：單列，received_upto＝已掃到的 flow_events.received_at（epoch ms）。
  "CREATE TABLE IF NOT EXISTS judge_cursor (id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id), received_upto BIGINT NOT NULL)",
  "ALTER TABLE judge_cursor ADD COLUMN IF NOT EXISTS fail_streak INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE judge_cursor ADD COLUMN IF NOT EXISTS lag_alerted BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE judge_cursor ADD COLUMN IF NOT EXISTS stale_alerted BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE judge_cursor ADD COLUMN IF NOT EXISTS stale_pending_total BIGINT NOT NULL DEFAULT 0",
  `CREATE TABLE IF NOT EXISTS audit_events (
  id BIGSERIAL PRIMARY KEY,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  sensor_id TEXT NULL,
  at BIGINT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb
)`,
  // 資安退回 R5：hit_while_listed 每個 entry_id 每小時最多一筆，寫前查過去 1 小時（judge.ts auditedWithinHour）用的 partial index。
  `CREATE INDEX IF NOT EXISTS audit_hit_while_listed_entry ON audit_events (action, (detail->>'entry_id'), at)
   WHERE action = 'blacklist.hit_while_listed'`,
  // A 覆核：auto_suppressed 每個 (ip, reason) 每小時最多一筆，寫前查過去 1 小時（auto-trigger.ts writeSuppressed）用的 partial index。
  `CREATE INDEX IF NOT EXISTS audit_auto_suppressed_ip_reason ON audit_events (action, (detail->>'ip'), (detail->>'reason'), at)
   WHERE action = 'blacklist.auto_suppressed'`,
  // 核准防護：approve_blocked 去重（cap 依 actor、其他 reason 依 case_id，各查過去 1 小時；approve-guard.ts recordApproveBlocked）。
  `CREATE INDEX IF NOT EXISTS audit_approve_blocked_actor ON audit_events (actor, (detail->>'reason'), at)
   WHERE action = 'blacklist.approve_blocked'`,
  `CREATE INDEX IF NOT EXISTS audit_approve_blocked_case ON audit_events ((detail->>'case_id'), (detail->>'reason'), at)
   WHERE action = 'blacklist.approve_blocked'`,
  // 聊天稽核冪等（總召 12/2 14:00）：同一 actor 與 client_request_id 只留一筆客戶回報。
  `CREATE UNIQUE INDEX IF NOT EXISTS audit_chat_client_request
   ON audit_events (actor, (detail->>'client_request_id'))
   WHERE action IN ('chat.opened', 'chat.message_sent', 'chat.closed')
     AND detail->>'source' = 'client_report'`,
  // 告警 outbox（主動推送）：與 blacklist.auto_list 同交易入列；發送在交易外。
  `CREATE TABLE IF NOT EXISTS alert_outbox (
  id BIGSERIAL PRIMARY KEY,
  audit_id BIGINT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','webhook','syslog')),
  kind TEXT NOT NULL ${ALERT_KIND_SQL},
  payload JSONB NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','delivered','failed')),
  error_class TEXT NULL,
  created_at BIGINT NOT NULL,
  delivered_at BIGINT NULL,
  failed_at BIGINT NULL,
  CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))
)`,
  "CREATE INDEX IF NOT EXISTS alert_outbox_due ON alert_outbox (next_attempt_at, kind) WHERE status = 'pending'",
  "ALTER TABLE alert_outbox ADD COLUMN IF NOT EXISTS failed_at BIGINT NULL",
  "UPDATE alert_outbox SET failed_at = next_attempt_at WHERE status = 'failed' AND failed_at IS NULL",
  // 摘要讀取用。非法字與 zone 回 NULL，不讓整段查詢失敗。IPv4-mapped 折成內嵌 v4，與案件 hostCidr 的 v4 鍵對得上。不改寫入。
  `CREATE OR REPLACE FUNCTION sd_flow_src_inet(raw text) RETURNS inet
LANGUAGE plpgsql STABLE AS $sd$
DECLARE
  value inet;
  shown text;
  tail text;
BEGIN
  IF raw IS NULL OR strpos(raw, '%') > 0 THEN
    RETURN NULL;
  END IF;
  value := raw::inet;
  IF family(value) = 4 THEN
    RETURN value;
  END IF;
  shown := host(value);
  IF left(shown, 7) = '::ffff:' THEN
    tail := substring(shown FROM 8);
    RETURN tail::inet;
  END IF;
  RETURN value;
EXCEPTION
  WHEN invalid_text_representation OR data_exception THEN
    RETURN NULL;
END
$sd$`,
  `CREATE TABLE IF NOT EXISTS case_advice (
  case_id UUID NOT NULL REFERENCES blacklist_cases(case_id) ON DELETE CASCADE,
  window_start BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok','timeout','invalid','unavailable')),
  error_code TEXT NULL CHECK (error_code IS NULL OR error_code IN ('timeout','invalid','unavailable')),
  model_id TEXT NULL,
  model_version TEXT NULL,
  model_kind TEXT NULL CHECK (model_kind IS NULL OR model_kind IN ('fake','local','grok')),
  model_score DOUBLE PRECISION NULL CHECK (model_score IS NULL OR (model_score >= 0 AND model_score <= 1)),
  intent_class TEXT NULL,
  recommend_list BOOLEAN NULL,
  ttl_hours INTEGER NULL,
  explanation JSONB NULL,
  summary_sha256 TEXT NOT NULL CHECK (summary_sha256 ~ '^[0-9a-f]{64}$'),
  latency_ms BIGINT NOT NULL CHECK (latency_ms >= 0),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (case_id, window_start),
  CHECK ((status = 'ok') = (model_score IS NOT NULL)),
  CHECK ((status = 'ok') = (error_code IS NULL)),
  CHECK (status = 'ok' OR error_code = status),
  CHECK (status = 'ok' OR (
    model_id IS NULL AND model_version IS NULL AND model_kind IS NULL
    AND intent_class IS NULL AND recommend_list IS NULL
    AND ttl_hours IS NULL AND explanation IS NULL
  ))
)`,
  "CREATE INDEX IF NOT EXISTS case_advice_created_at ON case_advice (created_at)",
  `CREATE TABLE IF NOT EXISTS case_advice_attempts (
  case_id UUID PRIMARY KEY REFERENCES blacklist_cases(case_id) ON DELETE CASCADE,
  attempted_at BIGINT NOT NULL
)`,
];

/** 固定鍵：跨連線序列化 schema 遷移。 */
const SCHEMA_LOCK = 872_364_201;

export function resolveDatabaseUrl(databaseUrl?: string): string {
  const url = databaseUrl ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL／databaseUrl 未設定：control-api 需要 Postgres，拒絕無連線啟動",
    );
  }
  return url;
}

function asDb(pool: pg.Pool): Db {
  return {
    query: async <T>(sql: string, params?: unknown[]) => {
      const r = await pool.query(sql, params);
      return { rows: r.rows as T[] };
    },
    exec: async (sql: string) => {
      await pool.query(sql);
    },
    close: async () => {
      await pool.end();
    },
    tx: <T>(fn: (q: Queryable) => Promise<T>) => runTx(pool, fn),
    withSession: async <T>(fn: (q: Queryable) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        return await fn({
          query: async <R>(sql: string, params?: unknown[]) => ({ rows: (await client.query(sql, params)).rows as R[] }),
        });
      } finally {
        client.release();
      }
    },
  };
}

/** runTx 只需要的 pool／client 介面（測試可注入假物件）。 */
export type TxClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
  release(err?: Error | boolean): void;
};
export type TxPool = { connect(): Promise<TxClient> };

/**
 * Db.tx 實作：同一 client 上 BEGIN → fn → COMMIT；fn 拋錯則 ROLLBACK 後原樣拋出。
 * ROLLBACK 也失敗時以 release(err) 丟棄該連線，避免把卡在中斷交易的連線還回 pool；其餘情況 release()。
 */
export async function runTx<T>(pool: TxPool, fn: (q: Queryable) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard: Error | undefined;
  try {
    await client.query("BEGIN");
    const q: Queryable = {
      query: async <R>(sql: string, params?: unknown[]) => ({ rows: (await client.query(sql, params)).rows as R[] }),
    };
    const out = await fn(q);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      discard = rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
    }
    throw err;
  } finally {
    if (discard) client.release(discard);
    else client.release();
  }
}

async function deleteStaleSeeds(
  q: Queryable, at: number, log: SeedLog | undefined, keep: string[] | null,
): Promise<void> {
  const stale = keep === null
    ? await q.query<AllowlistRow>(
        `DELETE FROM allowlist_entries WHERE created_by = $1 RETURNING ${ALLOWLIST_COLS}`,
        [CRITICAL_ALLOWLIST_ACTOR],
      )
    : await q.query<AllowlistRow>(
        `DELETE FROM allowlist_entries
          WHERE created_by = $1 AND NOT (cidr = ANY($2::text[]))
          RETURNING ${ALLOWLIST_COLS}`,
        [CRITICAL_ALLOWLIST_ACTOR, keep],
      );
  for (const row of stale.rows) {
    await writeAudit(q, {
      action: "whitelist.delete", actor: CRITICAL_ALLOWLIST_ACTOR, sensor_id: null, at,
      detail: { ...toAllowlistEntry(row) },
    });
  }
  if (stale.rows.length > 0) log?.warn({ count: stale.rows.length }, "critical allowlist seeds deleted");
}

async function upsertSeedCidrs(q: Queryable, at: number, cidrs: string[]): Promise<{ cidr: string; entry_id: string }[]> {
  const current: { cidr: string; entry_id: string }[] = [];
  for (const cidr of cidrs) {
    const inserted = await q.query<AllowlistRow>(
      `INSERT INTO allowlist_entries (${ALLOWLIST_COLS})
       VALUES (gen_random_uuid(), $1, $2, $3, $4, NULL)
       ON CONFLICT (cidr) WHERE created_by = 'system:install' DO NOTHING
       RETURNING ${ALLOWLIST_COLS}`,
      [cidr, CRITICAL_ALLOWLIST_REASON, CRITICAL_ALLOWLIST_ACTOR, at],
    );
    const row = inserted.rows[0];
    if (row) {
      const e = toAllowlistEntry(row);
      await writeAudit(q, {
        action: "whitelist.create", actor: CRITICAL_ALLOWLIST_ACTOR, sensor_id: null, at, detail: { ...e },
      });
      current.push({ cidr, entry_id: e.entry_id });
    } else {
      const existing = (await q.query<{ entry_id: string }>(
        "SELECT entry_id FROM allowlist_entries WHERE cidr = $1 AND created_by = $2",
        [cidr, CRITICAL_ALLOWLIST_ACTOR],
      )).rows[0];
      if (!existing) throw new Error("critical allowlist seed row missing");
      current.push({ cidr, entry_id: existing.entry_id });
    }
  }
  return current;
}

async function seedCriticalAllowlist(client: pg.PoolClient, now: () => number, log?: SeedLog): Promise<void> {
  const spec = parseCriticalAllowlist(process.env.SD_CRITICAL_ALLOWLIST);
  if (spec.kind === "leave") return;
  const at = now();
  const q: Queryable = {
    query: async <R>(sql: string, params?: unknown[]) => ({ rows: (await client.query(sql, params)).rows as R[] }),
  };
  await client.query("BEGIN");
  try {
    await deleteStaleSeeds(q, at, log, spec.kind === "clear" ? null : spec.cidrs);
    if (spec.kind === "cidrs") {
      const current = await upsertSeedCidrs(q, at, spec.cidrs);
      for (const s of current) {
        await revokeContainedBlocks(q, { cidr: s.cidr, allowlistEntryId: s.entry_id, actor: CRITICAL_ALLOWLIST_ACTOR, at });
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch { /* 與 asTx 相同：ROLLBACK 失敗仍拋原錯 */ }
    throw err;
  }
}

/** 既有庫的 kind CHECK 缺任一 ALERT_KINDS（例如 R16 前的庫、核准防護前的庫）就升級；只有全部 kind 都在才跳過。
 *  以精確 conname 查找，在同一短交易（lock_timeout 5s）內 DROP 再 ADD。 */
async function ensureAlertKindCheck(q: { query(sql: string, params?: unknown[]): Promise<unknown> }): Promise<void> {
  const found = await q.query(
    `SELECT c.conname, pg_get_constraintdef(c.oid) AS def
     FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = current_schema() AND t.relname = 'alert_outbox' AND c.conname = $1`,
    [ALERT_KIND_CHECK],
  ) as { rows: Array<{ conname: string; def: string }> };
  const row = found.rows[0];
  if (row && ALERT_KINDS.every((k) => row.def.includes(`'${k}'`))) return;
  await q.query("BEGIN");
  try {
    await q.query("SET LOCAL lock_timeout = '5s'");
    if (row) {
      await q.query(`ALTER TABLE alert_outbox DROP CONSTRAINT ${quoteIdent(ALERT_KIND_CHECK)}`);
    }
    await q.query(`ALTER TABLE alert_outbox ADD CONSTRAINT ${ALERT_KIND_CHECK} ${ALERT_KIND_SQL}`);
    await q.query("COMMIT");
  } catch (err) {
    try { await q.query("ROLLBACK"); } catch { /* 仍拋原錯 */ }
    throw err;
  }
}

function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error("invalid identifier");
  return `"${name}"`;
}

const MIGRATE_LOCK_FAILED =
  "無法在時限內取得資料表的鎖以套用結構遷移，已拒絕啟動；請確認沒有長時間交易佔用資料表後再重試";
const MIGRATE_ADVISORY_LOCK_FAILED =
  "無法在時限內取得資料庫遷移協調鎖，已拒絕啟動；請確認沒有其他實例或長時間作業佔用鎖後再重試";
const MIGRATE_TIMEOUT_RESTORE_FAILED =
  "無法還原資料庫語句時限設定，已拒絕啟動；請確認資料庫連線正常後再重試";
const SCHEMA_LOCK_TIMEOUT_MS = 5_000;
const USERS_USERNAME_CHECK = "users_username_normalized";
const USERS_USERNAME_LOWER_IDX = "users_username_lower";

/**
 * 啟動掃描（A 組領航員裁示，未經使用者確認）：加約束之前先查碰撞、未正規化與字元集不合法的列。
 * 若有命中，拒絕啟動；錯誤只列涉及的帳號名稱。不做回填。
 */
async function assertUsernamesNormalized(q: Queryable): Promise<void> {
  const r = await q.query<{ username: string }>("SELECT username FROM users");
  const involved = new Set<string>();
  const groups = new Map<string, string[]>();
  for (const row of r.rows) {
    const n = normalizeUsername(row.username);
    if (row.username !== n || !hasUsernameCharset(row.username)) involved.add(row.username);
    const g = groups.get(n) ?? [];
    g.push(row.username);
    groups.set(n, g);
  }
  for (const g of groups.values()) {
    if (g.length >= 2) for (const name of g) involved.add(name);
  }
  if (involved.size === 0) return;
  throw new Error(`帳號名稱未正規化、發生碰撞或字元集不符，請手動修正後再啟動：${[...involved].sort().join("、")}`);
}

async function usernameConstraintsPresent(q: Queryable): Promise<{ index: boolean; check: boolean }> {
  const idx = await q.query(
    "SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'users' AND indexname = $1",
    [USERS_USERNAME_LOWER_IDX],
  );
  const chk = await q.query(
    `SELECT 1 FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = current_schema() AND t.relname = 'users' AND c.conname = $1`,
    [USERS_USERNAME_CHECK],
  );
  return { index: idx.rows.length > 0, check: chk.rows.length > 0 };
}

const USERS_LOCK_FAILED = "無法在時限內取得帳號資料表的鎖，已拒絕啟動；請確認沒有長時間交易佔用帳號資料表後再重試";

/**
 * A 組領航員裁示（未經使用者確認）：先查目錄（不取 users 的鎖）；唯一索引與 CHECK 都在就整段略過。
 * 缺任一項才開一個短交易：lock_timeout 5s、LOCK users IN SHARE ROW EXCLUSIVE MODE，
 * 同交易內掃描後建索引與 CHECK。取不到鎖即拒絕啟動（fail-closed），不無限等待。
 */
async function ensureUsernameNormalized(q: Queryable): Promise<void> {
  const present = await usernameConstraintsPresent(q);
  if (present.index && present.check) return;
  await q.query("BEGIN");
  try {
    await q.query("SET LOCAL lock_timeout = '5s'");
    try {
      await q.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
    } catch (err) {
      if (errorCode(err) === "55P03") throw new Error(USERS_LOCK_FAILED);
      throw err;
    }
    await assertUsernamesNormalized(q);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${USERS_USERNAME_LOWER_IDX} ON users (lower(username))`);
    if (!(await usernameConstraintsPresent(q)).check) {
      await q.query(
        `ALTER TABLE users ADD CONSTRAINT ${USERS_USERNAME_CHECK} CHECK (username = lower(trim(username)))`,
      );
    }
    await q.query("COMMIT");
  } catch (err) {
    try { await q.query("ROLLBACK"); } catch { /* 仍拋原錯 */ }
    throw err;
  }
}

/** undefined／null 沒有 code；直接讀 .code 會拋 TypeError。遷移語句與帳號鎖也走這裡。 */
function errorCode(err: unknown): string | undefined {
  if (err === null || typeof err !== "object") return undefined;
  const coded = err as { code?: string };
  return coded.code;
}

/**
 * 軟體大總召裁示（未經使用者確認）：pg_advisory_lock(SCHEMA_LOCK) 在交易外，不受
 * SET LOCAL lock_timeout 約束。只對取鎖那一句設 statement_timeout，取到或失敗後立刻還原。
 * 逾時 SQLSTATE 為 57014（不是 55P03）。訊息不含 IP、時間戳、憑證、URL、SQL 或例外字串。
 */
async function acquireSchemaLock(q: pg.PoolClient): Promise<void> {
  const prev = (await q.query<{ statement_timeout: string }>("SHOW statement_timeout")).rows[0]!.statement_timeout;
  await q.query("SELECT set_config('statement_timeout', $1, false)", [`${SCHEMA_LOCK_TIMEOUT_MS}ms`]);
  let held = false;
  let lockErr: unknown;
  try {
    await q.query("SELECT pg_advisory_lock($1)", [SCHEMA_LOCK]);
    held = true;
  } catch (err) {
    // 非物件（含 undefined）的 code 不讀，lockErr 留原值，讓 if (!held) 拒絕啟動。
    lockErr = errorCode(err) === "57014" ? new Error(MIGRATE_ADVISORY_LOCK_FAILED) : err;
  }
  try {
    await q.query("SELECT set_config('statement_timeout', $1, false)", [prev]);
  } catch {
    if (!lockErr) {
      // 取鎖成功、還原失敗：盡力 unlock；失敗則依賴 openDb 的 release(true) 結束 session。
      if (held) {
        try { await q.query("SELECT pg_advisory_unlock($1)", [SCHEMA_LOCK]); } catch { /* 連線可能已不可用 */ }
      }
      throw new Error(MIGRATE_TIMEOUT_RESTORE_FAILED);
    }
    // 取鎖已失敗：還原錯不得蓋掉原錯（含 57014 映成的拒啟訊息）
  }
  // 以是否持鎖為準（A 組領航員裁示，未經使用者確認）：非 57014 留在 lockErr；
  // 未持鎖且沒有記下的錯誤，仍拒絕啟動，避免沒鎖繼續遷移。
  if (!held) throw lockErr ?? new Error(MIGRATE_ADVISORY_LOCK_FAILED);
}


/**
 * A 組領航員裁示（未經使用者確認）：遷移語句（CREATE INDEX IF NOT EXISTS 即使索引已存在也要先取表鎖）
 * 各自在短交易內以 lock_timeout 5s 執行；取不到鎖即拒絕啟動（fail-closed），不在 SCHEMA_LOCK 下無限等待。
 * 套用到全部 SCHEMA_STATEMENTS（含 ALTER TABLE）為駕駛員自行決定（交 A 組領航員）。
 * 錯誤訊息固定中文，不含 IP、時間戳、憑證、URL、SQL 或例外字串。
 */
async function runSchemaStatement(q: Queryable, sql: string): Promise<void> {
  await q.query("BEGIN");
  try {
    await q.query("SET LOCAL lock_timeout = '5s'");
    await q.query(sql);
    await q.query("COMMIT");
  } catch (err) {
    try { await q.query("ROLLBACK"); } catch { /* 仍拋原錯 */ }
    if (errorCode(err) === "55P03") throw new Error(MIGRATE_LOCK_FAILED);
    throw err;
  }
}

/** unlock 失敗只附在原錯之後（A 組領航員裁示，未經使用者確認）。啟動訊息不拼驅動字串。 */
function attachUnlockError(failure: unknown, unlockErr: unknown): unknown {
  if (failure instanceof Error && failure.cause === undefined) {
    failure.cause = unlockErr;
    return failure;
  }
  return failure === undefined ? unlockErr : failure;
}

async function releaseSchemaLock(client: pg.PoolClient, failure: unknown): Promise<unknown> {
  try {
    await client.query("SELECT pg_advisory_unlock($1)", [SCHEMA_LOCK]);
    return failure;
  } catch (unlockErr) {
    return attachUnlockError(failure, unlockErr);
  }
}

async function migrate(client: pg.PoolClient, now: () => number, log?: SeedLog): Promise<void> {
  let locked = false;
  let failed = false;
  let failure: unknown;
  try {
    await acquireSchemaLock(client);
    locked = true;
    for (const sql of SCHEMA_STATEMENTS) {
      await runSchemaStatement(client, sql);
    }
    await ensureUsernameNormalized(client);
    await ensureAlertKindCheck(client);
    await seedCriticalAllowlist(client, now, log);
  } catch (err) {
    failed = true;
    failure = err;
  }
  if (locked) {
    failure = await releaseSchemaLock(client, failure);
    if (failure !== undefined) failed = true;
  }
  if (failed) throw failure;
}

/** 以連線字串開 Postgres、套用 schema。連線字串僅來自參數／環境，不寫死密鑰。 */
export async function openDb(databaseUrl: string, opts?: { now?: () => number; log?: SeedLog }): Promise<Db> {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  try {
    await migrate(client, opts?.now ?? Date.now, opts?.log);
  } catch (err) {
    client.release(true);
    await pool.end();
    throw err;
  }
  client.release(true);
  return asDb(pool);
}
