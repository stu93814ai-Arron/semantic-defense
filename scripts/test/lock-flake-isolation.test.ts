/**
 * 守門員在純文件 commit 的 required 步驟看到兩支 20 秒期限：
 * username-normalize「LOCK users 前…」48265ms、schema-lock-restore「取鎖失敗且還原也失敗…」49718ms，
 * 訊息仍是 Test timed out in 20000ms。本機 8 worker 連跑 3 次與 CPU 壓力都沒有拉過 5.1 秒，
 * 所以先用 it.fails 釘住隔離契約，而不是把逾時加長。
 * 實作後 it.fails 已改回 it()。名單集中在 CONTROL_API_SERIAL，兩個專案都引用它。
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

function sliceFrom(src: string, marker: string, until: string): string {
  const start = src.indexOf(marker);
  if (start < 0) return "";
  const next = src.indexOf(until, start + marker.length);
  return src.slice(start, next === -1 ? undefined : next);
}

function projectBlock(src: string, name: string): string {
  return sliceFrom(src, `name: "${name}"`, "name: \"");
}

it("短期限的鎖與牆鐘測試在序列專案，聊天鎖等待只數本庫", () => {
  const cfg = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
  const listed = sliceFrom(cfg, "const CONTROL_API_SERIAL = [", "];");
  const serial = projectBlock(cfg, "control-api-serial");
  const parallel = projectBlock(cfg, "control-api");
  const chat = readFileSync(join(ROOT, "apps/control-api/test/chat-audit.test.ts"), "utf8");
  const problems: string[] = [];
  if (!serial.includes("include: CONTROL_API_SERIAL")) problems.push("serial project does not use the list");
  if (!parallel.includes("...CONTROL_API_SERIAL")) problems.push("parallel project does not exclude the list");
  for (const file of SERIAL) {
    if (!listed.includes(`apps/control-api/test/${file}`)) problems.push(`list missing ${file}`);
  }
  const waiter = chat.slice(chat.indexOf("function waitLockWaiter"), chat.indexOf("async function operator2"));
  if (!waiter.includes("datname = current_database()")) problems.push("chat-audit waiter has no database filter");
  expect(problems).toEqual([]);
});
