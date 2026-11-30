import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const GUARD_REAL_KILL = resolve(__dirname, "guard-real-kill.cjs");

const REAL_KILL = Symbol.for("semantic-defense.realKill");

type RawKill = (pid: number, signal: NodeJS.Signals | number) => boolean;

function harnessKill(): RawKill {
  const fn = Reflect.get(globalThis, REAL_KILL) as RawKill | undefined;
  if (typeof fn !== "function") throw new Error("real kill missing");
  return fn;
}

function readProc(pid: number, name: string): string {
  // pid 是這個行程剛派生子程序的數字，不是外部路徑。
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- /proc/<pid> 只讀自己的子程序
  return readFileSync(`/proc/${pid}/${name}`, "utf8");
}

function isOwnChild(pid: number): boolean {
  try {
    const ppid = Number(readProc(pid, "status").match(/^PPid:\s+(\d+)/m)?.[1]);
    return ppid === process.pid;
  } catch {
    return false;
  }
}

function isGroupLeader(pid: number): boolean {
  try {
    const stat = readProc(pid, "stat");
    const rest = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
    return Number(rest[2]) === pid;
  } catch {
    return false;
  }
}

/** 只對這個行程的子程序送信號。負 pid 還必須是它自己的程序群首領。 */
export function signalOwnChild(pid: number, signal: NodeJS.Signals | number): boolean {
  const target = Math.abs(pid);
  if (!isOwnChild(target)) throw new Error(`refusing ${String(signal)} to ${String(pid)}`);
  if (pid < 0 && !isGroupLeader(target)) throw new Error(`refusing group ${String(signal)} to ${String(pid)}`);
  return harnessKill()(pid, signal);
}

export function guardedNodeArgs(args: readonly string[]): string[] {
  return ["--require", GUARD_REAL_KILL, ...args];
}

export function guardEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const flag = `--require ${GUARD_REAL_KILL}`;
  const prev = next.NODE_OPTIONS ?? "";
  if (prev.includes("guard-real-kill.cjs")) return next;
  next.NODE_OPTIONS = prev ? `${prev} ${flag}` : flag;
  return next;
}
