/* eslint-disable security/detect-non-literal-fs-filename -- 掃描測試檔與讀 pid_max，路徑不是使用者輸入 */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { guardedNodeArgs } from "./guard-node.ts";

const ROOT = resolve(__dirname, "../..");
const GUARD = join(__dirname, "guard-real-kill.cjs");
const SKIP = new Set(["node_modules", "dist", "reports", "coverage", "playwright-report", "test-results", ".git"]);

function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  delete env.NODE_OPTIONS;
  return env;
}

function pidGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

function groupGone(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return false;
  } catch {
    return true;
  }
}

function absentPid(): number {
  const max = Number(readFileSync("/proc/sys/kernel/pid_max", "utf8"));
  const pid = max + 1000;
  expect(pidGone(pid), String(pid)).toBe(true);
  expect(groupGone(pid), String(-pid)).toBe(true);
  return pid;
}

const PROBE = [
  "const pid = Number(process.argv[1]);",
  "function hit(target, signal) {",
  "  try { process.kill(target, signal); return \"sent\"; }",
  "  catch (err) {",
  "    const code = err && err.code ? String(err.code) + \" \" : \"\";",
  "    return code + String((err && err.message) || err);",
  "  }",
  "}",
  "process.stdout.write(JSON.stringify({",
  "  positive: hit(pid, \"SIGKILL\"),",
  "  negative: hit(-pid, \"SIGKILL\"),",
  "  probe: hit(pid, 0),",
  "}));",
].join("\n");

it("守衛子程序擋下 SIGKILL，負 pid 也擋，signal 0 仍是真的探測", () => {
  const pid = absentPid();
  const ran = spawnSync(process.execPath, [
    "--require", join(__dirname, "guard-real-kill.cjs"), "-e", PROBE, String(pid),
  ], { encoding: "utf8", env: cleanEnv(), timeout: 3000 });
  expect(ran.status, ran.stderr).toBe(0);
  const body = JSON.parse(ran.stdout) as { positive: string; negative: string; probe: string };
  expect(body.positive).toBe(`refusing SIGKILL to ${pid}`);
  expect(body.negative).toBe(`refusing SIGKILL to ${-pid}`);
  expect(body.probe).not.toContain("refusing");
  expect(body.probe).toContain("ESRCH");
  expect(pidGone(pid)).toBe(true);
  expect(groupGone(pid)).toBe(true);
});

it("allowlist 只放行子程序自己的 pid，自我 SIGKILL 仍送得出去", () => {
  const ran = spawnSync(process.execPath, [
    "--require", join(__dirname, "guard-real-kill.cjs"),
    "-e", "process.kill(process.pid, 'SIGKILL'); process.stdout.write('still-alive')",
  ], { encoding: "utf8", env: cleanEnv({ SD_KILL_ALLOW: "self" }), timeout: 3000 });
  expect(ran.signal, ran.stderr).toBe("SIGKILL");
  expect(ran.stdout ?? "").not.toContain("still-alive");
});

// 假 kill 必須先於 guard 載入，guard 存到的底層才是假的。0 與 -1 就算 guard 放行也不會進系統。
const FAKE_UNDERLYING = [
  '"use strict";',
  'const fs = require("fs");',
  'const { ChildProcess } = require("node:child_process");',
  "function record(kind, pid, signal) {",
  '  fs.appendFileSync(process.env.SD_FAKE_KILL_LOG, kind + " " + String(pid) + " " + String(signal) + "\\n");',
  '  throw new Error("fake-kill");',
  "}",
  "process.kill = function fakeUnderlyingKill(pid, signal) { record(\"process.kill\", pid, signal); };",
  "process._kill = function fakeUnderscoreKill(pid, signal) { record(\"process._kill\", pid, signal); };",
  "ChildProcess.prototype.kill = function fakeChildKill(signal) { record(\"child.kill\", this && this.pid, signal); };",
  "",
].join("\n");

const SELF_HITS = [
  "const foreign = Number(process.env.SD_KILL_TARGET);",
  "const targets = [foreign, -process.pid, 0, -1, \"self\"];",
  "function hit(target) {",
  "  try { process.kill(target, \"SIGKILL\"); return \"sent\"; }",
  "  catch (err) { return String((err && err.message) || err); }",
  "}",
  "process.stdout.write(JSON.stringify({ pid: process.pid, hits: targets.map(hit) }));",
].join("\n");

const STRING_PID = [
  "const pid = process.pid;",
  "let message = \"sent\";",
  "try { process.kill(String(pid), \"SIGKILL\"); }",
  "catch (err) { message = String((err && err.message) || err); }",
  "process.stdout.write(JSON.stringify({ pid: pid, message: message }));",
].join("\n");

const ONE_PID = [
  "const target = Number(process.env.SD_KILL_TARGET);",
  "try { process.kill(target, \"SIGKILL\"); process.stdout.write(\"sent\"); }",
  "catch (err) { process.stdout.write(String((err && err.message) || err)); }",
].join("\n");

function withKillStub(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "sd-fake-kill-"));
  writeFileSync(join(dir, "fake.cjs"), FAKE_UNDERLYING);
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function spawnGuarded(dir: string, allow: string, script: string, arg: string) {
  const log = join(dir, "kills.log");
  rmSync(log, { force: true });
  const ran = spawnSync(process.execPath, [
    "--require", join(dir, "fake.cjs"), "--require", join(__dirname, "guard-real-kill.cjs"), "-e", script,
  ], {
    encoding: "utf8",
    env: cleanEnv({ SD_KILL_ALLOW: allow, SD_FAKE_KILL_LOG: log, SD_KILL_TARGET: arg }),
    timeout: 3000,
  });
  return {
    status: ran.status,
    stdout: ran.stdout ?? "",
    stderr: ran.stderr ?? "",
    log: existsSync(log) ? readFileSync(log, "utf8") : "",
  };
}

it("self 不放行高 pid、-自己、0、-1 與字串 self", () => {
  const foreign = absentPid();
  withKillStub((dir) => {
    const got = spawnGuarded(dir, "self", SELF_HITS, String(foreign));
    expect(got.status, got.stderr).toBe(0);
    expect(got.log, got.stdout).toBe("");
    const body = JSON.parse(got.stdout) as { pid: number; hits: string[] };
    expect(body.hits).toEqual([
      `refusing SIGKILL to ${foreign}`,
      `refusing SIGKILL to ${-body.pid}`,
      "refusing SIGKILL to 0",
      "refusing SIGKILL to -1",
      "refusing SIGKILL to self",
    ]);
    expect(pidGone(foreign)).toBe(true);
  });
});

it("self 不放行字串形式的自己的 pid", () => {
  withKillStub((dir) => {
    const got = spawnGuarded(dir, "self", STRING_PID, "0");
    expect(got.status, got.stderr).toBe(0);
    expect(got.log, got.stdout).toBe("");
    const body = JSON.parse(got.stdout) as { pid: number; message: string };
    expect(body.message).toBe(`refusing SIGKILL to ${body.pid}`);
  });
});

it("SD_KILL_ALLOW 設成 4242 或 -4242 也不放行", () => {
  withKillStub((dir) => {
    for (const target of [4242, -4242]) {
      const got = spawnGuarded(dir, String(target), ONE_PID, String(target));
      expect(got.log, `${target} ${got.stdout}`).toBe("");
      expect(got.stdout, got.stderr).toBe(`refusing SIGKILL to ${target}`);
    }
  });
});

const OWN_PID = [
  "try { process.kill(process.pid, \"SIGKILL\"); process.stdout.write(\"sent\"); }",
  "catch (err) { process.stdout.write(String((err && err.message) || err)); }",
].join("\n");

it("SD_KILL_ALLOW 不是 self 時連自己的 pid 也拒絕", () => {
  withKillStub((dir) => {
    for (const allow of ["nope", "self,4242"]) {
      const got = spawnGuarded(dir, allow, OWN_PID, "0");
      expect(got.status, got.stderr).toBe(0);
      expect(got.log, `${allow} ${got.stdout}`).toBe("");
      expect(got.stdout, got.stderr).toMatch(/^refusing SIGKILL to \d+$/);
    }
  });
});

const NO_SIGNAL = [
  "const target = Number(process.env.SD_KILL_TARGET);",
  "try { process.kill(target); process.stdout.write(\"sent\"); }",
  "catch (err) { process.stdout.write(String((err && err.message) || err)); }",
].join("\n");

it("沒寫 signal 時預設 SIGTERM 也要拒絕", () => {
  const foreign = absentPid();
  withKillStub((dir) => {
    const got = spawnGuarded(dir, "self", NO_SIGNAL, String(foreign));
    expect(got.status, got.stderr).toBe(0);
    expect(got.log, got.stdout).toBe("");
    expect(got.stdout, got.stderr).toBe(`refusing SIGTERM to ${foreign}`);
    expect(pidGone(foreign)).toBe(true);
  });
});

const BYPASS = [
  'const { ChildProcess } = require("node:child_process");',
  "const pid = Number(process.env.SD_KILL_TARGET);",
  "function hit(fn) {",
  "  try { fn(); return \"sent\"; }",
  "  catch (err) { return String((err && err.message) || err); }",
  "}",
  "const child = Object.create(ChildProcess.prototype);",
  "child.pid = pid;",
  "process.stdout.write(JSON.stringify({",
  "  underKill: hit(() => process._kill(pid, \"SIGKILL\")),",
  "  underProbe: hit(() => process._kill(pid, 0)),",
  "  underDefault: hit(() => process._kill(pid)),",
  "  childKill: hit(() => child[\"kill\"](\"SIGKILL\")),",
  "  childProbe: hit(() => child[\"kill\"](0)),",
  "  childDefault: hit(() => child[\"kill\"]()),",
  "}));",
].join("\n");

// 實作後 it.fails 已改回 it()。process._kill 的 signal 0 交給底層；偽造的 child.kill 一律拒絕。
it("process._kill 的 signal 0 交給底層，偽造的 child.kill 一律拒絕", () => {
  const pid = absentPid();
  withKillStub((dir) => {
    const got = spawnGuarded(dir, "", BYPASS, String(pid));
    expect(got.status, got.stderr).toBe(0);
    const body = JSON.parse(got.stdout) as {
      underKill: string; underProbe: string; underDefault: string;
      childKill: string; childProbe: string; childDefault: string;
    };
    expect(body.underKill, got.log).toBe(`refusing SIGKILL to ${pid}`);
    expect(body.childKill, got.log).toBe(`refusing SIGKILL to ${pid}`);
    expect(body.underDefault, got.log).toBe(`refusing SIGTERM to ${pid}`);
    expect(body.childDefault, got.log).toBe(`refusing SIGTERM to ${pid}`);
    expect(body.childProbe, got.log).toBe(`refusing 0 to ${pid}`);
    expect(got.log, got.stdout).not.toContain("SIGKILL");
    expect(body.underProbe, got.log).not.toContain("refusing");
    expect(got.log).not.toContain("child.kill");
    expect(got.log).toContain(`process._kill ${pid} 0`);
    expect(pidGone(pid)).toBe(true);
  });
});

// 實作後 it.fails 已改回 it()。vitest worker 以 execArgv 預載同一個 hook。
it("vitest worker 拒絕對別的 pid 送 SIGKILL", () => {
  const pid = absentPid();
  let message = "sent";
  try { process.kill(pid, "SIGKILL"); } catch (err) { message = err instanceof Error ? err.message : String(err); }
  expect(message).toBe(`refusing SIGKILL to ${pid}`);
  expect(process.execArgv.join(" ")).toContain("guard-real-kill.cjs");
  expect(pidGone(pid)).toBe(true);
  expect(groupGone(pid)).toBe(true);
});

function listTests(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) listTests(path, out);
    else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name)) out.push(path);
  }
}

function nodeMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /(?:spawnSync|spawn|execFileSync|execFile|fork|runChild)\(\s*(?:process\.execPath|["']node["'])\s*,\s*([\s\S]{0,240})/g;
  for (const match of source.matchAll(re)) {
    const head = match[1] ?? "";
    if (head.includes("guardedNodeArgs") || head.includes("guard-real-kill.cjs") || head.includes("GUARD_REAL_KILL")) continue;
    hits.push(`${file}: ${head.slice(0, 60).replace(/\s+/g, " ")}`);
  }
  return hits;
}

function bashMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /(?:spawnSync|spawn|execFileSync|execFile)\(\s*["'](?:bash|sh)["'][\s\S]{0,500}/g;
  for (const match of source.matchAll(re)) {
    if (!match[0].includes("guardEnv")) hits.push(`${file}: bash`);
  }
  return hits;
}

function hasGuard(head: string): boolean {
  return head.includes("guardedNodeArgs")
    || head.includes("guard-real-kill.cjs")
    || head.includes("GUARD_REAL_KILL")
    || head.includes("guardEnv");
}

function missTag(raw: string): string {
  if (raw === "exec") return "bare-exec";
  if (raw.startsWith("execa")) return "execa";
  return raw;
}

function at(source: string, i: number): string {
  return source.charAt(i);
}

function eatString(source: string, start: number): number {
  const quote = at(source, start);
  let i = start + 1;
  while (i < source.length) {
    if (at(source, i) === "\\") { i += 2; continue; }
    if (at(source, i) === quote) return i + 1;
    i += 1;
  }
  return source.length;
}

function callSpan(source: string, open: number): string {
  let depth = 0;
  let i = open;
  while (i < source.length) {
    const ch = at(source, i);
    if (ch === "'" || ch === "\"" || ch === "`") { i = eatString(source, i); continue; }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
    i += 1;
  }
  return source.slice(open);
}

function lineAt(source: string, index: number): string {
  const lineStart = source.lastIndexOf("\n", index) + 1;
  const lineEnd = source.indexOf("\n", index);
  return source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd);
}

function enclosing(source: string, index: number): string[] {
  const stack: number[] = [];
  const found: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = at(source, i);
    if (ch === "'" || ch === "\"" || ch === "`") { i = eatString(source, i); continue; }
    if (ch === "{") { stack.push(i); i += 1; continue; }
    if (ch !== "}") { i += 1; continue; }
    const open = stack.pop();
    if (open !== undefined && index >= open && index <= i) found.push(source.slice(open, i + 1));
    i += 1;
  }
  return found;
}

function bodyAround(source: string, index: number): string {
  const found = enclosing(source, index);
  return found.length > 0 ? found.join("\n") : lineAt(source, index);
}

function commandMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const execaName = "exec" + "a";
  const re = new RegExp(`(?<!\\.)\\b(execSync|${execaName}(?:\\.sync)?|exec)\\s*\\(`, "g");
  for (const match of source.matchAll(re)) {
    const at = match.index ?? 0;
    if (hasGuard(callSpan(source, source.indexOf("(", at)))) continue;
    hits.push(`${file}: miss:${missTag(match[1] ?? "")}`);
  }
  return hits;
}

function variableSpawnMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /\b(spawnSync|spawn)\(\s*([A-Za-z_$][\w$]*)\s*,/g;
  for (const match of source.matchAll(re)) {
    if (match[2] === "process") continue;
    const at = match.index ?? 0;
    if (hasGuard(callSpan(source, source.indexOf("(", at)))) continue;
    hits.push(`${file}: miss:spawn-var`);
  }
  return hits;
}

function childKillMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  for (const match of source.matchAll(/(?<!process)\.kill\s*\(/g)) {
    const at = match.index ?? 0;
    if (hasGuard(bodyAround(source, at))) continue;
    hits.push(`${file}: miss:child.kill`);
  }
  return hits;
}

function workerCalls(source: string, file: string, re: RegExp): string[] {
  const hits: string[] = [];
  for (const match of source.matchAll(re)) {
    const open = source.indexOf("(", match.index ?? 0);
    if (open < 0 || hasGuard(callSpan(source, open))) continue;
    hits.push(`${file}: miss:worker`);
  }
  return hits;
}

function workerMiss(source: string, file: string): string[] {
  const plain = workerCalls(source, file, /\bnew\s+Worker\s*\(/g);
  const dotted = workerCalls(source, file, /\bnew\s+[A-Za-z_$][\w$]*\.Worker\s*\(/g);
  return [...plain, ...dotted];
}

function isProcessBracket(source: string, index: number): boolean {
  const before = source.slice(Math.max(0, index - 32), index);
  return /(?:^|[^\w$])process\s*$/.test(before);
}

function bracketKillMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /\[\s*(["'`])kill\1\s*\]\s*\(/g;
  for (const match of source.matchAll(re)) {
    const at = match.index ?? 0;
    if (isProcessBracket(source, at) || hasGuard(bodyAround(source, at))) continue;
    hits.push(`${file}: miss:child["kill"]`);
  }
  return hits;
}

function reflectKillMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /Reflect\.apply\(\s*[A-Za-z_$][\w$]*(?:\.kill\b|\s*\[\s*(['"])kill\1\s*\])/g;
  for (const match of source.matchAll(re)) {
    if (hasGuard(bodyAround(source, match.index ?? 0))) continue;
    hits.push(`${file}: miss:reflect`);
  }
  return hits;
}

function hasKillBinding(source: string): boolean {
  return /(?:const|let|var)\s*\{[^}]*\bkill\b[^}]*\}\s*=/.test(source);
}

function declaredKill(source: string, index: number): boolean {
  return /function\s*$/.test(source.slice(Math.max(0, index - 24), index));
}

function destructureKillMiss(source: string, file: string): string[] {
  if (!hasKillBinding(source)) return [];
  const hits: string[] = [];
  for (const match of source.matchAll(/(?<![\w$.])kill\s*\(/g)) {
    const at = match.index ?? 0;
    if (declaredKill(source, at) || hasGuard(bodyAround(source, at))) continue;
    hits.push(`${file}: miss:destructure`);
  }
  return hits;
}

function killishReceiver(name: string): boolean {
  if (name === "process") return false;
  return /child|worker/i.test(name) || /^(?:proc|cp)$/i.test(name);
}

function keyAssignedKill(source: string, key: string): boolean {
  if (!key) return false;
  for (const match of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]*)/g)) {
    if ((match[1] ?? "") === key && (match[2] ?? "").includes("kill")) return true;
  }
  return false;
}

// 變數鍵只在接收者像 child／worker，或鍵被指到含 kill 的值時才報。process 沿用字面中括號的放行。
function computedKeyMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /(?:^|[^\w$])([A-Za-z_$][\w$]*)\s*\[\s*([A-Za-z_$][\w$]*)\s*\]\s*\(/g;
  for (const match of source.matchAll(re)) {
    const recv = match[1] ?? "";
    if (recv === "process") continue;
    if (!killishReceiver(recv) && !keyAssignedKill(source, match[2] ?? "")) continue;
    if (hasGuard(bodyAround(source, match.index ?? 0))) continue;
    hits.push(`${file}: miss:computed-key`);
  }
  return hits;
}

function killCallMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const plain = /\.kill\s*\.\s*call\s*\(/g;
  const commented = /\.kill\s*\/\*[\s\S]*?\*\/\s*\.\s*call\s*\(/g;
  for (const match of [...source.matchAll(plain), ...source.matchAll(commented)]) {
    if (hasGuard(bodyAround(source, match.index ?? 0))) continue;
    hits.push(`${file}: miss:kill-call`);
  }
  return hits;
}

function concatKeyMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /\[\s*(['"])k\1\s*\+\s*(['"])ill\2\s*\]\s*\(/g;
  for (const match of source.matchAll(re)) {
    if (hasGuard(bodyAround(source, match.index ?? 0))) continue;
    hits.push(`${file}: miss:concat-key`);
  }
  return hits;
}

function globalKillCall(rest: string): boolean {
  const dotted = rest.match(/^\s*\.\s*([A-Za-z]+)\s*\(/);
  if (dotted?.[1] === "kill") return true;
  const bracket = rest.match(/^\s*\[\s*(['"])([A-Za-z]+)\1\s*\]\s*\(/);
  return bracket?.[2] === "kill";
}

function globalProcessKillMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const host = /(?:globalThis\s*\.\s*process|global\s*\[\s*(['"])process\1\s*\])/g;
  for (const match of source.matchAll(host)) {
    const at = match.index ?? 0;
    if (!globalKillCall(source.slice(at + match[0].length))) continue;
    if (hasGuard(bodyAround(source, at))) continue;
    hits.push(`${file}: miss:global-process-kill`);
  }
  return hits;
}

function pushFunctionKillName(names: string[], source: string, re: RegExp): void {
  for (const match of source.matchAll(re)) {
    const open = source.indexOf("(", (match.index ?? 0) + match[0].length - 1);
    if (open < 0 || !callSpan(source, open).includes("kill")) continue;
    const name = match[1] ?? "";
    if (name) names.push(name);
  }
}

function functionKillNames(source: string): string[] {
  const names: string[] = [];
  pushFunctionKillName(names, source, /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*Function\s*\(/g);
  pushFunctionKillName(names, source, /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+Function\s*\(/g);
  return names;
}

function functionKillMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const names = functionKillNames(source);
  for (const match of source.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!names.includes(match[1] ?? "")) continue;
    if (hasGuard(bodyAround(source, match.index ?? 0))) continue;
    hits.push(`${file}: miss:function-kill`);
  }
  const concat = /Function\s*\([^)]*\)\s*\(\s*\)\s*\[\s*(['"])k\1\s*\+\s*(['"])ill\2\s*\]\s*\(/g;
  for (const match of source.matchAll(concat)) {
    if (hasGuard(bodyAround(source, match.index ?? 0))) continue;
    hits.push(`${file}: miss:function-kill`);
  }
  return hits;
}

function pushAlias(names: string[], source: string, re: RegExp): void {
  for (const match of source.matchAll(re)) {
    const name = match[1] ?? "";
    if (name && name !== "Worker") names.push(name);
  }
}

function collectWorkerAs(names: string[], spec: string, alias: RegExp): void {
  for (const match of spec.matchAll(alias)) {
    const name = match[1] ?? "";
    if (name && name !== "Worker") names.push(name);
  }
}

function importWorkerAliases(source: string): string[] {
  const names: string[] = [];
  const re = /import\s*\{([^}]+)\}\s*from\s*['"](?:node:)?worker_threads['"]/g;
  for (const match of source.matchAll(re)) {
    collectWorkerAs(names, match[1] ?? "", /(?:^|,)\s*Worker\s+as\s+([A-Za-z_$][\w$]*)/g);
  }
  return names;
}

function pulledWorkerAliases(source: string): string[] {
  const names: string[] = [];
  const from = "(?:await\\s+import|require)\\s*\\(\\s*['\"](?:node:)?worker_threads['\"]\\s*\\)";
  const created = "createRequire\\s*\\([^)]*\\)\\s*\\(\\s*['\"](?:node:)?worker_threads['\"]\\s*\\)";
  const re = new RegExp(`(?:const|let|var)\\s*\\{([^}]+)\\}\\s*=\\s*(?:${from}|${created})`, "g");
  for (const match of source.matchAll(re)) {
    collectWorkerAs(names, match[1] ?? "", /(?:^|,)\s*Worker\s*:\s*([A-Za-z_$][\w$]*)/g);
  }
  return names;
}

function workerAliasNames(source: string): string[] {
  const names: string[] = [];
  pushAlias(names, source, /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?<![\w$])Worker\b/g);
  pushAlias(names, source, /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[A-Za-z_$][\w$]*\.Worker\b/g);
  names.push(...importWorkerAliases(source), ...pulledWorkerAliases(source));
  return names;
}

function aliasWorkerMiss(source: string, file: string): string[] {
  const names = workerAliasNames(source);
  if (names.length === 0) return [];
  const hits: string[] = [];
  for (const match of source.matchAll(/\bnew\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!names.includes(match[1] ?? "")) continue;
    const open = source.indexOf("(", match.index ?? 0);
    if (open < 0 || hasGuard(callSpan(source, open))) continue;
    hits.push(`${file}: miss:alias-worker`);
  }
  return hits;
}

function requireWorkerMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /new\s+\(\s*require\(\s*(['"])(?:node:)?worker_threads\1\s*\)\s*\.Worker\s*\)/g;
  for (const match of source.matchAll(re)) {
    const open = source.indexOf("(", (match.index ?? 0) + match[0].length);
    if (open < 0 || hasGuard(callSpan(source, open))) continue;
    hits.push(`${file}: miss:require-worker`);
  }
  return hits;
}

function dynamicWorkerMiss(source: string, file: string): string[] {
  const hits: string[] = [];
  const re = /new\s*\(\s*await\s+import\(\s*(['"])(?:node:)?worker_threads\1\s*\)\s*\)\s*\.Worker/g;
  for (const match of source.matchAll(re)) {
    const open = source.indexOf("(", (match.index ?? 0) + match[0].length);
    if (open < 0 || hasGuard(callSpan(source, open))) continue;
    hits.push(`${file}: miss:dynamic-worker`);
  }
  return hits;
}

function fileMisses(source: string, file: string): string[] {
  return [
    ...nodeMiss(source, file),
    ...bashMiss(source, file),
    ...commandMiss(source, file),
    ...variableSpawnMiss(source, file),
    ...childKillMiss(source, file),
    ...bracketKillMiss(source, file),
    ...workerMiss(source, file),
    ...reflectKillMiss(source, file),
    ...destructureKillMiss(source, file),
    ...computedKeyMiss(source, file),
    ...killCallMiss(source, file),
    ...aliasWorkerMiss(source, file),
    ...requireWorkerMiss(source, file),
    ...concatKeyMiss(source, file),
    ...globalProcessKillMiss(source, file),
    ...functionKillMiss(source, file),
    ...dynamicWorkerMiss(source, file),
  ];
}

function unguarded(): string[] {
  const files: string[] = [];
  listTests(ROOT, files);
  const hits: string[] = [];
  for (const file of files) hits.push(...fileMisses(readFileSync(file, "utf8"), file));
  return hits;
}

const FIXTURE = join(__dirname, "fixtures/unguarded-kill.fixture.ts");

function fixtureHits(): string[] {
  return fileMisses(readFileSync(FIXTURE, "utf8"), FIXTURE);
}

it("每個會派 node 或 bash 子程序的測試都帶上 guard-real-kill", () => {
  expect(unguarded().filter((hit) => !hit.includes(FIXTURE))).toEqual([]);
});

it("掃描會抓到刻意未掛 guard 的固定樣本", () => {
  const hits = fixtureHits();
  expect(hits.some((hit) => hit.includes("-e"))).toBe(true);
  expect(hits.some((hit) => hit.endsWith(": bash"))).toBe(true);
});

// 實作後 it.fails 已改回 it()。掃描補上 exec、execSync、execa、變數 spawn 與 child.kill。
it("掃描涵蓋 exec、execSync、execa、變數 spawn 與 child.kill", () => {
  const hits = fixtureHits().join("\n");
  for (const tag of ["miss:bare-exec", "miss:execSync", "miss:execa", "miss:spawn-var", "miss:child.kill"]) {
    expect(hits, tag).toContain(tag);
  }
});

// 實作後 it.fails 已改回 it()。未帶 guard 的 new Worker（含 execArgv: []）要報 miss:worker。
it("掃描抓到未掛 guard 的 Worker，含把 execArgv 清空", () => {
  const hits = fixtureHits().filter((hit) => hit.endsWith("miss:worker"));
  expect(hits).toHaveLength(2);
});

it("Worker 的 execArgv 帶上 guard 就不算漏網", () => {
  const src = "new Worker(\"./w.js\", { execArgv: [\"--require\", \"guard-real-kill.cjs\"] });";
  expect(workerMiss(src, "ok.ts")).toEqual([]);
});

it("new worker_threads.Worker 未帶 guard 也算漏網", () => {
  const src = ["new", "worker_threads.Worker(\"./w.js\", { execArgv: [] })"].join(" ");
  expect(workerMiss(src, "w.ts")).toEqual(["w.ts: miss:worker"]);
});

// 實作後 it.fails 已改回 it()。child["kill"] 與 child['kill'] 不再躲過掃描。
it("掃描抓到中括號 kill", () => {
  const hits = fixtureHits().filter((hit) => hit.endsWith("miss:child[\"kill\"]"));
  expect(hits).toHaveLength(2);
});

it("process 的中括號 kill 不是 child.kill 漏網", () => {
  expect(bracketKillMiss("process[\"kill\"](1, 0);", "p.ts")).toEqual([]);
  expect(bracketKillMiss("process['kill'](1, 0);", "p.ts")).toEqual([]);
});

it("函式裡有 guard 的中括號 kill 不算漏網", () => {
  const src = [
    "function sample(child) {",
    "  spawn(process.execPath, guardedNodeArgs([\"-e\", \"0\"]));",
    "  child[\"kill\"](\"SIGKILL\");",
    "}",
  ].join("\n");
  expect(bracketKillMiss(src, "ok.ts")).toEqual([]);
});

// 實作後 it.fails 已改回 it()。六種間接寫法要報各自的 miss。
// 字串拆開，避免這個測試檔自己被掃描當成漏網。
it("掃描抓到 Reflect.apply 呼叫 child 或 process 的 kill", () => {
  const child = ["Reflect.apply(child.k", "ill, child, [9])"].join("");
  const proc = ["Reflect.apply(process.k", "ill, process, [9])"].join("");
  expect(fileMisses(child, "a.ts").join("\n")).toContain("miss:reflect");
  expect(fileMisses(proc, "b.ts").join("\n")).toContain("miss:reflect");
});

it("掃描抓到從 child 或 process 解構 kill 再呼叫", () => {
  const child = ["const { k", "ill } = child;\nk", "ill(9);"].join("");
  const proc = ["const { k", "ill } = process;\nk", "ill(1, 9);"].join("");
  expect(fileMisses(child, "a.ts").join("\n")).toContain("miss:destructure");
  expect(fileMisses(proc, "b.ts").join("\n")).toContain("miss:destructure");
});

it("掃描抓到 Worker 取別名後 new", () => {
  const src = ["const W = Work", "er;\nnew W(\"./w.js\");"].join("");
  expect(fileMisses(src, "a.ts").join("\n")).toContain("miss:alias-worker");
});

it("掃描抓到變數鍵的 child 呼叫", () => {
  const src = ["const k = name;\nchild[k", "](9);"].join("");
  expect(fileMisses(src, "a.ts").join("\n")).toContain("miss:computed-key");
});

it("掃描抓到 require 出來的 Worker", () => {
  const src = ["new (require(\"node:worker_threads\").", "Worker)(\"./w.js\")"].join("");
  expect(fileMisses(src, "a.ts").join("\n")).toContain("miss:require-worker");
});

it("掃描抓到 child 或 process 的 kill.call", () => {
  const child = ["child.k", "ill.call(child, 9)"].join("");
  const proc = ["process.k", "ill.call(process, 1, 9)"].join("");
  expect(fileMisses(child, "a.ts").join("\n")).toContain("miss:kill-call");
  expect(fileMisses(proc, "b.ts").join("\n")).toContain("miss:kill-call");
});

it("函式裡有 guard 的間接 kill 不算漏網", () => {
  const head = "function sample(child) {\n  spawn(process.execPath, guardedNodeArgs([\"-e\", \"0\"]));\n  ";
  const tail = "\n}";
  const reflect = [head, "Reflect.apply(child.k", "ill, child, [9]);", tail].join("");
  const pulled = [head, "const { k", "ill } = child;\nk", "ill(9);", tail].join("");
  const keyed = [head, "child[k", "](9);", tail].join("");
  const called = [head, "child.k", "ill.call(child, 9);", tail].join("");
  expect(fileMisses(reflect, "ok.ts").join("\n")).not.toContain("miss:reflect");
  expect(fileMisses(pulled, "ok.ts").join("\n")).not.toContain("miss:destructure");
  expect(fileMisses(keyed, "ok.ts").join("\n")).not.toContain("miss:computed-key");
  expect(fileMisses(called, "ok.ts").join("\n")).not.toContain("miss:kill-call");
});

it("參數帶 guard 的 Worker 別名與 require 不算漏網", () => {
  const alias = ["const W = Work", "er;\nnew W(\"./w.js\", { execArgv: [\"--require\", \"guard-real-kill.cjs\"] });"].join("");
  const required = ["new (require(\"node:worker_threads\").", "Worker)(\"./w.js\", { execArgv: [\"guard-real-kill.cjs\"] });"].join("");
  expect(fileMisses(alias, "ok.ts").join("\n")).not.toContain("miss:alias-worker");
  expect(fileMisses(required, "ok.ts").join("\n")).not.toContain("miss:require-worker");
});

it("process 的變數鍵呼叫不是 child 漏網", () => {
  expect(fileMisses("process[k](1, 0);", "p.ts").join("\n")).not.toContain("miss:computed-key");
});

// 字串拆開，避免這個測試檔自己被掃描當成漏網。實作後 it.fails 已改回 it()。
it("掃描抓到 process 串接鍵 kill", () => {
  const dq = ["process['k' + 'il", "l'](9, 'SIGKILL')"].join("");
  const sq = ["process[\"k\" + \"il", "l\"](9, \"SIGKILL\")"].join("");
  expect(fileMisses(dq, "a.ts").join("\n")).toMatch(/miss:/);
  expect(fileMisses(sq, "b.ts").join("\n")).toMatch(/miss:/);
});

it("掃描抓到 globalThis.process 的 kill", () => {
  const dotted = ["globalThis.process.k", "ill(9, 'SIGKILL')"].join("");
  const bracket = ["globalThis.process['k", "ill'](9, 'SIGKILL')"].join("");
  const viaGlobal = ["global['process'].k", "ill(9, 'SIGKILL')"].join("");
  expect(fileMisses(dotted, "a.ts").join("\n")).toMatch(/miss:/);
  expect(fileMisses(bracket, "b.ts").join("\n")).toMatch(/miss:/);
  expect(fileMisses(viaGlobal, "c.ts").join("\n")).toMatch(/miss:/);
  expect(fileMisses("process.kill(9, 0);", "p.ts").join("\n")).not.toMatch(/miss:child\.kill|miss:global-process-kill/);
});

it("掃描抓到註解隔開的 kill.call", () => {
  const src = ["child.k", "ill/*x*/.call(child, 9)"].join("");
  expect(fileMisses(src, "a.ts").join("\n")).toMatch(/miss:/);
});

it("掃描抓到 Reflect.apply 的中括號 kill", () => {
  const src = ["Reflect.apply(child['k", "ill'], child, [9])"].join("");
  expect(fileMisses(src, "a.ts").join("\n")).toMatch(/miss:/);
});

it("掃描抓到 Function 綁出的 kill 再呼叫", () => {
  const bound = ["const k = Fun", "ction('return process.k", "ill')(); k(9, 'SIGKILL')"].join("");
  const neu = ["const k = new Fun", "ction('c','return c.k", "ill')(child); k(9)"].join("");
  const concat = ["Fun", "ction('return process')()['k'+'il", "l'](9)"].join("");
  expect(fileMisses(bound, "a.ts").join("\n")).toMatch(/miss:/);
  expect(fileMisses(neu, "b.ts").join("\n")).toMatch(/miss:/);
  expect(fileMisses(concat, "c.ts").join("\n")).toMatch(/miss:/);
});

it("掃描抓到 import 別名的 Worker", () => {
  const src = ["import { Work", "er as W } from 'node:worker_threads'; new W('./w.js')"].join("");
  expect(fileMisses(src, "a.ts").join("\n")).toMatch(/miss:/);
});

it("掃描抓到 await import 的 Worker", () => {
  const src = ["new (await import('node:worker_threa", "ds')).Work", "er('./w.js')"].join("");
  expect(fileMisses(src, "a.ts").join("\n")).toMatch(/miss:/);
});

it("掃描抓到解構別名的 Worker", () => {
  const req = ["const { Work", "er: W } = require('node:worker_threa", "ds'); new W('./w.js')"].join("");
  const dyn = ["const { Work", "er: W } = await import('node:worker_threa", "ds'); new W('./w.js')"].join("");
  expect(fileMisses(req, "a.ts").join("\n")).toMatch(/miss:/);
  expect(fileMisses(dyn, "b.ts").join("\n")).toMatch(/miss:/);
});

it("無關物件的變數鍵呼叫不是 computed-key 漏網", () => {
  const src = ["const obj = { a: () => 1 }; obj[key", "]()"].join("");
  expect(fileMisses(src, "a.ts").join("\n")).not.toContain("miss:computed-key");
});

it("函式裡有 guard 的殘餘 kill 寫法不算漏網", () => {
  const head = "function sample(child) {\n  spawn(process.execPath, guardedNodeArgs([\"-e\", \"0\"]));\n  ";
  const tail = "\n}";
  const concat = [head, "process['k' + 'il", "l'](9, 'SIGKILL');", tail].join("");
  const glob = [head, "globalThis.process.k", "ill(9, 'SIGKILL');", tail].join("");
  const commented = [head, "child.k", "ill/*x*/.call(child, 9);", tail].join("");
  const reflect = [head, "Reflect.apply(child['k", "ill'], child, [9]);", tail].join("");
  const bound = [head, "const k = Fun", "ction('return process.k", "ill')(); k(9, 'SIGKILL');", tail].join("");
  expect(fileMisses(concat, "ok.ts").join("\n")).not.toMatch(/miss:/);
  expect(fileMisses(glob, "ok.ts").join("\n")).not.toMatch(/miss:/);
  expect(fileMisses(commented, "ok.ts").join("\n")).not.toMatch(/miss:/);
  expect(fileMisses(reflect, "ok.ts").join("\n")).not.toMatch(/miss:/);
  expect(fileMisses(bound, "ok.ts").join("\n")).not.toMatch(/miss:/);
});

it("函式裡有 guard 的殘餘 Worker 寫法不算漏網", () => {
  const head = "function sample() {\n  spawn(process.execPath, guardedNodeArgs([\"-e\", \"0\"]));\n  ";
  const tail = "\n}";
  const alias = ["import { Work", "er as W } from 'node:worker_threads';\n", head, "new W('./w.js', { execArgv: ['--require', 'guard-real-kill.cjs'] });", tail].join("");
  const dyn = [head, "new (await import('node:worker_threa", "ds')).Work", "er('./w.js', { execArgv: ['guard-real-kill.cjs'] });", tail].join("");
  const pulled = [head, "const { Work", "er: W } = require('node:worker_threa", "ds'); new W('./w.js', { execArgv: ['guard-real-kill.cjs'] });", tail].join("");
  const guarded = ["const W = Work", "er;\nnew W('./w.js', { execArgv: ['--require', 'guard-real-kill.cjs'] });"].join("");
  expect(fileMisses(alias, "ok.ts").join("\n")).not.toMatch(/miss:/);
  expect(fileMisses(dyn, "ok.ts").join("\n")).not.toMatch(/miss:/);
  expect(fileMisses(pulled, "ok.ts").join("\n")).not.toMatch(/miss:/);
  expect(fileMisses(guarded, "ok.ts").join("\n")).not.toMatch(/miss:/);
});

// 實作後 it.fails 已改回 it()。execArgv 清空時仍把 guard 加進子執行緒。
it("清空 execArgv 的 Worker 仍預載 guard", () => {
  const dir = mkdtempSync(join(tmpdir(), "sd-worker-guard-"));
  const script = join(dir, "probe.cjs");
  const body = [
    'const { Worker } = require("node:worker_threads");',
    "const worker = new Work" + "er(",
    '  \'require("node:worker_threads").parentPort.postMessage(process.execArgv.join("|"));\',',
    "  { eval: true, execArgv: [] }",
    ");",
    'worker.on("message", (msg) => { process.stdout.write(String(msg)); });',
    'worker.on("error", (err) => { process.stderr.write(String(err && err.stack || err)); process.exit(2); });',
  ].join("\n");
  try {
    writeFileSync(script, body);
    const ran = spawnSync(process.execPath, guardedNodeArgs([script]), {
      encoding: "utf8", env: cleanEnv(), timeout: 3000,
    });
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toContain("guard-real-kill.cjs");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("自己派出的活子程序 child.kill 會成功", async () => {
  const child = spawn(process.execPath, guardedNodeArgs(["-e", "setTimeout(() => {}, 800)"]), { stdio: "ignore" });
  await once(child, "spawn");
  expect(child.kill("SIGKILL")).toBe(true);
  expect((await once(child, "exit"))[1]).toBe("SIGKILL");
});

it("子程序已結束後 child.kill 不會再送信號", async () => {
  const child = spawn(process.execPath, guardedNodeArgs(["-e", "process.exit(0)"]), { stdio: "ignore" });
  await once(child, "exit");
  const pid = child.pid ?? 0;
  expect(child.exitCode).toBe(0);
  expect(child.signalCode).toBeNull();
  // 結束後 _handle 已被清掉，直接 child.kill 即使漏叫底層也不會送信號。
  // 裝回會記錄的假 handle：有送到 kill(2) 這條斷言才會失敗。
  const sent: string[] = [];
  const recorded = child as unknown as { _handle: { kill: (signal: NodeJS.Signals | number) => number } | null };
  recorded._handle = {
    kill(signal) { sent.push(String(signal)); return 0; },
  };
  try {
    expect(child.kill("SIGKILL")).toBe(false);
    expect(sent).toEqual([]);
    expect(child.pid).toBe(pid);
    expect(child.exitCode).toBe(0);
    expect(child.signalCode).toBeNull();
    expect(child.killed).toBe(false);
  } finally {
    recorded._handle = null;
  }
});

it("偽造的物件或被改過的 pid 不能 child.kill", async () => {
  const { ChildProcess } = await import("node:child_process");
  const fake = Object.create(ChildProcess.prototype) as { pid: number; kill: (signal: string) => boolean };
  fake.pid = absentPid();
  expect(() => fake.kill("SIGKILL")).toThrow(/refusing SIGKILL/);
  const child = spawn(process.execPath, guardedNodeArgs(["-e", "setTimeout(() => {}, 800)"]), { stdio: "ignore" });
  await once(child, "spawn");
  const pid = child.pid ?? 0;
  child.pid = pid + 1;
  expect(() => child.kill("SIGKILL")).toThrow(/refusing SIGKILL/);
  expect(pidGone(pid)).toBe(false);
});

it("globalThis 沒有 realKill symbol", () => {
  expect(Reflect.get(globalThis, Symbol.for("semantic-defense.realKill"))).toBeUndefined();
  const descriptions = Object.getOwnPropertySymbols(globalThis).map((sym) => sym.description ?? "");
  expect(descriptions.some((name) => /real-?kill|rawKill/i.test(name))).toBe(false);
});

it("檔案別處的 guard 字樣不能讓 child.kill 整檔放行", () => {
  const src = [
    "import { guardedNodeArgs } from \"./guard-node.ts\";",
    "function sample(child) {",
    "  child.kill(\"SIGKILL\");",
    "}",
  ].join("\n");
  expect(childKillMiss(src, "x.ts").join("\n")).toContain("miss:child.kill");
});

it("呼叫點所在函式有 guard 就不算 child.kill 漏網", () => {
  const src = [
    "function sample(child) {",
    "  spawn(process.execPath, guardedNodeArgs([\"-e\", \"0\"]));",
    "  child.kill(\"SIGKILL\");",
    "}",
  ].join("\n");
  expect(childKillMiss(src, "ok.ts")).toEqual([]);
});

it("exec 的 guard 寫在參數 120 字之後仍算有掛", () => {
  const pad = "y".repeat(140);
  expect(commandMiss(`exec("node ${pad} guard-real-kill.cjs")`, "long.ts")).toEqual([]);
});

it("exec 參數結束後的 guard 字樣不算這次呼叫", () => {
  const src = "exec(\"node -e 1\"); const mark = \"guard-real-kill.cjs\";";
  expect(commandMiss(src, "after.ts").join("\n")).toContain("miss:bare-exec");
});

it("變數 spawn 的 guard 寫在參數 160 字之後仍算有掛", () => {
  const pad = "y".repeat(180);
  expect(variableSpawnMiss(`spawn(cmd, ["node", "${pad}", "guard-real-kill.cjs"])`, "long.ts")).toEqual([]);
});

it("變數 spawn 參數結束後的 guard 字樣不算這次呼叫", () => {
  const src = "spawn(cmd, [\"node\"]); const mark = \"guard-real-kill.cjs\";";
  expect(variableSpawnMiss(src, "after.ts").join("\n")).toContain("miss:spawn-var");
});

it("guardedNodeArgs 與 guardEnv 一定預載 guard-real-kill", async () => {
  const mod = await import("./guard-node.ts");
  expect(mod.guardedNodeArgs(["-e", "0"]).slice(0, 2)).toEqual(["--require", GUARD]);
  const env = mod.guardEnv({ PATH: "/bin", NODE_OPTIONS: "--trace-exit" });
  expect(env.NODE_OPTIONS).toContain(`--require ${GUARD}`);
  expect(env.NODE_OPTIONS).toContain("--trace-exit");
  expect(mod.guardEnv({ NODE_OPTIONS: `--require ${GUARD}` }).NODE_OPTIONS).toBe(`--require ${GUARD}`);
});

const DEAD_CHILD = join(__dirname, "fixtures/dead-child-kill.cjs");

type DeadHit = { ok: true; value: boolean } | { ok: false; message: string };

type DeadBody = {
  ended: DeadHit; endedOmit: DeadHit; endedProbe: DeadHit; signaled: DeadHit; missing: DeadHit;
  endedExit: number | null; endedSignal: string | null;
  signaledExit: number | null; signaledSignal: string | null;
  missingPid: number | null; missingExit: number | null; log: string;
};

function deadChildKill(): DeadBody {
  const script = readFileSync(DEAD_CHILD, "utf8");
  let body: DeadBody | undefined;
  withKillStub((dir) => {
    const got = spawnGuarded(dir, "", script, "0");
    expect(got.status, got.stderr + got.stdout).toBe(0);
    body = JSON.parse(got.stdout) as DeadBody;
  });
  if (!body) throw new Error("dead child probe missing");
  return body;
}

const NOT_SENT: DeadHit = { ok: true, value: false };

// 實作後 it.fails 已改回 it()。已結束回 false，不丟錯、不呼叫底層。
it("已結束的 child.kill 回 false，不丟錯也不呼叫底層", () => {
  const body = deadChildKill();
  expect(body.endedExit).toBe(0);
  expect(body.endedSignal).toBeNull();
  expect(body.signaledExit).toBeNull();
  expect(body.signaledSignal).toBe("SIGKILL");
  expect(body.ended).toEqual(NOT_SENT);
  expect(body.endedOmit).toEqual(NOT_SENT);
  expect(body.endedProbe).toEqual(NOT_SENT);
  expect(body.signaled).toEqual(NOT_SENT);
  expect(body.log).toBe("");
});

// 實作後 it.fails 已改回 it()。沒 spawn 成功（沒有 pid）回 false，不送信號。
it("沒 spawn 成功的 child.kill 回 false，不丟錯也不呼叫底層", () => {
  const body = deadChildKill();
  expect(body.missingPid).toBeNull();
  expect(body.missingExit).not.toBeNull();
  expect(body.missing).toEqual(NOT_SENT);
  expect(body.log).toBe("");
});

// 實作後 it.fails 已改回 it()。欄位非 null 就回 false，不對活著的 pid 送信號。
it("exitCode 或 signalCode 非 null 時 child.kill 回 false 且不殺活程序", async () => {
  const child = spawn(process.execPath, guardedNodeArgs(["-e", "setTimeout(() => {}, 800)"]), { stdio: "ignore" });
  await once(child, "spawn");
  const pid = child.pid ?? 0;
  try {
    child.exitCode = 0;
    let value: boolean | "thrown" = "thrown";
    try { value = child.kill("SIGKILL"); } catch { value = "thrown"; }
    expect(value).toBe(false);
    expect(pidGone(pid)).toBe(false);
    child.exitCode = null;
    child.signalCode = "SIGTERM";
    value = "thrown";
    try { value = child.kill("SIGTERM"); } catch { value = "thrown"; }
    expect(value).toBe(false);
    expect(pidGone(pid)).toBe(false);
  } finally {
    child.exitCode = null;
    child.signalCode = null;
    if (child.pid === pid) child.kill("SIGKILL");
  }
});

it("已結束旗標不能讓偽造物件或改過的 pid 避開拒絕", async () => {
  const { ChildProcess } = await import("node:child_process");
  const victim = absentPid();
  const forged = Object.create(ChildProcess.prototype) as {
    pid?: number; exitCode: number | null; signalCode: string | null;
    kill: (signal?: string | number) => boolean;
  };
  forged.pid = victim;
  forged.exitCode = 0;
  forged.signalCode = "SIGTERM";
  expect(() => forged.kill("SIGKILL")).toThrow(/refusing SIGKILL/);
  forged.pid = undefined;
  forged.exitCode = null;
  forged.signalCode = null;
  expect(() => forged.kill("SIGKILL")).toThrow(/refusing SIGKILL/);
  const child = spawn(process.execPath, guardedNodeArgs(["-e", "setTimeout(() => {}, 800)"]), { stdio: "ignore" });
  await once(child, "spawn");
  const pid = child.pid ?? 0;
  child.pid = pid + 1;
  child.exitCode = 0;
  child.signalCode = "SIGTERM";
  expect(() => child.kill("SIGKILL")).toThrow(/refusing SIGKILL/);
  expect(pidGone(pid)).toBe(false);
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  expect(child.kill("SIGKILL")).toBe(true);
  expect((await once(child, "exit"))[1]).toBe("SIGKILL");
});

it("沒 spawn 成功後 pid 被改成 0 或字串，child.kill 仍拒絕", async () => {
  expect(guardedNodeArgs(["-e", "0"])[0]).toBe("--require");
  const broken = spawn("/no/such/sd-kill-guard-bin", { stdio: "ignore" });
  await once(broken, "error");
  const child = broken as { pid: unknown; kill: (signal?: string) => boolean };
  for (const pid of [0, "1"]) {
    child.pid = pid;
    expect(() => child.kill("SIGKILL")).toThrow(/refusing SIGKILL/);
  }
});

it("沒 spawn 成功後被寫上別人的 pid，child.kill 仍拒絕", async () => {
  const victim = spawn(process.execPath, guardedNodeArgs(["-e", "setTimeout(() => {}, 800)"]), { stdio: "ignore" });
  await once(victim, "spawn");
  const pid = victim.pid ?? 0;
  try {
    const broken = spawn("/no/such/sd-kill-guard-bin", { stdio: "ignore" });
    await once(broken, "error");
    expect(broken.pid).toBeUndefined();
    broken.pid = pid;
    expect(() => broken.kill("SIGKILL")).toThrow(/refusing SIGKILL/);
    expect(pidGone(pid)).toBe(false);
  } finally {
    if (victim.pid === pid && victim.exitCode === null && victim.signalCode === null) victim.kill("SIGKILL");
  }
});
