// 每個 control-api／sensor-ingest 測試檔一個空資料庫。
// 檔案之間不共用資料表、advisory lock 或 CREATE INDEX CONCURRENTLY 的快照。
// 庫名符合 seed 放行正則 sd_flow_store_[a-z]…。叢集仍是 with-pg 起的那一個。
import { createHash } from "node:crypto";
import pg from "pg";
import { expect } from "vitest";

/** 與 packages/flow-store/test/helpers.ts 同一把，只包住建庫。 */
const PG_CREATE_LOCK = 872_364_277;
const DB_NAME = /^sd_flow_store_f[0-9a-f]{20}w[0-9]+$/;

function testFilePath() {
  const path = expect.getState().testPath;
  if (typeof path !== "string" || path === "") throw new Error("per-file db: 沒有測試檔路徑");
  return path.replaceAll("\\", "/");
}

function databaseName(path) {
  const hash = createHash("sha256").update(path).digest("hex").slice(0, 20);
  const worker = process.env.VITEST_WORKER_ID ?? "";
  if (!/^[0-9]+$/.test(worker)) throw new Error("per-file db: VITEST_WORKER_ID 不是數字");
  const name = `sd_flow_store_f${hash}w${worker}`;
  if (!DB_NAME.test(name)) throw new Error("per-file db: 庫名不符");
  return name;
}

function urlWithDatabase(url, name) {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

async function recreateDatabase(adminUrl, name) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [PG_CREATE_LOCK]);
    try {
      await client.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
        [name],
      );
      await client.query(`DROP DATABASE IF EXISTS ${name}`);
      await client.query(`CREATE DATABASE ${name} TEMPLATE template0`);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PG_CREATE_LOCK]);
    }
  } finally {
    await client.end();
  }
}

async function assignDatabase() {
  const path = testFilePath();
  const owned = path.includes("/apps/control-api/") || path.includes("/apps/sensor-ingest/");
  if (!owned) throw new Error(`per-file db: 非預期的測試檔 ${path}`);
  const admin = process.env.SD_PG_ADMIN_URL || process.env.DATABASE_URL;
  if (!admin) return;
  if (!process.env.SD_PG_ADMIN_URL) process.env.SD_PG_ADMIN_URL = admin;
  const name = databaseName(path);
  await recreateDatabase(admin, name);
  process.env.DATABASE_URL = urlWithDatabase(admin, name);
}

await assignDatabase();
