/* eslint-disable security/detect-non-literal-fs-filename -- 測試夾具：路徑來自 mkdtemp */
import { spawn, spawnSync } from "node:child_process";
import { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { postmasterPid, reapDir } from "../pg-reaper.mjs";
import { guardedNodeArgs, stopChild } from "./guard-node.ts";

const REAPER = resolve(__dirname, "../pg-reaper.mjs");
const deadParent = String(Number(readFileSync("/proc/sys/kernel/pid_max", "utf8")) + 1000);

const HOOK = [
  'const fs = require("fs");',
  "const real = process.kill;",
  "process.kill = function(pid, signal) {",
  '  const sig = signal === undefined ? "SIGTERM" : String(signal);',
  '  if (sig === "0") return real.call(process, pid, 0);',
  '  fs.appendFileSync(process.env.KILL_LOG, String(pid) + " " + sig + "\\n");',
  "};",
  "",
].join("\n");

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function cleanupSleep(pid: number | undefined, kill: (pid: number, signal: NodeJS.Signals) => void): void {
  if (!pid) return;
  try { kill(pid, "SIGKILL"); } catch { /* 已結束 */ }
}

// cleanup 呼叫注入的 kill，不直接 process.kill。
it("sleep cleanup 走注入的 kill", () => {
  const injected: Array<[number, string]> = [];
  const viaProcess: string[] = [];
  const real = process.kill;
  process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
    viaProcess.push(`${pid}:${String(signal)}`);
  }) as typeof process.kill;
  try {
    cleanupSleep(4242, (pid, signal) => { injected.push([pid, String(signal)]); });
    expect(viaProcess).toEqual([]);
    expect(injected).toEqual([[4242, "SIGKILL"]]);
  } finally {
    process.kill = real;
  }
});

function hookEnv(log: string): NodeJS.ProcessEnv {
  const env = { ...process.env, KILL_LOG: log };
  delete env.NODE_OPTIONS;
  return env;
}

/** 子行程裡的 kill 只寫進紀錄。先用自己的 sleep 證明 SIGKILL 沒有真的送出。 */
function proveHook(base: string, preload: string, sleepPid: number): void {
  const log = join(base, "probe.log");
  rmSync(log, { force: true });
  const probed = spawnSync(process.execPath, guardedNodeArgs([
    "--require", preload, "-e", "process.kill(Number(process.argv[1]), 'SIGKILL')", String(sleepPid),
  ]), { encoding: "utf8", env: hookEnv(log), timeout: 3000 });
  expect(probed.status, probed.stderr).toBe(0);
  expect(readFileSync(log, "utf8")).toBe(`${sleepPid} SIGKILL\n`);
  expect(pidAlive(sleepPid)).toBe(true);
}

function killLog(base: string, preload: string, dir: string): string {
  const log = join(base, "kills.log");
  rmSync(log, { force: true });
  const ran = spawnSync(process.execPath, guardedNodeArgs(["--require", preload, REAPER, deadParent, dir]), {
    encoding: "utf8", env: hookEnv(log), timeout: 3000,
  });
  expect(ran.error, ran.stderr).toBeUndefined();
  expect(ran.status, ran.stderr + ran.stdout).toBe(0);
  expect(existsSync(dir), dir).toBe(false);
  return existsSync(log) ? readFileSync(log, "utf8") : "";
}

function writePid(dir: string, text: string): void {
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "data", "postmaster.pid"), text);
}

it("postmasterPid 拒絕 0、1、負數、非數字、小數、空白，接受 4242", () => {
  for (const text of ["0", "1", "-5", "abc", "1.5", "", " 2"]) {
    expect(postmasterPid(text), JSON.stringify(text)).toBeNull();
  }
  expect(postmasterPid("4242")).toBe(4242);
});

// 壞的 postmaster.pid 與不相干程序不送 SIGKILL；目錄是 symlink 時只卸連結、不刪目標。修正前未驗證 pid 檔就會對 -1 或別人的 pid 送 SIGKILL。
it("壞的 postmaster.pid 與不相干程序不會被守望殺掉", () => {
  const base = mkdtempSync(join(tmpdir(), "sd-reaper-"));
  const preload = join(base, "hook.cjs");
  writeFileSync(preload, HOOK);
  const sleep = spawn("sleep", ["30"], { stdio: "ignore" });
  try {
    proveHook(base, preload, sleep.pid!);
    for (const text of ["0\n", "1\n", "-5\n", "abc\n", "1.5\n"]) {
      const dir = mkdtempSync(join(base, "pid-"));
      writePid(dir, text);
      expect(killLog(base, preload, dir), text).toBe("");
    }
    const slept = mkdtempSync(join(base, "sleep-"));
    writePid(slept, `${sleep.pid}\n`);
    expect(killLog(base, preload, slept)).toBe("");
    expect(pidAlive(sleep.pid!)).toBe(true);
    const target = join(base, "target");
    writePid(target, "1\n");
    writeFileSync(join(target, "marker"), "keep");
    const link = join(base, "link");
    symlinkSync(target, link);
    expect(killLog(base, preload, link)).toBe("");
    expect(existsSync(join(target, "marker"))).toBe(true);
  } finally {
    cleanupSleep(sleep.pid, (_pid, signal) => { stopChild(sleep, signal); });
    rmSync(base, { recursive: true, force: true });
  }
});

// 只有這個資料目錄的 postgres 群組首領才殺整群；不是首領、不是 postgres、目錄不同或 pid 為 1 都不殺。
it("只有這個資料目錄的 postgres 群組首領才殺整群，不是首領就不殺", () => {
  const base = mkdtempSync(join(tmpdir(), "sd-reaper-"));
  const driver = join(base, "driver.mjs");
  const url = pathToFileURL(REAPER).href;
  writeFileSync(driver, `import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reapDir } from ${JSON.stringify(url)};
const base = process.argv[2];
const kills = [];
function once(name, pgid, argv0, dataDir, pidText) {
  const dir = join(base, name);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "data", "postmaster.pid"), String(pidText || "4242") + "\\n");
  const seen = [];
  reapDir(dir, {
    kill: (pid, sig) => seen.push([pid, String(sig)]),
    cmdline: () => Buffer.from(argv0 + "\\0-D\\0" + dataDir + "\\0"),
    pgid: () => pgid,
  });
  kills.push(seen);
}
const data = (name) => join(base, name, "data");
once("leader", 4242, "postgres", data("leader"));
once("member", 50, "/usr/lib/postgresql/bin/postgres", data("member"));
once("other", 4242, "sleep", data("other"));
once("elsewhere", 4242, "postgres", "/tmp/not-this-cluster");
once("init", 1, "postgres", data("init"), "1");
process.stdout.write(JSON.stringify(kills));
`);
  try {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const ran = spawnSync(process.execPath, guardedNodeArgs([driver, base]), { encoding: "utf8", env, timeout: 3000 });
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toBe(JSON.stringify([
      [[-4242, "SIGKILL"]],
      [],
      [],
      [],
      [],
    ]));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// 只走注入的 kill／cmdline／pgid。process.kill 收到非 0 訊號會丟錯，測試行程不送訊號。
type KillCall = [number, string];
type ReapOutcome = { kills: KillCall[]; error: string | null };
type FileStat = { isFile: () => boolean; isSymbolicLink: () => boolean };
type ReapHooks = {
  cmdline?: (pid: number) => Buffer | null;
  pgid?: (pid: number) => number | null;
  stat?: (pid: number) => string | null;
  lstat?: (path: string) => FileStat;
  open?: (path: string, flags: number) => number;
  realpath?: (path: string) => string;
};

function postgresArgv(argv0: string, dataDir: string): Buffer {
  return Buffer.from(`${argv0}\0-D\0${dataDir}\0`);
}

function guardRealKill(body: () => void): void {
  const real = process.kill;
  process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
    if (signal === 0) return real.call(process, pid, 0);
    throw new Error(`refusing ${String(signal)} to ${String(pid)}`);
  }) as typeof process.kill;
  try {
    body();
  } finally {
    process.kill = real;
  }
}

function reapKills(dir: string, hooks: ReapHooks): ReapOutcome {
  const kills: KillCall[] = [];
  let error: string | null = null;
  try {
    guardRealKill(() => {
      reapDir(dir, {
        ...hooks,
        kill: (pid: number, sig: string) => { kills.push([pid, String(sig)]); },
      });
    });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  return { kills, error };
}

function expectNoSignal(got: ReapOutcome, label: string): void {
  expect(got.kills, label).toEqual([]);
  expect(got.error ?? "", label).not.toContain("refusing");
}

it("postmasterPid 拒絕前導零，007 與 0042 都是 null", () => {
  const samples = ["007", "0042", "007\n", "0042\n"];
  expect(samples.map((text) => [text, postmasterPid(text)])).toEqual([
    ["007", null],
    ["0042", null],
    ["007\n", null],
    ["0042\n", null],
  ]);
});

it("pid 檔帶前導零時，守望不送任何 kill", () => {
  const base = mkdtempSync(join(tmpdir(), "sd-reaper-"));
  try {
    const hits: string[] = [];
    for (const [text, numeric] of [["007", 7], ["0042", 42]] as const) {
      const dir = join(base, text);
      writePid(dir, `${text}\n`);
      const got = reapKills(dir, {
        cmdline: () => postgresArgv("postgres", join(dir, "data")),
        pgid: () => numeric,
      });
      if (got.kills.length > 0 || (got.error ?? "").includes("refusing")) hits.push(`${text} ${JSON.stringify(got)}`);
    }
    expect(hits).toEqual([]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

it("argv0 不是 postgres 本體、也不以 /postgres 結尾，就不殺", () => {
  const base = mkdtempSync(join(tmpdir(), "sd-reaper-"));
  try {
    const hits: string[] = [];
    const names = ["/x/notpostgres", "postgres-evil", "/x/postgres.sh"] as const;
    let n = 0;
    for (const argv0 of names) {
      const dir = join(base, `bin-${n}`);
      n += 1;
      writePid(dir, "4242\n");
      const got = reapKills(dir, {
        cmdline: () => postgresArgv(argv0, join(dir, "data")),
        pgid: () => 4242,
      });
      if (got.kills.length > 0 || (got.error ?? "").includes("refusing")) hits.push(`${argv0} ${JSON.stringify(got)}`);
    }
    expect(hits).toEqual([]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

it("pgid 或 stat 讀不到時不殺，也不殺整群", () => {
  const base = mkdtempSync(join(tmpdir(), "sd-reaper-"));
  try {
    const hooked = join(base, "hook-null");
    writePid(hooked, "4242\n");
    const nullPgid = reapKills(hooked, {
      cmdline: () => postgresArgv("postgres", join(hooked, "data")),
      pgid: () => null,
    });
    expectNoSignal(nullPgid, "pgid null");

    const blew = join(base, "hook-throw");
    writePid(blew, "4242\n");
    const thrown = reapKills(blew, {
      cmdline: () => postgresArgv("postgres", join(blew, "data")),
      pgid: () => { throw new Error("pgid unreadable"); },
    });
    expectNoSignal(thrown, "pgid throw");

    // 不覆寫 stat，讀一個高於 pid_max 的 pid。kill 與 cmdline 仍是 hook。
    const missingPid = Number(deadParent);
    const missing = join(base, "proc-missing");
    writePid(missing, `${missingPid}\n`);
    const read = reapKills(missing, {
      cmdline: () => postgresArgv("postgres", join(missing, "data")),
    });
    expectNoSignal(read, "proc missing");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

it("cmdline 讀不到時不送任何 kill", () => {
  const base = mkdtempSync(join(tmpdir(), "sd-reaper-"));
  try {
    const missing = join(base, "null");
    writePid(missing, "4242\n");
    expectNoSignal(reapKills(missing, {
      cmdline: () => null,
      pgid: () => 4242,
    }), "null");
    const blew = join(base, "throw");
    writePid(blew, "4242\n");
    expectNoSignal(reapKills(blew, {
      cmdline: () => { throw new Error("cmdline unreadable"); },
      pgid: () => 4242,
    }), "throw");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

it("symlink 目錄只解除連結，不刪目標內容，也不殺程序", () => {
  const base = mkdtempSync(join(tmpdir(), "sd-reaper-"));
  try {
    const target = join(base, "target");
    writePid(target, "4242\n");
    writeFileSync(join(target, "payload"), "keep-this-bytes");
    const link = join(base, "link");
    symlinkSync(target, link);
    const got = reapKills(link, {
      cmdline: () => postgresArgv("postgres", join(link, "data")),
      pgid: () => 4242,
    });
    expectNoSignal(got, "symlink");
    expect(readFileSync(join(target, "payload"), "utf8")).toBe("keep-this-bytes");
    expect(readFileSync(join(target, "data", "postmaster.pid"), "utf8")).toBe("4242\n");
    expect(lstatSync(target).isDirectory()).toBe(true);
    expect(() => lstatSync(link)).toThrow();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

const LEADER = 4242;

function procStat(pgid: number, start: string, pid = LEADER): string {
  const head = ["S", "1", String(pgid)];
  const mid = Array.from({ length: 16 }, () => "0");
  return `${pid} (post gres) ${[...head, ...mid, start].join(" ")}`;
}

function withBase(body: (base: string) => void): void {
  const base = mkdtempSync(join(tmpdir(), "sd-reaper-"));
  try { body(base); } finally { rmSync(base, { recursive: true, force: true }); }
}

function ours(base: string, name: string, pid = LEADER): string {
  const dir = join(base, name);
  writePid(dir, `${pid}\n`);
  return dir;
}

function expectGroup(got: ReapOutcome, pid = LEADER): void {
  expect(got.error).toBeNull();
  expect(got.kills).toEqual([[-pid, "SIGKILL"]]);
}

function ownCmd(dir: string): Buffer {
  return postgresArgv("postgres", join(dir, "data"));
}

// 兩次 stat 的 starttime 不一致就不呼叫 kill。修正前忽略 stat，仍會殺。
it("stat 的 starttime 前後不一致就不呼叫 kill", () => {
  withBase((base) => {
    const dir = ours(base, "flip");
    let n = 0;
    const got = reapKills(dir, {
      cmdline: () => ownCmd(dir),
      pgid: () => LEADER,
      stat: () => procStat(LEADER, n++ === 0 ? "100" : "200"),
    });
    expectNoSignal(got, "flip");
  });
});

// stat 讀不到或讀取丟錯就不呼叫 kill。修正前 stat 失敗仍依 pgid 殺。
it("stat 讀不到或讀取丟錯就不呼叫 kill", () => {
  withBase((base) => {
    const missing = ours(base, "none");
    const blew = ours(base, "throw");
    const none = reapKills(missing, { cmdline: () => ownCmd(missing), pgid: () => LEADER, stat: () => null });
    const thrown = reapKills(blew, {
      cmdline: () => ownCmd(blew),
      pgid: () => LEADER,
      stat: () => { throw new Error("stat unreadable"); },
    });
    const bad = [none, thrown].filter((got) => got.kills.length > 0 || (got.error ?? "").includes("refusing"));
    expect(bad).toEqual([]);
  });
});

// starttime 穩定且 stat 的 pgid 等於該 pid 時，只殺該程序群。修正前不看 stat，pgid hook 為 50 時改殺單一 pid。
it("starttime 穩定且 cmdline 是我們的 postgres 時，只殺該程序群", () => {
  withBase((base) => {
    const dir = ours(base, "stable");
    expectGroup(reapKills(dir, {
      cmdline: () => ownCmd(dir),
      pgid: () => 50,
      stat: () => procStat(LEADER, "100"),
    }));
  });
});

// 兩次 stat 的 pgid 不一致時不呼叫 kill。修正前仍被 pgid hook 殺整群。
it("兩次 stat 的 pgid 不一致時不呼叫 kill", () => {
  withBase((base) => {
    const dir = ours(base, "pgid-flip");
    let n = 0;
    const got = reapKills(dir, {
      cmdline: () => ownCmd(dir),
      pgid: () => LEADER,
      stat: () => procStat(n++ === 0 ? LEADER : 50, "100"),
    });
    expectNoSignal(got, "pgid-flip");
  });
});

it("真實程序群首領的 starttime 沒變時，注入的 kill 只收到該負 pid", () => {
  withBase((base) => {
    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    const pid = child.pid ?? 0;
    const dir = ours(base, "live", pid);
    try {
      const got = reapKills(dir, { cmdline: () => ownCmd(dir) });
      expect(pid).toBeGreaterThan(1);
      expectGroup(got, pid);
      expect(pidAlive(pid)).toBe(true);
    } finally {
      stopChild(child, "SIGKILL");
    }
  });
});

// 資料目錄無法 realpath 時不呼叫 kill。修正前 resolve 不看 symlink，自連會被當成同一路徑而殺掉。
it("資料目錄無法 realpath 時不呼叫 kill", () => {
  withBase((base) => {
    const dir = ours(base, "loop");
    const got = reapKills(dir, {
      cmdline: () => {
        const data = join(dir, "data");
        renameSync(data, join(dir, "saved"));
        symlinkSync(data, data);
        return postgresArgv("postgres", data);
      },
      pgid: () => LEADER,
    });
    expectNoSignal(got, "loop");
  });
});

// -D 經 symlink 指到我們的資料目錄時仍殺該程序群。修正前 resolve 不跟隨 symlink，不會殺。
it("-D 經 symlink 指到我們的資料目錄時仍殺該程序群", () => {
  withBase((base) => {
    const dir = ours(base, "real");
    const link = join(base, "via");
    symlinkSync(join(dir, "data"), link);
    expectGroup(reapKills(dir, { cmdline: () => postgresArgv("postgres", link), pgid: () => LEADER }));
  });
});

// postmaster.pid 是 symlink 時不呼叫 kill。修正前 readFileSync 會跟隨 symlink。
it("postmaster.pid 是 symlink 時不呼叫 kill", () => {
  withBase((base) => {
    const dir = ours(base, "sym");
    const file = join(dir, "data", "postmaster.pid");
    const held = join(dir, "data", "pid.txt");
    renameSync(file, held);
    symlinkSync(held, file);
    expectNoSignal(reapKills(dir, { cmdline: () => ownCmd(dir), pgid: () => LEADER }), "symlink");
  });
});

// postmaster.pid 不在預期目錄內時不呼叫 kill。修正前 data 指到目錄外仍讀 pid 並殺。
it("postmaster.pid 不在預期目錄內時不呼叫 kill", () => {
  withBase((base) => {
    const dir = join(base, "ours");
    mkdirSync(dir);
    const outside = ours(base, "out");
    symlinkSync(join(outside, "data"), join(dir, "data"));
    expectNoSignal(reapKills(dir, { cmdline: () => ownCmd(dir), pgid: () => LEADER }), "outside");
  });
});

// postmaster.pid 不是一般檔案時不呼叫 kill，也不丟錯。修正前目錄會讓 readFileSync 丟 EISDIR。
it("postmaster.pid 不是一般檔案時不呼叫 kill，也不丟錯", () => {
  withBase((base) => {
    const dir = ours(base, "dirfile");
    rmSync(join(dir, "data", "postmaster.pid"));
    mkdirSync(join(dir, "data", "postmaster.pid"));
    const got = reapKills(dir, { cmdline: () => ownCmd(dir), pgid: () => LEADER });
    expect(got.error).toBeNull();
    expect(got.kills).toEqual([]);
  });
});

it("postmaster.pid 是 fifo 時不呼叫 kill", { timeout: 3000 }, () => {
  withBase((base) => {
    const dir = ours(base, "fifo");
    const file = join(dir, "data", "postmaster.pid");
    rmSync(file);
    const made = spawnSync("mkfifo", [file], { timeout: 3000 });
    expect(made.status, made.stderr).toBe(0);
    const got = reapKills(dir, { cmdline: () => ownCmd(dir), pgid: () => LEADER });
    expect(got.error).toBeNull();
    expect(got.kills).toEqual([]);
  });
});

it("一般檔 postmaster.pid 且 -D 就是資料目錄時，仍殺該程序群", () => {
  withBase((base) => {
    const dir = ours(base, "plain");
    expectGroup(reapKills(dir, { cmdline: () => ownCmd(dir), pgid: () => LEADER }));
  });
});

// stat 的 pgid 與已驗證的 pid 不符時不殺。修正前 pgid hook 仍是首領，會殺整群。
it("pgid 不等於已驗證的 pid 時不呼叫 kill", () => {
  withBase((base) => {
    const dir = ours(base, "member");
    const got = reapKills(dir, {
      cmdline: () => ownCmd(dir),
      pgid: () => LEADER,
      stat: () => procStat(50, "100"),
    });
    expectNoSignal(got, "member");
  });
});

// 程序群殺失敗時不退回單一 pid 或廣播。修正前群組殺丟錯後會再殺正的 pid。
it("程序群殺失敗時不退回單一 pid 或廣播", () => {
  withBase((base) => {
    const dir = ours(base, "fallback");
    const kills: KillCall[] = [];
    let error: string | null = null;
    try {
      guardRealKill(() => {
        reapDir(dir, {
          kill: (pid: number, sig: string) => {
            kills.push([pid, String(sig)]);
            if (pid < 0) throw new Error("group-fail");
          },
          cmdline: () => ownCmd(dir),
          pgid: () => LEADER,
          stat: () => procStat(LEADER, "100"),
        });
      });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    expect(error).toBeNull();
    expect(kills).toEqual([[-LEADER, "SIGKILL"]]);
  });
});

// 多個不同的 -D 時不呼叫 kill。修正前只看第一個 -D。
it("多個不同的 -D 時不呼叫 kill", () => {
  withBase((base) => {
    const dir = ours(base, "multi");
    const other = join(base, "other");
    mkdirSync(other);
    const data = join(dir, "data");
    const got = reapKills(dir, {
      cmdline: () => Buffer.from(`postgres\0-D\0${data}\0-D\0${other}\0`),
      pgid: () => LEADER,
    });
    expectNoSignal(got, "first-ours");
  });
});

it("前一個 -D 指向別處、最後一個才是我們的目錄時也不殺", () => {
  withBase((base) => {
    const dir = ours(base, "last");
    const other = join(base, "other");
    mkdirSync(other);
    const data = join(dir, "data");
    const got = reapKills(dir, {
      cmdline: () => Buffer.from(`postgres\0-D\0${other}\0-D\0${data}\0`),
      pgid: () => LEADER,
    });
    expectNoSignal(got, "last-ours");
  });
});

it("-D 重複且 realpath 相同時仍殺該程序群", () => {
  withBase((base) => {
    const dir = ours(base, "same");
    const link = join(base, "link");
    symlinkSync(join(dir, "data"), link);
    const data = join(dir, "data");
    expectGroup(reapKills(dir, {
      cmdline: () => Buffer.from(`postgres\0-D\0${data}\0-D\0${link}\0`),
      pgid: () => LEADER,
    }));
  });
});

// 懸空的 -D 沒有路徑時不呼叫 kill。修正前第一個 -D 已夠，後面的懸空 -D 被忽略。
it("懸空的 -D 沒有路徑時不呼叫 kill", () => {
  withBase((base) => {
    const dir = ours(base, "dangling");
    const data = join(dir, "data");
    const got = reapKills(dir, {
      cmdline: () => Buffer.from(`postgres\0-D\0${data}\0-D\0`),
      pgid: () => LEADER,
    });
    expectNoSignal(got, "dangling");
  });
});

it("-D 跟路徑寫在同一個參數、且就是資料目錄時，仍殺該程序群", () => {
  withBase((base) => {
    const dir = ours(base, "attached");
    const data = join(dir, "data");
    expectGroup(reapKills(dir, {
      cmdline: () => Buffer.from(`postgres\0-D${data}\0`),
      pgid: () => LEADER,
    }));
  });
});

function linkPid(base: string, name: string): { dir: string; root: string } {
  const dir = join(base, name);
  const root = join(base, `${name}-out`);
  mkdirSync(join(dir, "data"), { recursive: true });
  mkdirSync(join(root, "data"), { recursive: true });
  const target = join(root, "data", "postmaster.pid");
  writeFileSync(target, `${LEADER}\n`);
  const link = join(dir, "data", "postmaster.pid");
  symlinkSync(target, link);
  const expected = join(realpathSync(root), "data", "postmaster.pid");
  if (realpathSync(link) !== expected) throw new Error("pid link path diverged");
  return { dir, root };
}

function poseDir(dir: string, root: string): (path: string) => string {
  const posed = realpathSync(root);
  return (path: string) => (path === dir ? posed : realpathSync(path));
}

function openFollow(path: string, flags: number): number {
  return openSync(path, flags & ~constants.O_NOFOLLOW);
}

function asRegular(): FileStat {
  return { isFile: () => true, isSymbolicLink: () => false };
}

// 每層單獨測：注入只繞開另外兩層與 realpath 比對。拿掉被測的那一層就會殺。
it("lstat 看到不是一般檔時，開檔會跟隨連結也不殺", () => {
  withBase((base) => {
    const { dir, root } = linkPid(base, "layer-lstat");
    let opened = 0;
    const got = reapKills(dir, {
      open: (path, flags) => { opened += 1; return openFollow(path, flags); },
      realpath: poseDir(dir, root),
      cmdline: () => ownCmd(dir),
      pgid: () => LEADER,
    });
    expectNoSignal(got, "lstat");
    expect(opened).toBe(0);
  });
});

it("O_NOFOLLOW 讓最終元件的連結開不起來，lstat 與路徑放行也不殺", () => {
  withBase((base) => {
    const { dir, root } = linkPid(base, "layer-nofollow");
    let seen = 0;
    const got = reapKills(dir, {
      lstat: () => asRegular(),
      open: (path, flags) => { seen = flags; return openSync(path, flags); },
      realpath: poseDir(dir, root),
      cmdline: () => ownCmd(dir),
      pgid: () => LEADER,
    });
    expectNoSignal(got, "nofollow");
    expect(seen & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
  });
});

it("開啟的 fd 路徑不是預期 pid 檔時，內容是首領 pid 也不殺", () => {
  withBase((base) => {
    const dir = ours(base, "layer-fd");
    const pidFile = join(dir, "data", "postmaster.pid");
    writeFileSync(pidFile, "1\n");
    const evil = join(base, "not-ours.pid");
    writeFileSync(evil, `${LEADER}\n`);
    let opened = 0;
    let seen = "";
    const got = reapKills(dir, {
      open: (path, flags) => { opened += 1; seen = path; return openSync(evil, flags); },
      cmdline: () => ownCmd(dir),
      pgid: () => LEADER,
    });
    expectNoSignal(got, "fd");
    expect(opened).toBe(1);
    expect(seen).toBe(pidFile);
  });
});
