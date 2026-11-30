import { exec, execFile, execFileSync, execSync, fork, spawn, spawnSync } from "node:child_process";
import { expect, it } from "vitest";

declare function execa(file: string, args: readonly string[]): unknown;

/** 刻意不預載 guard。只給掃描讀，測試不得呼叫。 */
export function unguardedSample(cmd: string): void {
  spawn(process.execPath, ["-e", "1"]);
  spawnSync("node", ["-e", "1"]);
  execFile(process.execPath, ["-e", "1"]);
  execFileSync("node", ["-e", "1"]);
  fork(process.execPath, ["-e", "1"]);
  spawnSync("bash", ["-c", "true"]);
  exec("node -e 1");
  execSync("node -e 1");
  execa("node", ["-e", "1"]);
  spawn(cmd, ["-e", "1"]);
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  child.kill("SIGKILL");
}

it("固定樣本不在這裡派子程序", () => {
  expect(typeof unguardedSample).toBe("function");
});
