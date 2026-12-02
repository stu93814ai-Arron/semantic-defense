/* eslint-disable security/detect-non-literal-fs-filename -- 測試夾具：路徑來自 mkdtemp 與本目錄腳本 */
/**
 * spawnSync 停住 with-pg 的事件迴圈時，Postgres stderr 寫滿後後端卡在 write()，鎖不放。
 * 必跑被 timeout 殺掉時要留下仍在跑的測試名稱與 pg_stat_activity。
 * 實作後 it.fails 已改回 it()。
 */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { runChild } from "../run-child.mjs";
import { GUARD_REAL_KILL, guardEnv, guardedNodeArgs, stopChild } from "./guard-node.ts";
import { captureActivity, formatPartial, readServerSnapshot, setReportDir, startActivityLoop, writeRunning, writeSnapshot } from "../live-report.mjs";
import LiveReporter, { resetLiveReporter } from "../vitest-live-reporter.mjs";

const ROOT = resolve(__dirname, "../..");
const dirs: string[] = [];
type LiveKid = { pid?: number; kill: (signal: NodeJS.Signals) => boolean };
type Tracked = { child: LiveKid };
const kids: { child: LiveKid }[] = [];

function trackKid(child: LiveKid) {
  kids.push({ child });
}

function trackedKids(): Tracked[] {
  return kids.splice(0).map((k) => ({ child: k.child }));
}

function signalTracked(list: Tracked[]) {
  for (const k of list) {
    try { stopChild(k.child, "SIGKILL"); } catch { /* 已結束 */ }
  }
}

afterEach(() => {
  resetLiveReporter();
  setReportDir("reports");
  signalTracked(trackedKids());
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const scratch = () => { const d = mkdtempSync(join(tmpdir(), "sd-hang-")); dirs.push(d); return d; };
// 父目錄不存在時先建立再 mkdtemp。暫存目錄由 afterEach 刪除。
function scratchReports(prefix: string, base = join(ROOT, "reports")) {
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, prefix));
  dirs.push(dir);
  return dir;
}

it("reports 父目錄不存在時仍能建立暫存目錄", () => {
  const parent = join(scratch(), "reports");
  expect(existsSync(parent)).toBe(false);
  const dir = scratchReports("unhandled-", parent);
  expect(existsSync(dir)).toBe(true);
});

const text = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await delay(20); }
  return false;
}

function withWorkerExec(config: string): string {
  const execArgv = JSON.stringify(["--require", GUARD_REAL_KILL]);
  return config.replace("test: {", `test: { execArgv: ${execArgv}, `);
}

function spawnVitest(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, guardedNodeArgs(args), { encoding: "utf8", env, cwd: ROOT });
}

const DRAIN_BYTES = 128 * 1024;
const LOGGER = `const chunk = Buffer.alloc(1024, 97); let left = 128;
function write(){ while (left > 0) { left -= 1; if (!process.stderr.write(Buffer.from(chunk))) { process.stderr.once("drain", write); return; } } process.stderr.end(); }
process.stderr.on("finish", () => process.exit(0));
write();`;
const sleeperUntil = (flag: string) => `const fs=require("fs"); const f=${JSON.stringify(flag)}; const end=Date.now()+3000; const t=setInterval(()=>{ if (fs.existsSync(f)||Date.now()>end){ clearInterval(t); process.exit(0);} }, 10);`;

it("子行程執行期間仍排空其他 stderr，寫滿管道也不會堵住", async () => {
  const flag = join(scratch(), "drained");
  const logger = spawn(process.execPath, guardedNodeArgs(["-e", LOGGER]), { stdio: ["ignore", "ignore", "pipe"] });
  trackKid(logger);
  if (!logger.stderr) throw new Error("logger stderr missing");
  let bytes = 0;
  logger.stderr.on("data", (c: Buffer) => { bytes += c.length; if (bytes >= DRAIN_BYTES) writeFileSync(flag, "1"); });
  await runChild(process.execPath, guardedNodeArgs(["-e", sleeperUntil(flag)]), process.env);
  expect(bytes).toBe(DRAIN_BYTES);
});

it("with-pg 用 runChild，不再呼叫 spawnSync", () => {
  const src = readFileSync(resolve(__dirname, "../with-pg.mjs"), "utf8");
  expect(src.includes("runChild(")).toBe(true);
  expect(/spawnSync\s*\(/.test(src)).toBe(false);
});

it("快照查詢會讀 pg_stat_activity 與 pg_locks", async () => {
  const seen: string[] = [];
  const snap = await readServerSnapshot(async (sql) => { seen.push(sql); return { rows: [{ pid: 1 }] }; });
  expect(seen.join("\n")).toContain("pg_stat_activity");
  expect(seen.join("\n")).toContain("pg_locks");
  expect(snap.activity).toEqual([{ pid: 1 }]);
  expect(snap.locks).toEqual([{ pid: 1 }]);
});

it("測試一開始就寫入仍在跑的名稱，結束後從清單拿掉", async () => {
  const dir = scratch();
  setReportDir(dir);
  const reporter = new LiveReporter();
  const hang = { id: "1", fullName: "卡住的測試", module: { moduleId: "apps/control-api/test/judge-tick.test.ts" } };
  await reporter.onTestCaseReady(hang);
  const file = join(dir, "vitest-live.json");
  expect(text(file)).toContain("judge-tick.test.ts > 卡住的測試");
  await reporter.onTestCaseResult(hang);
  expect(text(file)).toContain("\"running\":[]");
});

it("SIGTERM 時留下測試名稱與 pg 快照", async () => {
  const dir = scratch();
  const mod = JSON.stringify(resolve(__dirname, "../live-report.mjs"));
  const childPath = join(dir, "child.mjs");
  writeFileSync(childPath, `import { installKillSnapshot, writeRunning } from ${mod};
installKillSnapshot(${JSON.stringify(dir)}, async () => ({
  activity: [{ pid: 7, application_name: "ci", state: "active", wait_event: null, query: "INSERT INTO case_hits" }],
  locks: [{ pid: 7, locktype: "advisory", mode: "ExclusiveLock", granted: true, objid: 872364203 }],
}));
writeRunning(${JSON.stringify(dir)}, ["apps/control-api/test/judge-tick.test.ts > 卡住的測試"]);
setInterval(() => {}, 1000);
`);
  const child = spawn(process.execPath, guardedNodeArgs([childPath]), { stdio: "ignore" });
  trackKid(child);
  await waitUntil(() => existsSync(join(dir, "vitest-live.json")), 2000);
  stopChild(child, "SIGTERM");
  const exit = await Promise.race([once(child, "exit").then(([code]) => code), delay(3000).then(() => "timeout")]);
  expect(exit).toBe(143);
  expect(text(join(dir, "vitest-live.json"))).toContain("卡住的測試");
  expect(text(join(dir, "pg-live.json"))).toContain("INSERT INTO case_hits");
  expect(text(join(dir, "pg-live.json"))).toContain("872364203");
});

it("週期快照寫入 pg-live.json", async () => {
  const dir = scratch();
  const stop = startActivityLoop(dir, async () => ({
    activity: [{ query: "SELECT pg_advisory_lock($1)", state: "active", wait_event: null }],
    locks: [{ objid: 872364201, locktype: "advisory", granted: true }],
  }));
  try {
    await waitUntil(() => existsSync(join(dir, "pg-live.json")), 1000);
    expect(text(join(dir, "pg-live.json"))).toContain("pg_advisory_lock");
    expect(text(join(dir, "pg-live.json"))).toContain("872364201");
  } finally { stop(); }
});

it("快照卡住時，TERM 仍以 143 結束", async () => {
  const dir = scratch();
  const mod = JSON.stringify(resolve(__dirname, "../live-report.mjs"));
  const ready = join(dir, "ready");
  const childPath = join(dir, "hang.mjs");
  writeFileSync(childPath, `import { writeFileSync } from "node:fs";
import { installKillSnapshot } from ${mod};
installKillSnapshot(${JSON.stringify(dir)}, () => new Promise(() => {}));
writeFileSync(${JSON.stringify(ready)}, "1");
setInterval(() => {}, 1000);
`);
  const child = spawn(process.execPath, guardedNodeArgs([childPath]), { stdio: "ignore" });
  trackKid(child);
  expect(await waitUntil(() => existsSync(ready), 2000)).toBe(true);
  stopChild(child, "SIGTERM");
  const exit = await Promise.race([once(child, "exit").then(([code]) => code), delay(4000).then(() => "timeout")]);
  expect(exit).toBe(143);
});

it("週期快照丟錯時寫進檔案，不會變成未處理的 rejection", async () => {
  const dir = scratch();
  const unhandled: unknown[] = [];
  const onUnhandled = (err: unknown) => { unhandled.push(err); };
  process.on("unhandledRejection", onUnhandled);
  const stop = startActivityLoop(dir, async () => { throw new Error("snap-boom"); });
  try {
    expect(await waitUntil(() => existsSync(join(dir, "pg-live.json")), 1000)).toBe(true);
    await delay(30);
    expect(unhandled).toEqual([]);
    expect(text(join(dir, "pg-live.json"))).toContain("snap-boom");
  } finally {
    stop();
    process.off("unhandledRejection", onUnhandled);
  }
});

it("週期快照的計時器不留住行程", async () => {
  const dir = scratch();
  const mod = JSON.stringify(resolve(__dirname, "../live-report.mjs"));
  const childPath = join(dir, "loop.mjs");
  writeFileSync(childPath, `import { startActivityLoop } from ${mod};
startActivityLoop(${JSON.stringify(dir)}, async () => ({ activity: [], locks: [] }));
`);
  const child = spawn(process.execPath, guardedNodeArgs([childPath]), { stdio: "ignore" });
  trackKid(child);
  const exited = await Promise.race([once(child, "exit").then(() => true), delay(2000).then(() => false)]);
  expect(exited).toBe(true);
});

it("部分報告含仍在跑的測試與 activity", () => {
  const dir = scratch();
  writeRunning(dir, ["file > stuck"]);
  writeSnapshot(dir, { activity: [{ query: "INSERT", wait_event: null, application_name: "" }], locks: [] });
  const partial = formatPartial(dir);
  expect(partial).toContain("file > stuck");
  expect(partial).toContain("INSERT");
});

it("dump-partial 印出仍在跑的測試與 pg 快照", () => {
  const dir = scratch();
  writeRunning(dir, ["file > stuck"]);
  writeSnapshot(dir, { activity: [{ query: "INSERT", wait_event: null }], locks: [] });
  const dumped = spawnSync("bash", [resolve(__dirname, "../dump-partial.sh"), dir], { encoding: "utf8", env: guardEnv(process.env) });
  expect(dumped.status).toBe(0);
  expect(dumped.stdout).toContain("file > stuck");
  expect(dumped.stdout).toContain("INSERT");
});

it("必跑腳本接上 live reporter，被殺時會印部分報告", () => {
  const tests = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  const required = readFileSync(resolve(__dirname, "../required.sh"), "utf8");
  expect(tests).toContain("--reporter=./scripts/vitest-live-reporter.mjs");
  expect(tests).toContain("formatPartial(");
  expect(required).toContain("dump-partial.sh");
  expect(required).toContain("TERM");
});

it("錯誤快照不蓋掉上一份有效的 pg-live", () => {
  const dir = scratch();
  writeSnapshot(dir, { activity: [{ query: "kept-row" }], locks: [] });
  writeSnapshot(dir, { error: "the database system is shutting down", activity: [], locks: [] });
  const live = text(join(dir, "pg-live.json"));
  expect(live).toContain("kept-row");
  expect(live).not.toContain("shutting down");
});

it("TERM 時資料庫正在關機，印出的仍是上一份有效快照", async () => {
  const dir = scratch();
  writeSnapshot(dir, {
    activity: [{ pid: 7, query: "INSERT INTO case_hits SELECT 'kept-row'" }],
    locks: [{ pid: 7, objid: 872364203 }],
  });
  const mod = JSON.stringify(resolve(__dirname, "../live-report.mjs"));
  const ready = join(dir, "ready");
  const childPath = join(dir, "child.mjs");
  writeFileSync(childPath, `import { writeFileSync } from "node:fs";
import { installKillSnapshot } from ${mod};
installKillSnapshot(${JSON.stringify(dir)}, async () => { throw new Error("the database system is shutting down"); });
writeFileSync(${JSON.stringify(ready)}, "1");
setInterval(() => {}, 1000);
`);
  const child = spawn(process.execPath, guardedNodeArgs([childPath]), { stdio: "ignore" });
  trackKid(child);
  expect(await waitUntil(() => existsSync(ready), 2000)).toBe(true);
  stopChild(child, "SIGTERM");
  expect(await Promise.race([once(child, "exit").then(() => true), delay(3000).then(() => false)])).toBe(true);
  const live = text(join(dir, "pg-live.json"));
  expect(live).toContain("kept-row");
  expect(live).not.toContain("shutting down");
  const dumped = spawnSync("bash", [resolve(__dirname, "../dump-partial.sh"), dir], { encoding: "utf8", env: guardEnv(process.env) });
  expect(dumped.stdout).toContain("kept-row");
});

const TERM_CHILD = `import { existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
writeFileSync(process.env.READY_FILE, "1");
const deadline = Date.now() + 3000;
const waitGo = new Promise((ok) => {
  const t = setInterval(() => {
    if (existsSync(process.env.GO_FILE) || Date.now() > deadline) { clearInterval(t); ok(); }
  }, 10);
});
waitGo.then(() => {
  const pg = createRequire(process.env.REQUIRE_FROM)("pg");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 1000 });
  client.on("error", () => {});
  return client.connect().then(() => client.query("select pg_sleep(0.4)")).then(() => client.end());
}).then(() => { writeFileSync(process.env.SNAP_FILE, "ok"); process.exit(0); })
  .catch((err) => { writeFileSync(process.env.SNAP_FILE, "fail " + err.message); process.exit(1); });
const parent = process.ppid;
const endBy = Date.now() + 20000;
setInterval(() => { if (process.ppid !== parent || Date.now() > endBy) process.exit(0); }, 50);
`;

it("SIGTERM 等快照連線成功後才關 postgres，並刪掉 sd-pg 目錄", async () => {
  const base = scratch();
  const snap = join(base, "snap");
  const ready = join(base, "ready");
  const go = join(base, "go");
  const script = join(base, "child.mjs");
  writeFileSync(script, TERM_CHILD);
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: base, SNAP_FILE: snap, READY_FILE: ready, GO_FILE: go, REQUIRE_FROM: join(ROOT, "package.json") };
  delete env.DATABASE_URL;
  const child = spawn(process.execPath, guardedNodeArgs([resolve(ROOT, "scripts/with-pg.mjs"), process.execPath, script]), {
    cwd: ROOT, env, detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  trackKid(child);
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", () => {});
  expect(await waitUntil(() => existsSync(ready), 20000)).toBe(true);
  // 只放行自己派出的 with-pg 物件，不能再對程序群組送信號。快照先開始，SIGTERM 必須等它連完。
  writeFileSync(go, "1");
  stopChild(child, "SIGTERM");
  const exit = await Promise.race([once(child, "exit").then(([code]) => code), delay(8000).then(() => "timeout")]);
  expect(exit).toBe(143);
  expect(text(snap)).toBe("ok");
  const left = existsSync(base) ? readdirSync(base).filter((name) => name.startsWith("sd-pg-")) : ["missing"];
  expect(left).toEqual([]);
});

type PidProbe = { stat?: string | null; killSaysAlive?: boolean };

/** /proc/<pid>/stat 第 3 欄。comm 可含括號，從最後一個 ')' 後面切。切不出來回 null。 */
function procStatState(stat: string | null): string | null {
  if (stat === null) return null;
  const end = stat.lastIndexOf(")");
  if (end < 0) return null;
  const field = stat.slice(end + 1).trim().split(/\s+/, 1)[0];
  if (!field || !/^[A-Za-z]$/.test(field)) return null;
  return field;
}

function readProcStat(pid: number): string | null {
  try {
    return readFileSync(join("/proc", String(pid), "stat"), "utf8");
  } catch {
    return null;
  }
}

function killProbe(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function probedStat(pid: number, probe?: PidProbe): string | null {
  if (!probe || !("stat" in probe)) return readProcStat(pid);
  return typeof probe.stat === "string" ? probe.stat : null;
}

function probedKill(pid: number, probe?: PidProbe): boolean {
  if (!probe || !("killSaysAlive" in probe)) return killProbe(pid);
  return probe.killSaysAlive === true;
}

// 狀態 Z 視為已結束。讀不到 stat、或切不出單一字母狀態時，沿用 kill(pid, 0)。
function pidStillTracked(stat: string | null, killSaysAlive: boolean): boolean {
  if (procStatState(stat) === "Z") return false;
  return killSaysAlive;
}

function pidAlive(pid: number, probe?: PidProbe): boolean {
  return pidStillTracked(probedStat(pid, probe), probedKill(pid, probe));
}

it("proc stat 狀態從最後一個右括號後面切", () => {
  expect(procStatState("4242 (my (weird) proc) Z 1 4242 4242\n")).toBe("Z");
  expect(procStatState("2219 (we)ird) Z 2218 1 1\n")).toBe("Z");
  expect(procStatState("9 (Z) S 1\n")).toBe("S");
  expect(procStatState("7 (comm)  S  1\n")).toBe("S");
  expect(procStatState("7 (comm) R")).toBe("R");
  expect(procStatState(null)).toBeNull();
  expect(procStatState("no close")).toBeNull();
  expect(procStatState("1 (comm)")).toBeNull();
  expect(procStatState("1 (comm) ?? 1")).toBeNull();
});

// comm 裡的 ') Z ' 不是狀態欄。最後一個右括號後面才是 S。
it("活行程 comm 含 ') Z ' 時狀態是 S，pidAlive 仍為真", () => {
  const stat = "77 (a) Z (b) S 1 1\n";
  expect(procStatState(stat)).toBe("S");
  expect(pidAlive(77, { stat, killSaysAlive: true })).toBe(true);
});

it("讀不到 stat 或不是殭屍時，pidAlive 沿用 kill(pid, 0)", () => {
  expect(pidAlive(1, { stat: null, killSaysAlive: true })).toBe(true);
  expect(pidAlive(1, { stat: null, killSaysAlive: false })).toBe(false);
  expect(pidAlive(1, { stat: "1 (comm) S 1 1\n", killSaysAlive: true })).toBe(true);
  expect(pidAlive(1, { stat: "1 (comm) S 1 1\n", killSaysAlive: false })).toBe(false);
  expect(pidAlive(1, { stat: "not a stat", killSaysAlive: false })).toBe(false);
  // comm 裡的 Z 不是狀態欄。狀態是 S 且 kill 成功時仍算活著。
  expect(pidAlive(9, { stat: "9 (Z) S 1\n", killSaysAlive: true })).toBe(true);
});

it("活著的自己不是殭屍", () => {
  const state = procStatState(readProcStat(process.pid));
  expect(state).not.toBeNull();
  expect(state).not.toBe("Z");
  expect(pidAlive(process.pid)).toBe(true);
});

it("不存在的 pid 讀不到 stat，也不算活著", () => {
  const missing = 2_147_483_646;
  expect(readProcStat(missing)).toBeNull();
  expect(pidAlive(missing)).toBe(false);
});

// 實作後 it.fails 已改回 it()。狀態 Z 視為已結束；讀不到 stat 仍看 kill(pid, 0)。
// comm 可含括號，從最後一個 ')' 後面切。注入 killSaysAlive，不靠真的殭屍。
it("comm 含括號的殭屍 stat 要當成已結束", () => {
  const nested = "4242 (my (weird) proc) Z 1 4242 4242\n";
  const embedded = "2219 (we)ird) Z 2218 1 1\n";
  expect(pidAlive(4242, { stat: nested, killSaysAlive: true })).toBe(false);
  expect(pidAlive(2219, { stat: embedded, killSaysAlive: true })).toBe(false);
});

function pidsMentioning(token: string): string[] {
  const hits: string[] = [];
  let entries: string[] = [];
  try { entries = readdirSync("/proc"); } catch { return hits; }
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const cmd = readFileSync(join("/proc", pid, "cmdline"));
      if (cmd.includes(token)) hits.push(pid);
    } catch { /* 已結束或無權限 */ }
  }
  return hits;
}

type KillFn = (pid: number, signal?: NodeJS.Signals | number) => void;

/** 測試行程的 process.kill 被 guard 拒絕。未注入時不送信號，postmaster 交給 reaper。 */
const skipGuardedKill: KillFn = () => undefined;

function killPid(pid: number, kill: KillFn = skipGuardedKill) {
  try { kill(-pid, 0); } catch { return; }
  kill(-pid, "SIGKILL");
}

// 實作後 it.fails 已改回 it()。清理呼叫子程序自己的 kill，不送負 pid。
it("afterEach 對每個追蹤到的子程序呼叫 stopChild", () => {
  const calls: string[] = [];
  signalTracked([
    { child: { pid: 10, kill: (sig) => { calls.push(`10:${sig}`); return true; } } },
    { child: { pid: 20, kill: (sig) => { calls.push(`20:${sig}`); return true; } } },
  ]);
  expect(calls).toEqual(["10:SIGKILL", "20:SIGKILL"]);
});

// 實作後 it.fails 已改回 it()。afterEach 走 signalTracked。
it("afterEach 用 signalTracked 收掉追蹤到的子程序", () => {
  const src = readFileSync(resolve(__dirname, "ci-hang.test.ts"), "utf8");
  const wired = "signalTracked(trackedKids())";
  expect(src.split(wired).length).toBe(3);
  expect(src.includes("group" + "Leader")).toBe(false);
  expect(src.match(/detached:\s+true/g)?.length).toBe(3);
});

// 實作後 it.fails 已改回 it()。群組殺失敗就丟出，不退回殺單一 pid。
it("killPid 群組殺失敗時不退回單一 pid", () => {
  const calls: Array<[number, NodeJS.Signals | number | undefined]> = [];
  const kill: KillFn = (pid, signal) => {
    calls.push([pid, signal]);
    if (signal === "SIGKILL") throw new Error("group-fail");
  };
  let thrown = "";
  try { killPid(4242, kill); } catch (err) { thrown = err instanceof Error ? err.message : String(err); }
  expect(calls).toEqual([[-4242, 0], [-4242, "SIGKILL"]]);
  expect(thrown).toContain("group-fail");
  expect(calls.some(([pid]) => pid === 4242)).toBe(false);
});

function killPostmaster(base: string, kill: KillFn = skipGuardedKill): Error[] {
  const errors: Error[] = [];
  if (!existsSync(base)) return errors;
  for (const name of readdirSync(base)) {
    if (!name.startsWith("sd-pg-")) continue;
    const pidFile = join(base, name, "data", "postmaster.pid");
    try {
      if (existsSync(pidFile)) {
        const pid = Number(readFileSync(pidFile, "utf8").split("\n")[0]);
        if (pid) killPid(pid, kill);
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      errors.push(error);
      console.error(error);
    }
    rmSync(join(base, name), { recursive: true, force: true });
  }
  return errors;
}

// 實作後 it.fails 已改回 it()。沒注入時不呼叫 process.kill，目錄仍刪。postmaster 由 reaper 收。
it("killPid 與 killPostmaster 預設不呼叫 process.kill", () => {
  const base = scratch();
  mkdirSync(join(base, "sd-pg-a", "data"), { recursive: true });
  writeFileSync(join(base, "sd-pg-a", "data", "postmaster.pid"), "4242\n");
  const seen: string[] = [];
  const real = process.kill;
  process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
    seen.push(`${pid}:${String(signal)}`);
    return true;
  }) as typeof process.kill;
  try {
    killPid(4242);
    expect(seen).toEqual([]);
    const errors = killPostmaster(base);
    expect(errors).toEqual([]);
    expect(seen).toEqual([]);
    expect(existsSync(join(base, "sd-pg-a"))).toBe(false);
  } finally {
    process.kill = real;
  }
});

// 實作後 it.fails 已改回 it()。群組殺的錯記下來，不蓋掉原本的斷言，目錄仍刪。
it("killPostmaster 記下群組殺錯誤，不蓋掉斷言，目錄仍刪", () => {
  const base = scratch();
  for (const name of ["sd-pg-a", "sd-pg-b"]) {
    mkdirSync(join(base, name, "data"), { recursive: true });
    writeFileSync(join(base, name, "data", "postmaster.pid"), "4242\n");
  }
  const kill: KillFn = (_pid, signal) => {
    if (signal === "SIGKILL") throw new Error("group-fail");
  };
  let seen = "";
  try {
    try { throw new Error("assertion-failed"); }
    finally {
      const errors = killPostmaster(base, kill);
      expect(errors).toHaveLength(2);
      expect(errors.every((err) => err.message === "group-fail")).toBe(true);
    }
  } catch (err) {
    seen = err instanceof Error ? err.message : String(err);
  }
  expect(seen).toBe("assertion-failed");
  expect(existsSync(join(base, "sd-pg-a"))).toBe(false);
  expect(existsSync(join(base, "sd-pg-b"))).toBe(false);
});

// 實作後 it.fails 已改回 it()。父程序消失或超過期限時，child.mjs 自己結束。
it("with-pg 被 SIGKILL 後清掉孤兒 postgres 與 sd-pg 目錄", async () => {
  const base = scratch();
  const ready = join(base, "ready");
  const script = join(base, "child.mjs");
  writeFileSync(script, `import { writeFileSync } from "node:fs";
writeFileSync(process.env.READY_FILE, "1");
const parent = process.ppid;
const endBy = Date.now() + 20000;
setInterval(() => { if (process.ppid !== parent || Date.now() > endBy) process.exit(0); }, 50);
`);
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: base, READY_FILE: ready };
  delete env.DATABASE_URL;
  const child = spawn(process.execPath, guardedNodeArgs([resolve(ROOT, "scripts/with-pg.mjs"), process.execPath, script]), {
    cwd: ROOT, env, detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  trackKid(child);
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", () => {});
  let token = "";
  let postmaster = 0;
  try {
    expect(await waitUntil(() => existsSync(ready), 20000)).toBe(true);
    const names = readdirSync(base).filter((name) => name.startsWith("sd-pg-"));
    expect(names).toHaveLength(1);
    token = names[0]!;
    postmaster = Number(readFileSync(join(base, token, "data", "postmaster.pid"), "utf8").split("\n")[0]);
    expect(postmaster).toBeGreaterThan(0);
    expect(pidAlive(postmaster)).toBe(true);
    const inner = pidsMentioning(script);
    expect(inner.length).toBeGreaterThan(0);
    stopChild(child, "SIGKILL");
    const cleaned = await waitUntil(() => {
      const left = readdirSync(base).filter((name) => name.startsWith("sd-pg-"));
      const innerDead = inner.every((pid) => !pidAlive(Number(pid)));
      return left.length === 0 && !pidAlive(postmaster) && pidsMentioning(token).length === 0 && innerDead;
    }, 3000);
    expect(cleaned).toBe(true);
    for (const pid of inner) expect(pidAlive(Number(pid))).toBe(false);
  } finally {
    killPostmaster(base);
  }
});

it("子行程被信號殺掉時不以 0 收場", async () => {
  const code = await runChild(process.execPath, guardedNodeArgs(["-e", "process.kill(process.pid, 'SIGKILL')"]), { ...process.env, SD_KILL_ALLOW: "self" });
  expect(code).not.toBe(0);
});

it("spawn 失敗時不以 0 收場", async () => {
  const code = await runChild("/tmp/sd-no-such-bin-m5", [], process.env);
  expect(code).not.toBe(0);
});

it("退出碼是 null 時不以 0 收場", () => {
  const src = readFileSync(resolve(__dirname, "../run-child.mjs"), "utf8");
  const matched = src.match(/signal \? (\d+) : code \?\? (\d+)/);
  expect(matched?.[1]).toBe("1");
  expect(matched?.[2]).toBe("1");
});

it("query 截到約 200 字並遮罩字面值", async () => {
  const secret = "secret-token";
  const snap = await readServerSnapshot(async () => ({ rows: [{ query: `SELECT '${secret}', ${"Q".repeat(180)}` }] }));
  const query = String(snap.activity[0].query);
  expect(query).not.toContain(secret);
  expect(query).toContain("'?'");
  expect(query.length).toBeLessThanOrEqual(200);
});

it("快照 SQL 先取 2000 字，遮罩後才截到 200", async () => {
  const seen: string[] = [];
  await readServerSnapshot(async (sql) => { seen.push(sql); return { rows: [] }; });
  expect(seen[0]).toContain("left(query, 2000)");
  expect(seen[0]).not.toMatch(/left\(query, 200\)/);
});

async function maskedQuery(query: string) {
  const snap = await readServerSnapshot(async () => ({ rows: [{ query }] }));
  return String(snap.activity[0].query);
}

it("沒有密文的長查詢也截到 200 字", async () => {
  const out = await maskedQuery(`SELECT ${"Q".repeat(400)}`);
  expect(out.length).toBe(200);
  expect(out.startsWith("SELECT ")).toBe(true);
});

it("截斷切在字串中間時不會留下 SECRET_TRUNC", async () => {
  const raw = `${"Q".repeat(180)}'SECRET_TRUNC_${"Y".repeat(80)}`;
  expect(raw.slice(0, 200)).toContain("SECRET_TRUNC");
  const out = await maskedQuery(raw);
  expect(out).not.toContain("SECRET_TRUNC");
  expect(out.length).toBeLessThanOrEqual(200);
});

it("E 字串的反斜線引號不會讓 SECRET 漏出", async () => {
  const out = await maskedQuery("SELECT E'abc\\'SECRET'");
  expect(out).not.toContain("SECRET");
  expect(out).toContain("E'?'");
});

it("美元引號 $$SECRET$$ 會被遮住", async () => {
  expect(await maskedQuery("SELECT $$SECRET$$")).toBe("SELECT $$?$$");
});

it("帶標籤的美元引號 $tag$SECRET$tag$ 會被遮住", async () => {
  expect(await maskedQuery("SELECT $tag$SECRET$tag$")).toBe("SELECT $tag$?$tag$");
});

it("數字字面值會被遮住", async () => {
  expect(await maskedQuery("SELECT 4111111111111111")).toBe("SELECT ?");
});

it("沒閉合的引號遮到結尾", async () => {
  expect(await maskedQuery("SELECT 'SECRET")).toBe("SELECT '?'");
});

it("行註解裡的引號不會讓 SECRET_AFTER 露出", async () => {
  const out = await maskedQuery("-- it's\nSELECT 'SECRET_AFTER'");
  expect(out).not.toContain("SECRET_AFTER");
  expect(out).not.toContain("it's");
});

it("區塊註解裡的引號不會讓 SECRET_B2 露出", async () => {
  const out = await maskedQuery("/* don't */ SELECT 'SECRET_B2'");
  expect(out).not.toContain("SECRET_B2");
  expect(out).not.toContain("don't");
  expect(await maskedQuery("/* hunter2")).not.toContain("hunter2");
});

it("巢狀區塊註解不會在第一個結束處露出 hunter2", async () => {
  const out = await maskedQuery("/* a /* b */ 'x */ … pw='hunter2'");
  expect(out).not.toContain("hunter2");
});

it("巢狀區塊註解把 SECRET 留在註解裡", async () => {
  const out = await maskedQuery("/* /* */ SECRET */");
  expect(out).not.toContain("SECRET");
});

it("雙引號識別字裡的引號不會讓 SECRET_DQ 露出", async () => {
  const out = await maskedQuery("SELECT \"we'ird\", 'SECRET_DQ'");
  expect(out).not.toContain("SECRET_DQ");
  expect(out).toContain("\"we'ird\"");
  const escaped = await maskedQuery("SELECT \"we\"\"ird\", 'SECRET_DQ'");
  expect(escaped).toContain("\"we\"\"ird\"");
  expect(escaped).not.toContain("SECRET_DQ");
});

it("行註解整段遮掉", async () => {
  const out = await maskedQuery("SELECT 1 -- password hunter2");
  expect(out).not.toContain("hunter2");
  expect(out).not.toContain("password");
});

it("十六進位與指數整段遮成問號，識別字裡的數字保留", async () => {
  const nums = await maskedQuery("SELECT 0xFF, 1e10, 1.5E-3");
  expect(nums).not.toContain("FF");
  expect(nums).not.toContain("e10");
  expect(nums).not.toContain("E-3");
  const ids = await maskedQuery("SELECT table1, col_2");
  expect(ids).toContain("table1");
  expect(ids).toContain("col_2");
});

it("快照 SQL 先取 2000 字再遮罩", async () => {
  const seen: string[] = [];
  await readServerSnapshot(async (sql) => { seen.push(sql); return { rows: [] }; });
  expect(seen[0]).toContain("left(query, 2000)");
});

it("快照先讀 activity，不先取 advisory lock", async () => {
  const seen: string[] = [];
  await readServerSnapshot(async (sql) => { seen.push(sql); return { rows: [] }; });
  expect(seen[0]).toContain("pg_stat_activity");
  expect(seen.join("\n")).not.toMatch(/pg_advisory_(xact_)?lock\s*\(/);
});

it("快照連線有 statement、query、connection 逾時", () => {
  const src = readFileSync(resolve(__dirname, "../live-report.mjs"), "utf8");
  expect(src).toContain("connectionTimeoutMillis: 1000");
  expect(src).toContain("statement_timeout: 1000");
  expect(src).toContain("query_timeout: 1000");
});

it("connect 失敗仍 end，且 Client 聽 error", async () => {
  const events: string[] = [];
  let ended = false;
  const client = {
    on(event: string) { events.push(event); },
    async connect() { throw new Error("down"); },
    async query() { return { rows: [] }; },
    async end() { ended = true; },
  };
  await expect(captureActivity("postgres://ci@127.0.0.1:1/sd", () => client)).rejects.toThrow("down");
  expect(ended).toBe(true);
  expect(events).toContain("error");
});

it("快照用完會關掉連線", async () => {
  let ended = false;
  const client = {
    on() {},
    async connect() {},
    async query() { return { rows: [] }; },
    async end() { ended = true; },
  };
  await captureActivity("postgres://ci@127.0.0.1:1/sd", () => client);
  expect(ended).toBe(true);
});

it("第 2 輪跑前刪掉舊報告，退出碼非 0 且報告成功時不當通過", () => {
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  const body = src.slice(src.indexOf("function run"), src.indexOf("const a = run"));
  const dropAt = body.indexOf("discardReport(");
  expect(dropAt).toBeGreaterThanOrEqual(0);
  expect(dropAt).toBeLessThan(body.indexOf("execFileSync"));
  expect(src).toContain("round2ExitContradicts(");
});

it("第 2 輪退出碼非 0 或報告不是成功時，失敗數 0 也要失敗", async () => {
  const mod = await import("../tests.mjs");
  expect(mod.round2ExitContradicts(true, true, 0)).toBe(true);
  expect(mod.round2ExitContradicts(true, false, 0)).toBe(true);
  expect(mod.round2ExitContradicts(false, false, 0)).toBe(true);
  expect(mod.round2ExitContradicts(false, true, 0)).toBe(false);
  expect(mod.round2ExitContradicts(true, true, 2)).toBe(true);
});

it("numFailedTests 為 1 且該筆是 FLAKY 時放行", async () => {
  const mod = await import("../tests.mjs");
  const name = "suite > one";
  const explained = mod.flakyExplainedCount(new Map([[name, "failed"]]), new Map([[name, "passed"]]), new Set([name]));
  expect(explained).toBe(1);
  expect(mod.round2ExitContradicts(true, false, 1, explained)).toBe(false);
});

it("numFailedTests 為 2 但只有 1 筆可對應 FLAKY 時失敗", async () => {
  const mod = await import("../tests.mjs");
  const flaky = new Set(["suite > one"]);
  const other = new Map([["suite > one", "passed"], ["suite > two", "failed"]]);
  const onlyOne = new Map([["suite > one", "failed"]]);
  const both = new Map([["suite > one", "failed"], ["suite > two", "failed"]]);
  expect(mod.flakyExplainedCount(onlyOne, other, flaky)).toBe(1);
  expect(mod.round2ExitContradicts(true, false, 2, 1)).toBe(true);
  expect(mod.flakyExplainedCount(both, other, flaky)).toBe(1);
  expect(mod.round2ExitContradicts(true, false, 2, 1)).toBe(true);
});

it("第 2 輪用報告的 numFailedTests 對可解釋的 FLAKY", () => {
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  expect(src).toContain("numFailedTests: Number(r.numFailedTests) || 0");
  expect(src).toContain("flakyExplainedCount(b.m, a.m, flaky)");
  expect(src).toContain("loadRoundReport(");
  expect(src).toContain("round2ReportFails(");
  expect(src).toContain("classifyRounds(a.m, b.m)");
  expect(src).toContain("loadUnhandled(unhandledOut, startedAt)");
  expect(src).toContain("coverageBelow(");
  expect(src).not.toContain("round2ExitContradicts(b.exitFail, b.ok, failed.length)");
});

it("失敗對應必須是檔案加完整測試名稱，筆數要等於 numFailedTests", async () => {
  const mod = await import("../tests.mjs");
  const full = "Group case";
  const idA = mod.failureIdentity(`${process.cwd()}/apps/a.test.ts`, full);
  const idB = mod.failureIdentity(`${process.cwd()}/apps/b.test.ts`, full);
  expect(idA).toBe("apps/a.test.ts > Group case");
  expect(idB).not.toBe(idA);
  const report = {
    success: false,
    numFailedTests: 1,
    testResults: [{ name: `${process.cwd()}/apps/a.test.ts`, status: "failed", assertionResults: [{ fullName: full, status: "failed" }] }],
  };
  expect(mod.round2ReportFails(true, report, new Map([[idB, "passed"]]), new Set([idA, idB]))).toBe(true);
  expect(mod.round2ReportFails(true, report, new Map([[idA, "passed"]]), new Set([idA]))).toBe(false);
  expect(mod.round2ReportFails(true, { ...report, numFailedTests: 2 }, new Map([[idA, "passed"]]), new Set([idA]))).toBe(true);
});

it("報告沒有逐筆結果時無法對應，另一輪通過才算 FLAKY", async () => {
  const mod = await import("../tests.mjs");
  expect(mod.round2ReportFails(true, { success: false, numFailedTests: 1 }, new Map(), new Set())).toBe(true);
  const id = mod.failureIdentity("apps/a.test.ts", "Group case");
  const report = {
    success: false,
    numFailedTests: 1,
    testResults: [{ name: "apps/a.test.ts", status: "failed", assertionResults: [{ fullName: "Group case", status: "failed" }] }],
  };
  expect(mod.round2ReportFails(true, report, new Map([[id, "failed"]]), new Set([id]))).toBe(true);
  expect(mod.round2ReportFails(true, report, new Map([[id, "passed"]]), new Set([id]))).toBe(false);
});

it("suite 層級錯誤即使其餘是 FLAKY 也失敗", async () => {
  const mod = await import("../tests.mjs");
  const id = mod.failureIdentity("apps/a.test.ts", "Group case");
  const flakyCase = { name: "apps/a.test.ts", status: "failed", assertionResults: [{ fullName: "Group case", status: "failed" }] };
  const other = new Map([[id, "passed"]]);
  const flaky = new Set([id]);
  const imported = {
    success: false,
    numFailedTests: 1,
    testResults: [flakyCase, { name: "apps/b.test.ts", status: "failed", assertionResults: [], message: "Failed to import" }],
  };
  expect(mod.round2ReportFails(true, imported, other, flaky)).toBe(true);
});

it("第 1 輪 failed、第 2 輪缺席不算 FLAKY 且要失敗", async () => {
  const mod = await import("../tests.mjs");
  const id = "apps/a.test.ts > case";
  const out = mod.classifyRounds(new Map([[id, "failed"]]), new Map());
  expect(out.flaky).not.toContain(id);
  expect(out.failed).toContain(id);
  expect(mod.gateStops({ failedCount: out.failed.length, coverageFail: false, unhandled: false, total: 1, round2Lie: false })).toBe(true);
});

it("第 1 輪 passed、第 2 輪缺席或 skipped 不寫入 FLAKY", async () => {
  const mod = await import("../tests.mjs");
  const id = "apps/a.test.ts > case";
  const absent = mod.classifyRounds(new Map([[id, "passed"]]), new Map());
  const skipped = mod.classifyRounds(new Map([[id, "passed"]]), new Map([[id, "skipped"]]));
  expect(absent.flaky).not.toContain(id);
  expect(skipped.flaky).not.toContain(id);
  expect(absent.failed).toContain(id);
  expect(skipped.failed).toContain(id);
});

function unhandledFixture() {
  const root = scratchReports("unhandled-");
  writeFileSync(join(root, "leak.test.ts"), "import { expect, it } from \"vitest\";\nit(\"ok\", () => { expect(1).toBe(1); });\nPromise.reject(new Error(\"boom-top\"));\n");
  writeFileSync(join(root, "vitest.config.ts"), withWorkerExec("import { defineConfig } from \"vitest/config\";\nexport default defineConfig({ test: { include: [\"leak.test.ts\"], watch: false, fileParallelism: false } });\n"));
  const countFile = join(root, "live", "unhandled.json");
  const json = join(root, "out.json");
  const started = Date.now();
  const r = spawnVitest([
    resolve(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--root", root, "--config", join(root, "vitest.config.ts"),
    "--reporter=json", `--reporter=${resolve(__dirname, "../vitest-live-reporter.mjs")}`, `--outputFile=${json}`,
  ], { ...process.env, LIVE_REPORT_DIR: join(root, "live"), UNHANDLED_REPORT: countFile });
  return { r, json, countFile, started };
}

it("真實 vitest 的未處理 rejection 寫進獨立檔", () => {
  const { r, json, countFile } = unhandledFixture();
  expect(r.status, r.stdout + r.stderr).not.toBe(0);
  const report = JSON.parse(text(json));
  expect(report.success).toBe(true);
  expect(report.numFailedTests).toBe(0);
  expect(report.unhandledErrors).toBeUndefined();
  expect(text(countFile)).toContain("\"count\":1");
});

it("未處理錯誤檔缺、壞或舊就失敗", async () => {
  const mod = await import("../tests.mjs");
  const dir = scratch();
  expect(mod.loadUnhandled(join(dir, "missing.json"), Date.now()).ok).toBe(false);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{");
  expect(mod.loadUnhandled(bad, 0).ok).toBe(false);
  const old = join(dir, "old.json");
  writeFileSync(old, "{\"count\":0}\n");
  utimesSync(old, 1, 1);
  expect(mod.loadUnhandled(old, Date.now()).ok).toBe(false);
});

it("未處理錯誤加上一筆 FLAKY 時退出碼不是 0", async () => {
  const mod = await import("../tests.mjs");
  const { countFile } = unhandledFixture();
  const count = JSON.parse(text(countFile)).count;
  const id = "apps/a.test.ts > case";
  const out = mod.classifyRounds(new Map([[id, "failed"]]), new Map([[id, "passed"]]));
  expect(out.failed).not.toContain(id);
  expect(count).toBeGreaterThan(0);
  expect(mod.gateStops({ failedCount: out.failed.length, coverageFail: false, unhandled: count > 0, total: 1, round2Lie: false })).toBe(true);
});

it("主程式讀未處理錯誤檔，不再看報告裡的 unhandledErrors", () => {
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  expect(src).toContain("loadUnhandled(unhandledOut, startedAt)");
  expect(src).toContain("UNHANDLED_REPORT: unhandledOut");
  expect(src).toContain("discardReport(unhandledOut)");
  expect(src).not.toContain("hasUnhandled(a.report)");
  expect(src).not.toContain("report.unhandledErrors");
});

function passedRun(unhandled: { ok: boolean; count: number } = { ok: true, count: 0 }) {
  return {
    m: new Map([["apps/a.test.ts > steady", "passed"]]),
    exitFail: false,
    ok: true,
    numFailedTests: 0,
    report: {
      success: true,
      numFailedTests: 0,
      testResults: [{ name: "apps/a.test.ts", status: "passed", assertionResults: [{ fullName: "steady", status: "passed" }] }],
    },
    unhandled,
    suite: { ok: true, count: 0 },
    startedAt: Date.now() - 5000,
  };
}

function freshSummary() {
  const summary = join(scratch(), "summary.json");
  const total = { lines: { pct: 100 }, statements: { pct: 100 }, functions: { pct: 100 }, branches: { pct: 100 } };
  writeFileSync(summary, `${JSON.stringify({ startTime: Date.now(), total })}\n`);
  return summary;
}

it("第 1 輪未處理錯誤檔的結果會讓 judge 停下", async () => {
  const mod = await import("../tests.mjs");
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  expect(src).toContain("const unhandled = loadUnhandled(unhandledOut, startedAt)");
  expect(src).toContain("unhandledFails(a.unhandled)");
  const outcome = mod.judge(passedRun({ ok: true, count: 1 }), passedRun(), freshSummary());
  expect(outcome.stop).toBe(true);
  expect(outcome.notes.join("\n")).toContain("第 1 輪有未處理錯誤");
});

it("第 2 輪未處理錯誤檔的結果會讓 judge 停下", async () => {
  const mod = await import("../tests.mjs");
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  expect(src).toContain("unhandledFails(b.unhandled)");
  const outcome = mod.judge(passedRun(), passedRun({ ok: true, count: 1 }), freshSummary());
  expect(outcome.stop).toBe(true);
});

it("第 2 輪的未處理錯誤印成第 2 輪", async () => {
  const mod = await import("../tests.mjs");
  const only2 = mod.judge(passedRun(), passedRun({ ok: true, count: 1 }), freshSummary());
  const notes2 = only2.notes.join("\n");
  expect(notes2).toContain("第 2 輪有未處理錯誤");
  expect(notes2).not.toContain("第 1 輪有未處理錯誤");
  const only1 = mod.judge(passedRun({ ok: true, count: 1 }), passedRun(), freshSummary());
  const notes1 = only1.notes.join("\n");
  expect(notes1).toContain("第 1 輪有未處理錯誤");
  expect(notes1).not.toContain("第 2 輪有未處理錯誤");
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  expect(src).toContain("❌ 第 2 輪有未處理錯誤");
});

it("judge 會讀傳入的覆蓋率摘要", () => {
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  expect(src).toContain("loadRoundCoverage(a, coveragePath)");
});

function settleIo(coveragePath?: string) {
  const logs: string[] = [];
  const errors: string[] = [];
  const files = new Map<string, string>();
  return {
    logs,
    errors,
    files,
    reportDir: "reports",
    coveragePath,
    error: (msg: string) => { errors.push(msg); },
    log: (msg: string) => { logs.push(msg); },
    writeFile: (path: string, body: string) => { files.set(path, body); },
  };
}

it("報告缺欄時，逐筆對不上 FLAKY 就停下", async () => {
  const mod = await import("../tests.mjs");
  const b = passedRun();
  b.report = { success: true, numFailedTests: 0 };
  const out = mod.judge(passedRun(), b, freshSummary());
  expect(out.stop).toBe(true);
  expect(out.notes.join("\n")).toContain("第 2 輪退出碼非 0 或報告不是成功");
});

it("同名失敗被合併時，筆數對不上就停下", async () => {
  const mod = await import("../tests.mjs");
  const id = "apps/a.test.ts > case";
  const a = passedRun();
  a.m = new Map([["apps/a.test.ts > steady", "passed"], [id, "passed"]]);
  const b = passedRun();
  b.m = new Map([["apps/a.test.ts > steady", "passed"], [id, "failed"]]);
  b.ok = false;
  b.exitFail = true;
  b.numFailedTests = 2;
  b.report = {
    success: false,
    numFailedTests: 2,
    testResults: [{
      name: "apps/a.test.ts",
      status: "failed",
      assertionResults: [
        { fullName: "steady", status: "passed" },
        { fullName: "case", status: "failed" },
        { fullName: "case", status: "failed" },
      ],
    }],
  };
  const out = mod.judge(a, b, freshSummary());
  expect(out.flaky.has(id)).toBe(true);
  expect(out.failed).toEqual([]);
  expect(out.stop).toBe(true);
});

it("第 1 輪測試都過但退出碼非 0 時停下", async () => {
  const mod = await import("../tests.mjs");
  const a = passedRun();
  a.exitFail = true;
  a.ok = false;
  const out = mod.judge(a, passedRun(), freshSummary());
  expect(out.failed).toEqual([]);
  expect(out.stop).toBe(true);
  expect(out.notes.join("\n")).toContain("第 1 輪退出碼非 0");
});

it("報告缺了就退出 1，而且不寫 flaky.json", async () => {
  const mod = await import("../tests.mjs");
  const io = settleIo();
  const a = passedRun();
  a.report = null;
  expect(mod.settleMain(a, passedRun(), io)).toBe(1);
  expect(io.files.size).toBe(0);
  expect([...io.errors, ...io.logs].join("\n")).toContain("第 2 輪報告不存在");
});

it("要停下時退出碼是 1", async () => {
  const mod = await import("../tests.mjs");
  const io = settleIo(freshSummary());
  const a = passedRun();
  a.exitFail = true;
  a.ok = false;
  expect(mod.settleMain(a, passedRun(), io)).toBe(1);
});

it("FLAKY 依名稱排序寫進 .ci/flaky.json，可解釋時退出 0", async () => {
  const mod = await import("../tests.mjs");
  const aye = "apps/a.test.ts > aye";
  const zed = "apps/z.test.ts > zed";
  const steady = "apps/a.test.ts > steady";
  const a = passedRun();
  a.m = new Map([[steady, "passed"], [zed, "passed"], [aye, "passed"]]);
  const b = passedRun();
  b.m = new Map([[steady, "passed"], [zed, "failed"], [aye, "failed"]]);
  b.ok = false;
  b.exitFail = true;
  b.numFailedTests = 2;
  b.report = {
    success: false,
    numFailedTests: 2,
    testResults: [
      {
        name: "apps/a.test.ts",
        status: "failed",
        assertionResults: [
          { fullName: "steady", status: "passed" },
          { fullName: "aye", status: "failed" },
        ],
      },
      { name: "apps/z.test.ts", status: "failed", assertionResults: [{ fullName: "zed", status: "failed" }] },
    ],
  };
  const io = settleIo(freshSummary());
  expect(mod.settleMain(a, b, io)).toBe(0);
  expect(io.files.get(".ci/flaky.json")).toBe(`${JSON.stringify([aye, zed], null, 2)}\n`);
  expect(io.logs.join("\n")).toContain(`FLAKY ${2}`);
});

it("覆蓋率摘要缺了或壞了就失敗", async () => {
  const mod = await import("../tests.mjs");
  expect(mod.coverageBelow(null)).toBe(true);
  expect(mod.coverageBelow({})).toBe(true);
  const dir = scratch();
  expect(mod.loadCoverageSummary(join(dir, "missing.json"), Date.now()).ok).toBe(false);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{");
  expect(mod.loadCoverageSummary(bad, 0).ok).toBe(false);
});

it("覆蓋率摘要太舊就失敗", async () => {
  const mod = await import("../tests.mjs");
  const dir = scratch();
  const old = join(dir, "old.json");
  writeFileSync(old, "{\"total\":{\"lines\":{\"pct\":99},\"statements\":{\"pct\":99},\"functions\":{\"pct\":99},\"branches\":{\"pct\":99}}}\n");
  utimesSync(old, 1, 1);
  expect(mod.loadCoverageSummary(old, Date.now()).ok).toBe(false);
  const stamped = join(dir, "stamped.json");
  writeFileSync(stamped, "{\"startTime\":1,\"total\":{\"lines\":{\"pct\":99},\"statements\":{\"pct\":99},\"functions\":{\"pct\":99},\"branches\":{\"pct\":99}}}\n");
  expect(mod.loadCoverageSummary(stamped, Date.now()).ok).toBe(false);
});

it("覆蓋率摘要少欄位或 pct 不是數字就失敗", async () => {
  const mod = await import("../tests.mjs");
  const full = { statements: { pct: 90 }, functions: { pct: 90 }, branches: { pct: 90 } };
  expect(mod.coverageBelow({ total: full })).toBe(true);
  expect(mod.coverageBelow({ total: { ...full, lines: { pct: null } } })).toBe(true);
  expect(mod.coverageBelow({ total: { ...full, lines: { pct: "Unknown" } } })).toBe(true);
  expect(mod.coverageBelow({ total: { ...full, lines: { pct: "96.88" } } })).toBe(true);
});

it("覆蓋率摘要有問題時，一筆 FLAKY 仍要失敗", async () => {
  const mod = await import("../tests.mjs");
  const id = "apps/a.test.ts > case";
  const out = mod.classifyRounds(new Map([[id, "failed"]]), new Map([[id, "passed"]]));
  const coverageFail = mod.coverageBelow(null);
  expect(out.failed).not.toContain(id);
  expect(coverageFail).toBe(true);
  expect(mod.gateStops({ failedCount: out.failed.length, coverageFail, unhandled: false, total: 1, round2Lie: false })).toBe(true);
});

it("主程式有接上覆蓋率摘要檢查", () => {
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  expect(src).toContain("loadCoverageSummary(`reports/coverage-${runMark(runResult.startedAt)}/coverage-summary.json`");
  expect(src).toContain("coverageBelow(coverage.summary)");
});

it("非覆蓋率的非 0 退出碼印中性訊息", async () => {
  const mod = await import("../tests.mjs");
  expect(mod.round1ExitMessage(false, true)).toBe("第 1 輪退出碼非 0");
  expect(mod.round1ExitMessage(true, true)).toContain("覆蓋率低於 70%");
  const src = readFileSync(resolve(__dirname, "../tests.mjs"), "utf8");
  expect(src).toContain("round1ExitMessage(summaryFail, exitFail)");
});

it("第 1 輪 unhandled 或覆蓋率不足時，一筆 FLAKY 仍要失敗", async () => {
  const mod = await import("../tests.mjs");
  const id = "apps/a.test.ts > case";
  const out = mod.classifyRounds(new Map([[id, "failed"]]), new Map([[id, "passed"]]));
  expect(out.flaky).toContain(id);
  expect(out.failed).not.toContain(id);
  const flags = { failedCount: out.failed.length, coverageFail: false, unhandled: true, total: 1, round2Lie: false };
  expect(mod.gateStops(flags)).toBe(true);
  expect(mod.coverageBelow({ total: { lines: { pct: 69 }, statements: { pct: 90 }, functions: { pct: 90 }, branches: { pct: 90 } } })).toBe(true);
  expect(mod.gateStops({ ...flags, unhandled: false, coverageFail: true })).toBe(true);
});

it("第 2 輪報告不存在、解析失敗或是開跑前的舊檔就失敗", async () => {
  const mod = await import("../tests.mjs");
  const dir = scratch();
  expect(mod.loadRoundReport(join(dir, "missing.json"), Date.now()).ok).toBe(false);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{");
  expect(mod.loadRoundReport(bad, 0).ok).toBe(false);
  const old = join(dir, "old.json");
  writeFileSync(old, "{\"success\":true,\"numFailedTests\":0,\"testResults\":[]}");
  utimesSync(old, 1, 1);
  expect(mod.loadRoundReport(old, Date.now()).ok).toBe(false);
  const fresh = join(dir, "fresh.json");
  const now = Date.now();
  writeFileSync(fresh, JSON.stringify({ success: true, numFailedTests: 0, testResults: [], startTime: now }));
  expect(mod.loadRoundReport(fresh, now - 5000).ok).toBe(true);
});

function writeAged(path: string, body: string, mtimeMs: number) {
  writeFileSync(path, body);
  utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
}

// 實作後 it.fails 已改回 it()。mtime 寬限改由 startTime 或路徑上的 run-id 判斷。
it("報告新舊看 startTime 或 run-id，不再放寬 2 秒 mtime", async () => {
  const mod = await import("../tests.mjs");
  const dir = scratch();
  const startedAt = 1_700_000_000_000;
  const round = { success: true, numFailedTests: 0, testResults: [] as unknown[] };
  const total = { lines: { pct: 99 }, statements: { pct: 99 }, functions: { pct: 99 }, branches: { pct: 99 } };
  const mtimeGrace = join(dir, "mtime-grace.json");
  writeAged(mtimeGrace, JSON.stringify(round), startedAt - 1000);
  expect(mod.loadRoundReport(mtimeGrace, startedAt).reason).toBe("stale");
  const early = join(dir, "early.json");
  writeAged(early, JSON.stringify({ ...round, startTime: startedAt - 1000 }), startedAt);
  expect(mod.loadRoundReport(early, startedAt).reason).toBe("stale");
  const byTime = join(dir, "by-time.json");
  writeAged(byTime, JSON.stringify({ ...round, startTime: startedAt }), 1000);
  expect(mod.loadRoundReport(byTime, startedAt - 5000).ok).toBe(true);
  const byPath = join(dir, `report-run-${startedAt}.json`);
  writeAged(byPath, JSON.stringify(round), 1000);
  expect(mod.loadRoundReport(byPath, startedAt).ok).toBe(true);
  const uGrace = join(dir, "u-grace.json");
  writeAged(uGrace, "{\"count\":0}\n", startedAt - 1000);
  expect(mod.loadUnhandled(uGrace, startedAt).reason).toBe("stale");
  const uEarly = join(dir, "u-early.json");
  writeAged(uEarly, JSON.stringify({ count: 0, startTime: startedAt - 1000 }), startedAt);
  expect(mod.loadUnhandled(uEarly, startedAt).reason).toBe("stale");
  const uTime = join(dir, "u-time.json");
  writeAged(uTime, JSON.stringify({ count: 0, startTime: startedAt }), 1000);
  expect(mod.loadUnhandled(uTime, startedAt - 5000).ok).toBe(true);
  const uPath = join(dir, `count-run-${startedAt}.json`);
  writeAged(uPath, "{\"count\":0}\n", 1000);
  expect(mod.loadUnhandled(uPath, startedAt).ok).toBe(true);
  const cGrace = join(dir, "c-grace.json");
  writeAged(cGrace, JSON.stringify({ total }), startedAt - 1000);
  expect(mod.loadCoverageSummary(cGrace, startedAt).reason).toBe("stale");
  const cEarly = join(dir, "c-early.json");
  writeAged(cEarly, JSON.stringify({ startTime: startedAt - 1000, total }), startedAt);
  expect(mod.loadCoverageSummary(cEarly, startedAt).reason).toBe("stale");
  const cTime = join(dir, "c-time.json");
  writeAged(cTime, JSON.stringify({ startTime: startedAt, total }), 1000);
  expect(mod.loadCoverageSummary(cTime, startedAt - 5000).ok).toBe(true);
  const covDir = join(dir, `coverage-run-${startedAt}`);
  mkdirSync(covDir, { recursive: true });
  writeAged(join(covDir, "coverage-summary.json"), JSON.stringify({ total }), 1000);
  expect(mod.loadCoverageSummary(join(covDir, "coverage-summary.json"), startedAt).ok).toBe(true);
  const cfg = readFileSync(resolve(ROOT, "vitest.config.ts"), "utf8");
  expect(cfg).toContain("reportsDirectory: process.env.SD_COVERAGE_DIR || \"reports/coverage\"");
  let coverageDir = "";
  const before = Date.now();
  mod.run(6, true, (_file: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    coverageDir = String(options.env?.SD_COVERAGE_DIR ?? "");
    throw new Error("stop");
  });
  const matched = /^reports\/coverage-run-(\d+)$/.exec(coverageDir);
  expect(matched).not.toBeNull();
  const stamp = Number(matched?.[1]);
  expect(stamp).toBeGreaterThanOrEqual(before);
  expect(stamp).toBeLessThanOrEqual(Date.now());
});

// 正式碼已對。別輪 run-id 再配上不是這輪的 startTime，includes("run-") 會收成這輪。
it("別輪 run-id 且 startTime 不是這輪就判 stale", async () => {
  const mod = await import("../tests.mjs");
  const dir = scratch();
  const startedAt = 1_700_000_000_000;
  const other = join(dir, `report-run-${startedAt + 1}.json`);
  writeAged(other, JSON.stringify({ success: true, numFailedTests: 0, testResults: [], startTime: startedAt - 1000 }), startedAt);
  const loaded = mod.loadRoundReport(other, startedAt);
  expect(loaded.ok).toBe(false);
  expect(loaded.reason).toBe("stale");
});

function placeCoverageRun(reports: string, startedAt: number) {
  const keep = join(reports, `coverage-run-${startedAt}`);
  const old = join(reports, "coverage-run-1600000000000");
  const outside = scratch();
  mkdirSync(keep, { recursive: true });
  mkdirSync(old, { recursive: true });
  const total = { lines: { pct: 99 }, statements: { pct: 99 }, functions: { pct: 99 }, branches: { pct: 99 } };
  writeFileSync(join(keep, "coverage-summary.json"), `${JSON.stringify({ startTime: startedAt, total })}\n`);
  writeFileSync(join(old, "old.txt"), "old");
  writeFileSync(join(outside, "payload"), "keep-this");
  const link = join(reports, "coverage-run-1500000000000");
  symlinkSync(outside, link);
  mkdirSync(join(reports, "coverage"));
  writeFileSync(join(reports, "coverage", "stay.txt"), "stay");
  writeFileSync(join(reports, "coverage-run-9"), "not-a-dir");
  const extra = join(reports, "coverage-run-extra");
  mkdirSync(extra);
  writeFileSync(join(extra, "x.txt"), "x");
  return { keep, old, outside, link, extra };
}

function judgeCoverageAt(cwd: string, startedAt: number) {
  const url = pathToFileURL(resolve(ROOT, "scripts/tests.mjs")).href;
  const code = [
    `import { judge } from ${JSON.stringify(url)};`,
    `const startedAt = ${startedAt};`,
    `const report = { success: true, numFailedTests: 0, startTime: startedAt, testResults: [{ name: "apps/a.test.ts", status: "passed", assertionResults: [{ fullName: "steady", status: "passed" }] }] };`,
    `const run = { m: new Map([["apps/a.test.ts > steady", "passed"]]), exitFail: false, ok: true, numFailedTests: 0, report, unhandled: { ok: true, count: 0 }, suite: { ok: true, count: 0 }, startedAt };`,
    `process.stdout.write(JSON.stringify({ stop: judge(run, run).stop }));`,
  ].join("\n");
  return spawnSync(process.execPath, guardedNodeArgs(["--input-type=module", "-e", code]), {
    cwd,
    encoding: "utf8",
    env: guardEnv({ ...process.env }),
  });
}

// 實作後 it.fails 已改回 it()。讀完這輪摘要後刪掉舊的 coverage-run-*，symlink 只卸連結。
it("讀完這輪覆蓋率摘要後刪掉舊的 coverage-run 目錄，不跟 symlink", () => {
  const startedAt = 1_700_000_000_000;
  const cwd = scratch();
  const reports = join(cwd, "reports");
  mkdirSync(reports);
  const placed = placeCoverageRun(reports, startedAt);
  const ran = judgeCoverageAt(cwd, startedAt);
  expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
  expect(JSON.parse(ran.stdout).stop).toBe(false);
  expect(existsSync(placed.old)).toBe(false);
  expect(existsSync(join(placed.keep, "coverage-summary.json"))).toBe(true);
  expect(existsSync(placed.link)).toBe(false);
  expect(readFileSync(join(placed.outside, "payload"), "utf8")).toBe("keep-this");
  expect(existsSync(placed.extra)).toBe(false);
  expect(existsSync(join(reports, "coverage", "stay.txt"))).toBe(true);
  expect(readFileSync(join(reports, "coverage-run-9"), "utf8")).toBe("not-a-dir");
  const linked = scratch();
  const real = join(linked, "real");
  mkdirSync(real);
  symlinkSync(real, join(linked, "reports"));
  const kept = placeCoverageRun(real, startedAt);
  const via = judgeCoverageAt(linked, startedAt);
  expect(via.status, `${via.stdout}\n${via.stderr}`).toBe(0);
  expect(JSON.parse(via.stdout).stop).toBe(false);
  expect(existsSync(kept.old)).toBe(true);
  expect(existsSync(kept.link)).toBe(true);
  expect(readFileSync(join(kept.outside, "payload"), "utf8")).toBe("keep-this");
  const bare = scratch();
  const missing = judgeCoverageAt(bare, startedAt);
  expect(missing.status, `${missing.stdout}\n${missing.stderr}`).toBe(0);
  expect(JSON.parse(missing.stdout).stop).toBe(true);
});

function writeToctouHook(dir: string, reports: string, victim: string): string {
  const hook = join(dir, "hook.cjs");
  writeFileSync(hook, `const fs = require("fs");
const real = fs.lstatSync;
const reports = ${JSON.stringify(reports)};
const victim = ${JSON.stringify(victim)};
let swapped = false;
fs.lstatSync = function (path, opts) {
  const st = real.call(fs, path, opts);
  if (!swapped && path === reports) {
    swapped = true;
    fs.renameSync(reports, reports + "-held");
    fs.symlinkSync(victim, reports);
  }
  return st;
};
`);
  return hook;
}

// 實作後 it.fails 已改回 it()。lstat 的 dev/ino 與開到的 fd 不符就不刪。
it("lstat 之後 reports 被換成 symlink 時不刪別人的 coverage-run", () => {
  const base = scratch();
  const reports = join(base, "reports");
  const victim = join(base, "victim");
  mkdirSync(reports);
  mkdirSync(join(victim, "coverage-run-999"), { recursive: true });
  writeFileSync(join(victim, "other.txt"), "keep");
  writeFileSync(join(victim, "coverage-run-999", "x"), "x");
  mkdirSync(join(reports, "coverage-run-2"));
  const hook = writeToctouHook(base, reports, victim);
  const url = pathToFileURL(resolve(ROOT, "scripts/tests.mjs")).href;
  const run = join(base, "run.mjs");
  writeFileSync(run, `import { discardOldCoverageRuns } from ${JSON.stringify(url)};\ndiscardOldCoverageRuns(${JSON.stringify(reports)}, 1);\n`);
  const ran = spawnSync(process.execPath, guardedNodeArgs(["--require", hook, run]), {
    cwd: ROOT,
    encoding: "utf8",
    env: guardEnv({ ...process.env }),
  });
  expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
  expect(existsSync(join(victim, "coverage-run-999"))).toBe(true);
  expect(readFileSync(join(victim, "other.txt"), "utf8")).toBe("keep");
});

function writeEntrySwapHook(dir: string, leaf: string, victim: string): string {
  const hook = join(dir, "hook-entry.cjs");
  writeFileSync(hook, `const fs = require("fs");
const real = fs.lstatSync;
const leaf = ${JSON.stringify(leaf)};
const victim = ${JSON.stringify(victim)};
let swapped = false;
fs.lstatSync = function (path, opts) {
  const st = real.call(fs, path, opts);
  if (!swapped && typeof path === "string" && path.endsWith("/" + leaf)) {
    swapped = true;
    fs.renameSync(path, path + "-held");
    fs.symlinkSync(victim, path);
  }
  return st;
};
`);
  return hook;
}

// 修正前：lstat 看到一般檔後，該條目被換成指向 secret.txt 的 symlink，realpath 跟著刪掉外部檔。先用 it.fails 釘住。
it.fails("lstat 之後條目被換成 symlink 時不刪外部目標", () => {
  const base = scratch();
  const reports = join(base, "reports");
  const old = join(reports, "coverage-run-2");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "swap-me.txt"), "local");
  mkdirSync(join(reports, "coverage-run-1"));
  const secret = join(base, "secret.txt");
  writeFileSync(secret, "secret");
  const hook = writeEntrySwapHook(base, "swap-me.txt", secret);
  const url = pathToFileURL(resolve(ROOT, "scripts/tests.mjs")).href;
  const run = join(base, "run.mjs");
  writeFileSync(run, `import { discardOldCoverageRuns } from ${JSON.stringify(url)};\ndiscardOldCoverageRuns(${JSON.stringify(reports)}, 1);\n`);
  const ran = spawnSync(process.execPath, guardedNodeArgs(["--require", hook, run]), {
    cwd: ROOT,
    encoding: "utf8",
    env: guardEnv({ ...process.env }),
  });
  expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
  expect(readFileSync(secret, "utf8")).toBe("secret");
});

it("coverage-run 項目本身是 symlink 時只卸連結，不刪目標", async () => {
  const mod = await import("../tests.mjs");
  const startedAt = 1_700_000_000_000;
  const reports = join(scratch(), "reports");
  mkdirSync(join(reports, `coverage-run-${startedAt}`), { recursive: true });
  const outside = scratch();
  writeFileSync(join(outside, "payload"), "keep-this");
  const link = join(reports, "coverage-run-1500000000000");
  symlinkSync(outside, link);
  mod.discardOldCoverageRuns(reports, startedAt);
  expect(existsSync(link)).toBe(false);
  expect(readFileSync(join(outside, "payload"), "utf8")).toBe("keep-this");
});

it("coverage-run 目錄內的 symlink 只卸連結，不刪目標", async () => {
  const mod = await import("../tests.mjs");
  const startedAt = 1_700_000_000_000;
  const reports = join(scratch(), "reports");
  const old = join(reports, "coverage-run-1600000000000");
  mkdirSync(old, { recursive: true });
  mkdirSync(join(reports, `coverage-run-${startedAt}`));
  const outside = scratch();
  mkdirSync(join(outside, "nested"));
  writeFileSync(join(outside, "nested", "secret"), "secret");
  symlinkSync(join(outside, "nested"), join(old, "link"));
  writeFileSync(join(old, "f.txt"), "f");
  mod.discardOldCoverageRuns(reports, startedAt);
  expect(readFileSync(join(outside, "nested", "secret"), "utf8")).toBe("secret");
  expect(existsSync(old)).toBe(false);
});

// 注入的 fstat 讓 dev/ino 對上 symlink 的 lstat。只拿掉「reports 是 symlink 就 return」才會刪。
it("reports 本身是 symlink 時不刪裡面的 coverage-run", async () => {
  const mod = await import("../tests.mjs");
  const startedAt = 1_700_000_000_000;
  const cwd = scratch();
  const real = join(cwd, "real");
  const old = join(real, "coverage-run-1600000000000");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "old.txt"), "old");
  mkdirSync(join(real, `coverage-run-${startedAt}`));
  const reports = join(cwd, "reports");
  symlinkSync(real, reports);
  const linkStat = lstatSync(reports);
  mod.discardOldCoverageRuns(reports, startedAt, {
    fstat: () => ({ dev: linkStat.dev, ino: linkStat.ino, isDirectory: () => true }),
  });
  expect(existsSync(join(old, "old.txt"))).toBe(true);
  expect(readFileSync(join(old, "old.txt"), "utf8")).toBe("old");
});

it("live reporter 寫出的未處理與 suite 筆數含 startTime", async () => {
  const dir = scratch();
  const unhandled = join(dir, "unhandled.json");
  const suite = join(dir, "suite.json");
  const prevUnhandled = process.env.UNHANDLED_REPORT;
  const prevSuite = process.env.SUITE_REPORT;
  process.env.UNHANDLED_REPORT = unhandled;
  process.env.SUITE_REPORT = suite;
  try {
    const before = Date.now();
    const reporter = new LiveReporter();
    await reporter.onTestRunEnd([], []);
    const after = Date.now();
    for (const file of [unhandled, suite]) {
      const body = JSON.parse(text(file)) as { count: number; startTime: number };
      expect(body.count).toBe(0);
      expect(body.startTime).toBeGreaterThanOrEqual(before);
      expect(body.startTime).toBeLessThanOrEqual(after);
    }
  } finally {
    if (prevUnhandled === undefined) delete process.env.UNHANDLED_REPORT;
    else process.env.UNHANDLED_REPORT = prevUnhandled;
    if (prevSuite === undefined) delete process.env.SUITE_REPORT;
    else process.env.SUITE_REPORT = prevSuite;
  }
});

it("停不住的 postmaster 會在時限內收到 SIGKILL", async () => {
  const mod = await import("../pg-lifecycle.mjs");
  expect(mod.STOP_MS).toBe(5000);
  expect(typeof mod.stopWithin).toBe("function");
  const signals: string[] = [];
  const started = Date.now();
  await mod.stopWithin(() => new Promise(() => {}), 4321, 200, (pid: number, sig: string) => {
    signals.push(`${pid}:${sig}`);
  });
  expect(Date.now() - started).toBeLessThan(1000);
  expect(signals).toEqual(["4321:SIGKILL"]);
});

it("SIGSTOP 的帶頭程序在 5 秒內被 SIGKILL", async () => {
  const mod = await import("../pg-lifecycle.mjs");
  const child = spawn(process.execPath, guardedNodeArgs(["-e", "setInterval(() => {}, 1000)"]), { detached: true, stdio: "ignore" });
  trackKid(child);
  await once(child, "spawn");
  const exit = once(child, "exit");
  stopChild(child, "SIGSTOP");
  const started = Date.now();
  await mod.stopWithin(() => new Promise(() => {}), child.pid, mod.STOP_MS, (pid: number, sig: NodeJS.Signals | number) => {
    if (pid !== child.pid) throw new Error(`refusing ${String(sig)} to ${String(pid)}`);
    stopChild(child, sig);
  });
  const elapsed = Date.now() - started;
  expect(elapsed).toBeLessThan(8000);
  expect(elapsed).toBeGreaterThan(4000);
  const exited = await Promise.race([exit, delay(1000).then(() => null)]);
  expect(exited?.[1]).toBe("SIGKILL");
});

it("停得下來的 postgres 不會被 SIGKILL", async () => {
  const mod = await import("../pg-lifecycle.mjs");
  const signals: string[] = [];
  await mod.stopWithin(async () => {}, 4321, 200, (pid: number, sig: string) => { signals.push(`${pid}:${sig}`); });
  expect(signals).toEqual([]);
});

it("停 postgres 逾時會對程序群組 SIGKILL", () => {
  const life = readFileSync(resolve(__dirname, "../pg-lifecycle.mjs"), "utf8");
  const boot = readFileSync(resolve(__dirname, "../with-pg.mjs"), "utf8");
  expect(life).toContain("process.kill(-pid, signal)");
  expect(life).toContain("await stopWithin(stop, pid)");
  expect(boot).toContain("cluster.process.pid");
});

function writeFlakyProject(hook: boolean | string, coverageDir = "cov") {
  const root = scratchReports("flaky-");
  writeFileSync(join(root, "covered.ts"), "export function covered(n: number) { return n + 1; }\n");
  const hookLine = hook === true
    ? "afterAll(() => { if (process.env.HOOK === \"1\") throw new Error(\"hook-boom\"); });\n"
    : (typeof hook === "string" ? `${hook}\n` : "");
  const imports = hookLine ? "afterAll, expect, it" : "expect, it";
  writeFileSync(join(root, "flaky.test.ts"), `import { ${imports} } from "vitest";\nimport { covered } from "./covered";\nit("steady", () => { expect(covered(0)).toBe(1); });\nit("case", () => { expect(covered(1)).toBe(process.env.ROUND === "1" ? 1 : 2); });\n${hookLine}`);
  const cov = JSON.stringify(join(root, coverageDir));
  const configPath = JSON.stringify(join(ROOT, "vitest.config.ts"));
  writeFileSync(join(root, "vitest.config.ts"), withWorkerExec(`import { defineConfig } from "vitest/config";\nimport rootConfig from ${configPath};\nconst base = rootConfig.test.coverage;\nexport default defineConfig({ test: { include: ["flaky.test.ts"], watch: false, fileParallelism: false,\n  coverage: { ...base, include: ["covered.ts"], reportsDirectory: ${cov}, reporter: ["json-summary"] } } });\n`));
  return root;
}

function runFixture(root: string, env: Record<string, string>, outName: string, coverage: boolean) {
  const json = join(root, outName);
  const args = [resolve(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--root", root, "--config", join(root, "vitest.config.ts")];
  if (coverage) args.push("--coverage");
  args.push("--reporter=json", `--outputFile=${json}`);
  const r = spawnVitest(args, { ...process.env, ...env, LIVE_REPORT_DIR: join(root, "live") });
  return { r, json };
}

it("真 FLAKY 仍寫出覆蓋率摘要且只把該筆列入 flaky", async () => {
  const src = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
  expect(src).toContain("reportOnFailure: true");
  const started = Date.now() - 5000;
  const covDir = `cov-run-${started}`;
  const root = writeFlakyProject(false, covDir);
  const covFile = join(root, covDir, "coverage-summary.json");
  const first = runFixture(root, { ROUND: "1" }, "run1.json", true);
  expect(first.r.status, first.r.stdout + first.r.stderr).not.toBe(0);
  expect(existsSync(covFile)).toBe(true);
  const second = runFixture(root, { ROUND: "2" }, "run2.json", false);
  expect(second.r.status, second.r.stdout + second.r.stderr).toBe(0);
  const mod = await import("../tests.mjs");
  const round = (file: string, exitFail: boolean) => {
    const report = JSON.parse(text(file));
    const m = new Map<string, string>();
    for (const suite of report.testResults) for (const row of suite.assertionResults) m.set(mod.failureIdentity(suite.name, row.fullName), row.status);
    return { m, exitFail, ok: report.success, numFailedTests: report.numFailedTests, report, unhandled: { ok: true, count: 0 }, suite: { ok: true, count: 0 }, startedAt: started };
  };
  const left = round(first.json, true);
  const right = round(second.json, false);
  const outcome = mod.judge(left, right, covFile);
  const caseId = mod.failureIdentity(join(root, "flaky.test.ts"), "case");
  expect(outcome.stop).toBe(false);
  expect([...outcome.flaky].sort()).toEqual([caseId]);
  expect(mod.settleMain(left, right, settleIo(covFile))).toBe(0);
});

it("第 1 輪 afterAll 拋錯加上一筆 FLAKY 時退出碼不是 0", async () => {
  const root = writeFlakyProject(true);
  const first = runFixture(root, { ROUND: "1", HOOK: "1" }, "run1.json", false);
  const second = runFixture(root, { ROUND: "2" }, "run2.json", false);
  expect(first.r.status, first.r.stdout + first.r.stderr).not.toBe(0);
  expect(second.r.status, second.r.stdout + second.r.stderr).toBe(0);
  const mod = await import("../tests.mjs");
  const report = JSON.parse(text(first.json));
  const caseId = mod.failureIdentity(report.testResults[0].name, "case");
  expect(mod.round2ReportFails(true, report, new Map([[caseId, "passed"]]), new Set([caseId]))).toBe(true);
  const summary = join(root, "summary.json");
  const started = Date.now() - 5000;
  const total = { lines: { pct: 100 }, statements: { pct: 100 }, functions: { pct: 100 }, branches: { pct: 100 } };
  writeFileSync(summary, `${JSON.stringify({ startTime: started, total })}\n`);
  const asRun = (file: string, exitFail: boolean) => {
    const body = JSON.parse(text(file));
    const m = new Map<string, string>();
    for (const suite of body.testResults) for (const row of suite.assertionResults ?? []) m.set(mod.failureIdentity(suite.name, row.fullName), row.status);
    return { m, exitFail, ok: body.success, numFailedTests: body.numFailedTests, report: body, unhandled: { ok: true, count: 0 }, suite: { ok: true, count: 0 }, startedAt: started };
  };
  const outcome = mod.judge(asRun(first.json, true), asRun(second.json, false), summary);
  expect(outcome.flaky).toContain(caseId);
  expect(outcome.stop).toBe(true);
  expect(readFileSync(resolve(__dirname, "../tests.mjs"), "utf8")).toContain("suiteLevelFailure(a.report)");
});

function writeSuiteProbe(source: string) {
  const root = scratchReports("suite-");
  writeFileSync(join(root, "x.test.ts"), source);
  writeFileSync(join(root, "vitest.config.ts"), withWorkerExec("import { defineConfig } from \"vitest/config\";\nexport default defineConfig({ test: { include: [\"x.test.ts\"], watch: false, fileParallelism: false } });\n"));
  return root;
}

function runSuiteProbe(root: string) {
  const suiteFile = join(root, "suite.json");
  const json = join(root, "out.json");
  const r = spawnVitest([
    resolve(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--root", root, "--config", join(root, "vitest.config.ts"),
    "--reporter=json", `--reporter=${resolve(__dirname, "../vitest-live-reporter.mjs")}`, `--outputFile=${json}`,
  ], { ...process.env, LIVE_REPORT_DIR: join(root, "live"), SUITE_REPORT: suiteFile });
  return { r, json, suiteFile };
}

function suiteCount(file: string): number {
  return JSON.parse(text(file)).count as number;
}

// 實作後 it.fails 已改回 it()。JSON message 為空且同檔有失敗 assertion 時，靠 suite 筆數檔擋下。
it("同檔空 message 的 afterAll 寫出 suite 錯誤筆數，judge 不放行", async () => {
  const mod = await import("../tests.mjs");
  const hooks = [
    "afterAll(() => { throw new Error(); });",
    "afterAll(() => { throw {}; });",
    "afterAll(() => { throw new Error(\"\"); });",
    "afterAll(async () => { await Promise.reject(new Error()); });",
  ];
  for (const hook of hooks) {
    const root = writeSuiteProbe(`import { afterAll, expect, it } from "vitest";\n${hook}\nit("flaky", () => { expect(1).toBe(2); });\nit("ok", () => { expect(1).toBe(1); });\n`);
    const probed = runSuiteProbe(root);
    expect(probed.r.status, probed.r.stdout + probed.r.stderr).not.toBe(0);
    expect(suiteCount(probed.suiteFile)).toBeGreaterThan(0);
    const report = JSON.parse(text(probed.json));
    const file = report.testResults[0];
    expect(String(file.message ?? "").trim()).toBe("");
    const id = mod.failureIdentity(file.name, "flaky");
    const okId = mod.failureIdentity(file.name, "ok");
    const passed = {
      success: true, numFailedTests: 0,
      testResults: [{ name: file.name, status: "passed", assertionResults: [{ fullName: "flaky", status: "passed" }, { fullName: "ok", status: "passed" }] }],
    };
    const outcome = mod.judge(
      { m: new Map([[id, "failed"], [okId, "passed"]]), exitFail: true, ok: false, numFailedTests: 1, report, unhandled: { ok: true, count: 0 }, suite: { ok: true, count: suiteCount(probed.suiteFile) }, startedAt: Date.now() - 5000 },
      { m: new Map([[id, "passed"], [okId, "passed"]]), exitFail: false, ok: true, numFailedTests: 0, report: passed, unhandled: { ok: true, count: 0 }, suite: { ok: true, count: 0 }, startedAt: Date.now() - 5000 },
      freshSummary(),
    );
    expect(outcome.flaky).toContain(id);
    expect(outcome.stop).toBe(true);
    expect(outcome.notes.join("\n")).toContain("第 1 輪有 suite 或 hook 錯誤");
    const rc = mod.settleMain(
      { m: new Map([[id, "failed"], [okId, "passed"]]), exitFail: true, ok: false, numFailedTests: 1, report, unhandled: { ok: true, count: 0 }, suite: { ok: true, count: suiteCount(probed.suiteFile) }, startedAt: Date.now() - 5000 },
      { m: new Map([[id, "passed"], [okId, "passed"]]), exitFail: false, ok: true, numFailedTests: 0, report: passed, unhandled: { ok: true, count: 0 }, suite: { ok: true, count: 0 }, startedAt: Date.now() - 5000 },
      settleIo(freshSummary()),
    );
    expect(rc, hook).not.toBe(0);
  }
});

it("同檔 afterAll 丟空 message，且第 1 輪只有一筆 FLAKY 時，閘門退出碼不是 0", async () => {
  const mod = await import("../tests.mjs");
  const hooks = [
    "afterAll(() => { if (process.env.ROUND === \"1\") throw new Error(); });",
    "afterAll(() => { if (process.env.ROUND === \"1\") throw {}; });",
  ];
  for (const hook of hooks) {
    const root = writeFlakyProject(hook);
    const started = Date.now() - 5000;
    const runRound = (round: string) => {
      const json = join(root, `gate-${round}.json`);
      const suiteFile = join(root, `suite-${round}.json`);
      const r = spawnVitest([
        resolve(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--root", root, "--config", join(root, "vitest.config.ts"),
        "--reporter=json", `--reporter=${resolve(__dirname, "../vitest-live-reporter.mjs")}`, `--outputFile=${json}`,
      ], { ...process.env, ROUND: round, LIVE_REPORT_DIR: join(root, "live"), SUITE_REPORT: suiteFile, UNHANDLED_REPORT: join(root, `unhandled-${round}.json`) });
      return { r, json, suiteFile };
    };
    const first = runRound("1");
    const second = runRound("2");
    expect(first.r.status, first.r.stdout + first.r.stderr).not.toBe(0);
    expect(second.r.status, second.r.stdout + second.r.stderr).toBe(0);
    const body = JSON.parse(text(first.json));
    expect(String(body.testResults[0].message ?? "").trim(), hook).toBe("");
    expect(suiteCount(first.suiteFile), hook).toBeGreaterThan(0);
    expect(suiteCount(second.suiteFile), hook).toBe(0);
    const asRun = (file: string, suiteFile: string, exitFail: boolean) => {
      const report = JSON.parse(text(file));
      const m = new Map<string, string>();
      for (const suite of report.testResults) for (const row of suite.assertionResults ?? []) m.set(mod.failureIdentity(suite.name, row.fullName), row.status);
      return { m, exitFail, ok: report.success, numFailedTests: report.numFailedTests, report, unhandled: { ok: true, count: 0 }, suite: { ok: true, count: suiteCount(suiteFile) }, startedAt: started };
    };
    const left = asRun(first.json, first.suiteFile, true);
    const right = asRun(second.json, second.suiteFile, false);
    const caseId = mod.failureIdentity(join(root, "flaky.test.ts"), "case");
    expect([...mod.judge(left, right, freshSummary()).flaky], hook).toContain(caseId);
    expect(mod.settleMain(left, right, settleIo(freshSummary())), hook).not.toBe(0);
  }
});

it("describe 裡空 message 的 afterAll 也寫進 suite 錯誤筆數", () => {
  const root = writeSuiteProbe("import { afterAll, describe, expect, it } from \"vitest\";\ndescribe(\"g\", () => {\n  afterAll(() => { throw new Error(); });\n  it(\"flaky\", () => { expect(1).toBe(2); });\n});\n");
  const probed = runSuiteProbe(root);
  expect(probed.r.status, probed.r.stdout + probed.r.stderr).not.toBe(0);
  expect(suiteCount(probed.suiteFile)).toBeGreaterThan(0);
});

it("只有 assertion 失敗時 suite 錯誤筆數是 0", () => {
  const root = writeSuiteProbe("import { expect, it } from \"vitest\";\nit(\"flaky\", () => { expect(1).toBe(2); });\nit(\"ok\", () => { expect(1).toBe(1); });\n");
  const probed = runSuiteProbe(root);
  expect(probed.r.status, probed.r.stdout + probed.r.stderr).not.toBe(0);
  expect(suiteCount(probed.suiteFile)).toBe(0);
});

it("suite 錯誤檔缺、壞或大於 0 就擋，筆數 0 的 FLAKY 仍放行", async () => {
  const mod = await import("../tests.mjs");
  const id = "apps/a.test.ts > case";
  const steady = "apps/a.test.ts > steady";
  const failedReport = { success: false, numFailedTests: 1, testResults: [{ name: "apps/a.test.ts", status: "failed", message: "", assertionResults: [{ fullName: "case", status: "failed" }, { fullName: "steady", status: "passed" }] }] };
  const passedReport = { success: true, numFailedTests: 0, testResults: [{ name: "apps/a.test.ts", status: "passed", assertionResults: [{ fullName: "case", status: "passed" }, { fullName: "steady", status: "passed" }] }] };
  const round = (status: string, report: object, suite: { ok: boolean; count: number } | undefined) => ({
    m: new Map([[id, status], [steady, "passed"]]), exitFail: status === "failed", ok: status !== "failed", numFailedTests: status === "failed" ? 1 : 0,
    report, unhandled: { ok: true, count: 0 }, suite, startedAt: Date.now() - 5000,
  });
  const summary = freshSummary();
  const second = round("passed", passedReport, { ok: true, count: 0 });
  expect(mod.judge(round("failed", failedReport, undefined), second, summary).stop).toBe(true);
  expect(mod.judge(round("failed", failedReport, { ok: false, count: 0 }), second, summary).stop).toBe(true);
  expect(mod.judge(round("failed", failedReport, { ok: true, count: 1 }), second, summary).stop).toBe(true);
  const round2Suite = mod.judge(round("failed", failedReport, { ok: true, count: 0 }), round("passed", passedReport, { ok: true, count: 1 }), summary);
  expect(round2Suite.stop).toBe(true);
  expect(round2Suite.notes.join("\n")).toContain("第 2 輪有 suite 或 hook 錯誤");
  const clear = mod.judge(round("failed", failedReport, { ok: true, count: 0 }), second, summary);
  expect(clear.stop).toBe(false);
  expect([...clear.flaky]).toContain(id);
});

it("開跑前會刪掉上一輪的 suite 報告", async () => {
  const mod = await import("../tests.mjs");
  const dir = join(ROOT, "reports");
  mkdirSync(dir, { recursive: true });
  const suite = join(dir, "suite-run4.json");
  writeFileSync(suite, "{\"count\":7}\n");
  let atSpawn: boolean | null = null;
  try {
    mod.run(4, false, (_cmd: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      atSpawn = existsSync(options.env?.SUITE_REPORT ?? "");
      throw new Error("stop");
    });
  } finally {
    rmSync(suite, { force: true });
    rmSync(join(dir, "vitest-run4.json"), { force: true });
    rmSync(join(dir, "unhandled-run4.json"), { force: true });
  }
  expect(atSpawn).toBe(false);
});

it("run 讀 suite 筆數檔，空 message 的 FLAKY 仍停下", async () => {
  const mod = await import("../tests.mjs");
  mkdirSync(join(ROOT, "reports"), { recursive: true });
  const id = "apps/a.test.ts > case";
  const report = { success: false, numFailedTests: 1, testResults: [{ name: "apps/a.test.ts", status: "failed", message: "", assertionResults: [{ fullName: "case", status: "failed" }, { fullName: "steady", status: "passed" }] }] };
  const passed = { success: true, numFailedTests: 0, testResults: [{ name: "apps/a.test.ts", status: "passed", assertionResults: [{ fullName: "case", status: "passed" }, { fullName: "steady", status: "passed" }] }] };
  const writeRound = (body: object, count: number, fail: boolean) => (_file: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    const env = options.env ?? {};
    const suite = env.SUITE_REPORT;
    const unhandled = env.UNHANDLED_REPORT;
    if (!suite || !unhandled) throw new Error("suite report env missing");
    const at = Date.now();
    writeFileSync(suite, `{"count":${count},"startTime":${at}}\n`);
    writeFileSync(unhandled, `{"count":0,"startTime":${at}}\n`);
    const out = [..._args].reverse().find((arg) => arg.startsWith("--outputFile="));
    if (!out) throw new Error("outputFile missing");
    writeFileSync(out.slice("--outputFile=".length), JSON.stringify({ ...body, startTime: at }));
    if (fail) throw new Error("vitest exit 1");
  };
  try {
    const failed = mod.run(9, false, writeRound(report, 1, true));
    const okRound = mod.run(8, false, writeRound(passed, 0, false));
    expect(failed.suite).toEqual({ ok: true, count: 1 });
    expect(okRound.suite).toEqual({ ok: true, count: 0 });
    const outcome = mod.judge(failed, okRound, freshSummary());
    expect(outcome.flaky).toContain(id);
    expect(outcome.stop).toBe(true);
  } finally {
    for (const name of ["vitest-run9.json", "vitest-run8.json", "suite-run9.json", "suite-run8.json", "unhandled-run9.json", "unhandled-run8.json"]) {
      rmSync(join(ROOT, "reports", name), { force: true });
    }
  }
});

it("開跑前刪掉舊的 vitest 報告", async () => {
  const mod = await import("../tests.mjs");
  const dir = scratch();
  const out = join(dir, "vitest-run2.json");
  writeFileSync(out, "{\"success\":true}");
  mod.discardReport(out);
  expect(existsSync(out)).toBe(false);
});

it("json reporter 與 live reporter 可同時跑", async () => {
  const dir = scratchReports("live-");
  writeFileSync(join(dir, "ok.test.ts"), 'import { expect, it } from "vitest";\nit("活報告", () => { expect(1).toBe(1); });\n');
  writeFileSync(join(dir, "vitest.config.ts"), withWorkerExec('import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["ok.test.ts"], watch: false, fileParallelism: false } });\n'));
  const json = join(dir, "out.json");
  const live = join(dir, "live");
  const r = spawnVitest([
    resolve(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--root", dir, "--config", join(dir, "vitest.config.ts"),
    "--reporter=json", `--reporter=${resolve(__dirname, "../vitest-live-reporter.mjs")}`, `--outputFile=${json}`,
  ], { ...process.env, LIVE_REPORT_DIR: live });
  expect(r.status, r.stdout + r.stderr).toBe(0);
  expect(text(json)).toContain("活報告");
  expect(text(join(live, "vitest-live.json"))).toContain("\"running\"");
});
