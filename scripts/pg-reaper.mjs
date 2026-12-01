/* eslint-disable security/detect-non-literal-fs-filename -- 目錄是 with-pg 剛建立的暫存路徑 */
import { closeSync, constants, lstatSync, openSync, readFileSync, readSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PID_NAME = "postmaster.pid";
// Node 22 沒有 pidfd_open。O_NOFOLLOW 擋最終元件是連結；O_NONBLOCK 避免途中被換成 fifo 時卡住。
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC | constants.O_NONBLOCK;

/** 只接受大於 1 的十進位整數。0、1、負數、小數、空白都不是 postmaster。 */
export function postmasterPid(text) {
  const line = String(text).split("\n")[0];
  if (!/^[1-9]\d*$/.test(line)) return null;
  const pid = Number(line);
  return pid > 1 ? pid : null;
}

function collectDataArgs(argv) {
  const found = [];
  let next = false;
  for (const arg of argv) {
    if (next) { found.push(arg); next = false; continue; }
    if (arg === "-D") { next = true; continue; }
    if (arg.startsWith("-D") && arg.length > 2) found.push(arg.slice(2));
  }
  return next ? null : found;
}

function canonicalData(paths, realpath) {
  let only = "";
  for (const p of paths) {
    if (!p) return "";
    let resolved = "";
    try { resolved = realpath(p); } catch { return ""; }
    if (!only) only = resolved;
    else if (resolved !== only) return "";
  }
  return only;
}

function isPostgresBin(bin) {
  return bin === "postgres" || bin.endsWith("/postgres");
}

function isOurPostmaster(pid, dir, cmdline, realpath) {
  const raw = cmdline(pid);
  if (!raw) return false;
  const argv = String(raw).split("\0").filter(Boolean);
  if (!isPostgresBin(argv[0] ?? "")) return false;
  const args = collectDataArgs(argv);
  if (!args) return false;
  const pointed = canonicalData(args, realpath);
  if (!pointed) return false;
  try { return pointed === realpath(join(dir, "data")); } catch { return false; }
}

function hookOr(fn, fallback) {
  return typeof fn === "function" ? fn : fallback;
}

function regularFile(path, lstat) {
  try {
    const st = lstat(path);
    return st.isFile() === true && st.isSymbolicLink() === false;
  } catch { return false; }
}

function closeFd(fd) {
  if (fd === null) return;
  try { closeSync(fd); } catch { /* 已關 */ }
}

function readPidText(path, expected, open = openSync) {
  let fd = null;
  try {
    fd = open(path, READ_FLAGS);
    if (realpathSync(`/proc/self/fd/${fd}`) !== expected) return null;
    const buf = Buffer.alloc(64);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.toString("utf8", 0, n);
  } catch { return null; } finally { closeFd(fd); }
}

// 沒注入就用真正的 lstat／open／realpath。main() 不傳 hooks。
function readOwnedPid(dir, hooks) {
  const lstat = hookOr(hooks.lstat, lstatSync);
  const open = hookOr(hooks.open, openSync);
  const realpath = hookOr(hooks.realpath, realpathSync);
  const pidFile = join(dir, "data", PID_NAME);
  if (!regularFile(pidFile, lstat)) return null;
  let expected = "";
  try { expected = join(realpath(dir), "data", PID_NAME); } catch { return null; }
  let actual = "";
  try { actual = realpath(pidFile); } catch { return null; }
  if (actual !== expected) return null;
  const text = readPidText(pidFile, expected, open);
  return text === null ? null : postmasterPid(text);
}

function defaultStat(pid) {
  try { return readFileSync(`/proc/${pid}/stat`, "utf8"); } catch { return null; }
}

function parseProcStat(text) {
  if (typeof text !== "string") return null;
  const end = text.lastIndexOf(")");
  if (end < 1) return null;
  const rest = text.slice(end + 2).trim().split(/\s+/);
  const pgid = Number(rest[2]);
  const start = rest[19];
  if (!Number.isInteger(pgid)) return null;
  if (typeof start !== "string" || !/^[0-9]+$/.test(start)) return null;
  return { pgid, starttime: start };
}

function readParsed(stat, pid) {
  try { return parseProcStat(stat(pid)); } catch { return null; }
}

function synthStat(pid, pgid) {
  const head = ["S", "1", String(pgid)];
  const mid = new Array(16).fill("0");
  return `${pid} (hook) ${[...head, ...mid, "1"].join(" ")}`;
}

/** 正式路徑讀 /proc。測試只注入 pgid 時，把啟動時間視為不變。有 stat 就以 stat 為準。 */
function statReader(hooks) {
  if (typeof hooks.stat === "function") return hooks.stat;
  if (typeof hooks.pgid !== "function") return defaultStat;
  return (pid) => {
    const pgid = hooks.pgid(pid);
    return Number.isInteger(pgid) ? synthStat(pid, pgid) : null;
  };
}

function groupOwned(pid, before, after) {
  if (!before || !after) return false;
  if (before.starttime !== after.starttime) return false;
  return before.pgid === pid && after.pgid === pid;
}

function signalGroup(kill, pid) {
  if (!Number.isInteger(pid) || pid <= 1) return;
  try { kill(-pid, "SIGKILL"); } catch { /* 不退回殺單一 pid，也不廣播 */ }
}

function defaultKill(pid, sig) { process.kill(pid, sig); }

function defaultCmdline(pid) {
  try { return readFileSync(`/proc/${pid}/cmdline`); } catch { return null; }
}

function verifiedPostmaster(pid, dir, hooks, realpath) {
  const cmdline = typeof hooks.cmdline === "function" ? hooks.cmdline : defaultCmdline;
  try { return isOurPostmaster(pid, dir, cmdline, realpath) === true; } catch { return false; }
}

// 驗證前後的 starttime 必須相同，且兩次 pgid 都等於 pid。第二次讀完到 kill(2) 仍有窗口。
function killIfOurs(dir, hooks) {
  const pid = readOwnedPid(dir, hooks);
  if (pid === null) return;
  const stat = statReader(hooks);
  const before = readParsed(stat, pid);
  if (!before || !verifiedPostmaster(pid, dir, hooks, realpathSync)) return;
  const after = readParsed(stat, pid);
  if (!groupOwned(pid, before, after)) return;
  signalGroup(hooks.kill ?? defaultKill, pid);
}

function unlinkOwn(dir) {
  try { unlinkSync(dir); } catch { /* 已消失 */ }
}

/** 驗證失敗不殺任何程序。目錄本身是 symlink 時只卸掉連結。 */
export function reapDir(dir, hooks = {}) {
  let st;
  try { st = lstatSync(dir); } catch { return; }
  if (st.isSymbolicLink()) { unlinkOwn(dir); return; }
  if (!st.isDirectory()) return;
  try { killIfOurs(dir, hooks); } catch { /* 驗證過程失敗就不殺 */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* 已消失 */ }
}

function parentAlive(parent) {
  try { process.kill(parent, 0); return true; } catch { return false; }
}

function main() {
  const parent = Number(process.argv[2]);
  const dir = process.argv[3];
  if (!parent || !dir) process.exit(0);
  const timer = setInterval(() => {
    if (parentAlive(parent)) return;
    clearInterval(timer);
    reapDir(dir);
    process.exit(0);
  }, 200);
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (entry === import.meta.url) main();
