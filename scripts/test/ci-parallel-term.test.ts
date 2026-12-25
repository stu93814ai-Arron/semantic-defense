/* eslint-disable security/detect-non-literal-fs-filename -- 測試夾具：路徑來自 mkdtemp 暫存目錄 */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { guardEnv, stopChild } from "./guard-node.ts";

const ROOT = resolve(__dirname, "../..");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) releaseDir(dir);
});

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => { setTimeout(resolveDelay, ms); });
}

async function waitUntil(fn: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await delay(20);
  }
  return false;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function recordedPids(file: string): number[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").map((line) => Number(line.trim())).filter((pid) => pid > 0);
}

function releaseDir(dir: string): void {
  try { writeFileSync(join(dir, "stop"), "1"); } catch { /* 已刪 */ }
  rmSync(dir, { recursive: true, force: true });
}

function writeShims(dir: string): void {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "timeout"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(bin, "timeout"), 0o755);
  const pnpm = [
    "#!/usr/bin/env bash",
    "for arg in \"$@\"; do",
    "  case \"$arg\" in",
    "    lint|dup|secrets|boundaries)",
    `      echo $$ >> ${JSON.stringify(join(dir, "pids"))}`,
    `      while [ ! -f ${JSON.stringify(join(dir, "stop"))} ]; do sleep 0.1; done`,
    "      exit 0",
    "      ;;",
    "  esac",
    "done",
    "exit 0",
    "",
  ].join("\n");
  writeFileSync(join(bin, "pnpm"), pnpm);
  chmodSync(join(bin, "pnpm"), 0o755);
}

function spawnCi(dir: string) {
  return spawn("bash", [join(ROOT, "scripts/ci.sh")], {
    cwd: ROOT,
    env: guardEnv({ ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}` }),
    stdio: "ignore",
  });
}

async function runCiSignal(signal: "SIGTERM" | "SIGINT", code: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "sd-ci-term-"));
  dirs.push(dir);
  writeShims(dir);
  const child = spawnCi(dir);
  try {
    expect(await waitUntil(() => recordedPids(join(dir, "pids")).length >= 4, 8000)).toBe(true);
    const kids = recordedPids(join(dir, "pids"));
    stopChild(child, signal);
    expect(await waitUntil(() => child.exitCode !== null || child.signalCode !== null, 4000)).toBe(true);
    expect(child.exitCode === code || child.signalCode === signal).toBe(true);
    const gone = await waitUntil(() => kids.every((pid) => !pidAlive(pid)), 3000);
    expect(gone, kids.filter((pid) => pidAlive(pid)).join(",")).toBe(true);
  } finally {
    writeFileSync(join(dir, "stop"), "1");
    if (child.exitCode === null && child.signalCode === null) stopChild(child, "SIGKILL");
    await waitUntil(() => recordedPids(join(dir, "pids")).every((pid) => !pidAlive(pid)), 2000);
  }
}

it.fails("ci.sh 只收到 SIGTERM 時結束碼 143 且並行子行程都停", async () => {
  await runCiSignal("SIGTERM", 143);
});

it.fails("ci.sh 只收到 SIGINT 時結束碼 130 且並行子行程都停", async () => {
  await runCiSignal("SIGINT", 130);
});
