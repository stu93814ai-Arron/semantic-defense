/**
 * 守門員在純文件 commit 的 required 步驟看到兩支 20 秒期限：
 * username-normalize「LOCK users 前…」48265ms、schema-lock-restore「取鎖失敗且還原也失敗…」49718ms，
 * 訊息仍是 Test timed out in 20000ms。本機 8 worker 連跑 3 次與 CPU 壓力都沒有拉過 5.1 秒，
 * 所以先用 it.fails 釘住隔離契約，而不是把逾時加長。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** 15–20 秒期限包住真實 lock／statement／牆鐘等待，或會數到叢集級 pg_locks。 */
const SERIAL = [
  "judge-auto.test.ts",
  "judge-pending-backfill.test.ts",
  "ci-lock-race.test.ts",
  "username-normalize.test.ts",
  "schema-lock-restore.test.ts",
  "alert-r16-kinds.test.ts",
  "migrate-unlock-mask.test.ts",
  "pending-approve-cap.test.ts",
  "pending-approve-conflict.test.ts",
  "whitelist-auto-revoke.test.ts",
  "alert-webhook.test.ts",
];

function projectBlock(src: string, name: string): string {
  const marker = `name: "${name}"`;
  const start = src.indexOf(marker);
  if (start < 0) return "";
  const next = src.indexOf("name: \"", start + marker.length);
  return src.slice(start, next === -1 ? undefined : next);
}

it.fails("短期限的鎖與牆鐘測試在序列專案，聊天鎖等待只數本庫", () => {
  const cfg = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
  const serial = projectBlock(cfg, "control-api-serial");
  const parallel = projectBlock(cfg, "control-api");
  const chat = readFileSync(join(ROOT, "apps/control-api/test/chat-audit.test.ts"), "utf8");
  const problems: string[] = [];
  for (const file of SERIAL) {
    const path = `apps/control-api/test/${file}`;
    if (!serial.includes(path)) problems.push(`serial missing ${file}`);
    if (!parallel.includes(path)) problems.push(`parallel still runs ${file}`);
  }
  const waiter = chat.slice(chat.indexOf("function waitLockWaiter"), chat.indexOf("async function operator2"));
  if (!waiter.includes("datname = current_database()")) problems.push("chat-audit waiter has no database filter");
  expect(problems).toEqual([]);
});
