/* eslint-disable security/detect-non-literal-fs-filename -- 測試夾具：路徑來自 mkdtemp 暫存目錄 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { guardedNodeArgs } from "./guard-node.ts";

// ESRCH（行程已不在）視為正常，不寫 stderr。其他錯誤要留下 pid 與錯誤碼。

type KillMod = { killProcessGroup: (pid: number, signal: NodeJS.Signals | number) => boolean | void };

type KillCall = { text: string; calls: string[]; value: boolean | void };

function errno(code: string): NodeJS.ErrnoException {
  const err = new Error(code) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function withKill(fail: (pid: number) => Error | null, run: (calls: string[]) => void): string {
  const origKill = process.kill;
  const origWrite = process.stderr.write;
  const calls: string[] = [];
  const chunks: string[] = [];
  process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
    calls.push(`${pid}:${String(signal)}`);
    const err = fail(pid);
    if (err) throw err;
    return true;
  }) as typeof process.kill;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  try {
    run(calls);
    return chunks.join("");
  } finally {
    process.kill = origKill;
    process.stderr.write = origWrite;
  }
}

async function killText(fail: (pid: number) => Error | null, run: (calls: string[]) => void): Promise<string> {
  const mod = await import("../pg-lifecycle.mjs") as KillMod;
  return withKill(fail, (calls) => {
    mod.killProcessGroup(4321, "SIGTERM");
    run(calls);
  });
}

async function killCall(fail: (pid: number) => Error | null): Promise<KillCall> {
  const mod = await import("../pg-lifecycle.mjs") as KillMod;
  let value: boolean | void;
  let calls: string[] = [];
  const text = withKill(fail, (seen) => {
    value = mod.killProcessGroup(4321, "SIGTERM");
    calls = seen.slice();
  });
  return { text, calls, value };
}

it("群組殺成功時不寫 stderr，也不改試單一 pid", async () => {
  const text = await killText(() => null, (calls) => {
    expect(calls).toEqual(["-4321:SIGTERM"]);
  });
  expect(text).toBe("");
});

it("沒有 pid 時不殺也不寫 stderr", async () => {
  const mod = await import("../pg-lifecycle.mjs") as KillMod;
  const text = withKill(() => errno("EPERM"), (calls) => {
    mod.killProcessGroup(0, "SIGKILL");
    expect(calls).toEqual([]);
  });
  expect(text).toBe("");
});

// ESRCH 不記。取捨見 PR：這是「行程已結束」的正常結果，不是清理失敗。
it("ESRCH 不寫 stderr，仍會改試單一 pid", async () => {
  const text = await killText(() => errno("ESRCH"), (calls) => {
    expect(calls).toEqual(["-4321:SIGTERM", "4321:SIGTERM"]);
  });
  expect(text).toBe("");
});

const GROUP_EPERM = "清理行程失敗：pid -4321，錯誤碼 EPERM\n";

const ONLY_ONE = "清理行程失敗：pid 4321，錯誤碼 EPERM\n";

// 實作後 it.fails 已改回 it()。群組已不在不記；單一 pid 的其他錯誤仍要記。
it("群組殺 ESRCH、單一 pid EPERM 時只記後者", async () => {
  const text = await killText((pid) => errno(pid < 0 ? "ESRCH" : "EPERM"), (calls) => {
    expect(calls).toEqual(["-4321:SIGTERM", "4321:SIGTERM"]);
  });
  expect(text).toBe(ONLY_ONE);
});

const GROUP_NONE = "清理行程失敗：pid -4321，錯誤碼 無\n";

// 實作後 it.fails 已改回 it()。非 ESRCH 不退回單一 pid，群組錯誤仍記，並回報失敗。
it("群組殺 EPERM 不退回單一 pid，寫 stderr 並回 false", async () => {
  const got = await killCall(() => errno("EPERM"));
  expect(got.calls).toEqual(["-4321:SIGTERM"]);
  expect(got.text).toBe(GROUP_EPERM);
  expect(got.value).toBe(false);
});

// 實作後 it.fails 已改回 it()。沒有錯誤碼也不是 ESRCH，同樣不退回、記成無、回報失敗。
it("群組殺沒有錯誤碼時不退回單一 pid，寫 stderr 並回 false", async () => {
  const got = await killCall(() => new Error("refusing SIGTERM to 4321"));
  expect(got.calls).toEqual(["-4321:SIGTERM"]);
  expect(got.text).toBe(GROUP_NONE);
  expect(got.value).toBe(false);
});

it("ESRCH 視為已結束，不回報失敗", async () => {
  const got = await killCall(() => errno("ESRCH"));
  expect(got.calls).toEqual(["-4321:SIGTERM", "4321:SIGTERM"]);
  expect(got.text).toBe("");
  expect(got.value).not.toBe(false);
});

// 沒有 pid 不是群組殺失敗：沒有行程要確認，stopAndRemove 仍可刪資料夾。
// 成功與 ESRCH 路徑回 true；非 ESRCH 的群組失敗回 false。
// stopWithin 把這個回傳交給呼叫端。stopAndRemove 在失敗時不 rmSync。
// 實作後 it.fails 已改回 it()。

type LifeMod = {
  stopWithin: (
    stop: () => Promise<unknown> | unknown,
    pid: number,
    ms?: number,
    kill?: (pid: number, signal: string) => boolean | void,
  ) => Promise<boolean | void>;
  stopAndRemove: (stop: () => Promise<unknown> | unknown, dir: string, pid: number) => Promise<boolean | void>;
  codeAfterCleanup: (runCode: number, stopped: boolean | void) => number;
};

const SKIP_4321 = "清理資料夾略過：行程 pid 4321 未確認結束\n";

function tempLifeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sd-life-"));
  writeFileSync(join(dir, "keep"), "1");
  return dir;
}

function captureIo(fail: (pid: number) => Error | null): { calls: string[]; chunks: string[]; restore: () => void } {
  const origKill = process.kill;
  const origWrite = process.stderr.write;
  const calls: string[] = [];
  const chunks: string[] = [];
  process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
    calls.push(`${pid}:${String(signal)}`);
    const err = fail(pid);
    if (err) throw err;
    return true;
  }) as typeof process.kill;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  return { calls, chunks, restore: () => { process.kill = origKill; process.stderr.write = origWrite; } };
}

async function life(): Promise<LifeMod> {
  return import("../pg-lifecycle.mjs") as Promise<LifeMod>;
}

it("群組殺成功時回 true", async () => {
  expect((await killCall(() => null)).value).toBe(true);
});

it("沒有 pid 時回 true，不算清理失敗", async () => {
  const mod = await import("../pg-lifecycle.mjs") as KillMod;
  let value: boolean | void;
  withKill(() => errno("EPERM"), () => { value = mod.killProcessGroup(0, "SIGKILL"); });
  expect(value).toBe(true);
});

it("ESRCH 路徑回 true", async () => {
  expect((await killCall(() => errno("ESRCH"))).value).toBe(true);
});

it("群組 ESRCH 後單一 pid 失敗仍回 true", async () => {
  expect((await killCall((pid) => errno(pid < 0 ? "ESRCH" : "EPERM"))).value).toBe(true);
});

it("停得下來時 stopWithin 回 true", async () => {
  const mod = await life();
  let called = false;
  const value = await mod.stopWithin(async () => {}, 4321, 200, () => { called = true; return false; });
  expect(called).toBe(false);
  expect(value).toBe(true);
});

it("逾時且群組殺失敗時 stopWithin 回 false", async () => {
  const mod = await life();
  const calls: string[] = [];
  const value = await mod.stopWithin(() => new Promise(() => {}), 4321, 200, (pid, sig) => {
    calls.push(`${pid}:${sig}`);
    return false;
  });
  expect(calls).toEqual(["4321:SIGKILL"]);
  expect(value).toBe(false);
});

it("逾時且群組殺成功時 stopWithin 回 true", async () => {
  const mod = await life();
  expect(await mod.stopWithin(() => new Promise(() => {}), 4321, 200, () => true)).toBe(true);
});

it("沒有 pid 的逾時仍回 true", async () => {
  const mod = await life();
  expect(await mod.stopWithin(() => new Promise(() => {}), 0, 200)).toBe(true);
});

it("群組殺失敗時不刪資料夾，寫 stderr 並回 false", async () => {
  const dir = tempLifeDir();
  const mod = await life();
  const io = captureIo(() => errno("EPERM"));
  try {
    const value = await mod.stopAndRemove(() => new Promise(() => {}), dir, 4321);
    expect(existsSync(join(dir, "keep"))).toBe(true);
    expect(value).toBe(false);
    expect(io.chunks.join("")).toContain("清理行程失敗：pid -4321，錯誤碼 EPERM\n");
    expect(io.chunks.join("")).toContain(SKIP_4321);
    expect(io.calls).toEqual(["-4321:SIGKILL"]);
  } finally {
    io.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("逾時但群組殺成功時仍刪資料夾並回 true", async () => {
  const dir = tempLifeDir();
  const mod = await life();
  const io = captureIo(() => null);
  try {
    const value = await mod.stopAndRemove(() => new Promise(() => {}), dir, 4321);
    expect(existsSync(dir)).toBe(false);
    expect(value).toBe(true);
    expect(io.chunks.join("")).not.toContain("清理資料夾略過");
    expect(io.calls).toEqual(["-4321:SIGKILL"]);
  } finally {
    io.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("停得下來時仍刪資料夾並回 true", async () => {
  const dir = tempLifeDir();
  const mod = await life();
  try {
    const value = await mod.stopAndRemove(async () => {}, dir, 4321);
    expect(existsSync(dir)).toBe(false);
    expect(value).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 實作後 it.fails 已改回 it()。stop() 拒絕後仍送程序群組 SIGKILL。
// 裁示：群組殺回傳不是 false 算已停止（與逾時相同）；回 false 才是未確認結束。
// 未確認結束時不 rmSync，stderr 附上 stop 錯誤。
// with-pg：清理失敗且子行程結束碼為 0 時改以 1 結束，非 0 保留原碼。

const STOP_BOOM = "清理資料夾略過：行程 pid 4321 未確認結束，錯誤 stop-boom\n";

it("stop() 拒絕且群組殺失敗時 stopWithin 回 false", async () => {
  const mod = await life();
  const calls: string[] = [];
  const value = await mod.stopWithin(() => Promise.reject(new Error("stop-boom")), 4321, 5000, (pid, sig) => {
    calls.push(`${pid}:${sig}`);
    return false;
  });
  expect(calls).toEqual(["4321:SIGKILL"]);
  expect(value).toBe(false);
});

it("stop() 拒絕但群組殺成功時 stopWithin 回 true", async () => {
  const mod = await life();
  let called = false;
  const value = await mod.stopWithin(() => Promise.reject(new Error("stop-boom")), 4321, 5000, () => {
    called = true;
    return true;
  });
  expect(called).toBe(true);
  expect(value).toBe(true);
});

it("stop() 拒絕且群組殺失敗時不刪資料夾，stderr 帶錯誤並回 false", async () => {
  const dir = tempLifeDir();
  const mod = await life();
  const io = captureIo(() => errno("EPERM"));
  try {
    const value = await mod.stopAndRemove(() => Promise.reject(new Error("stop-boom")), dir, 4321);
    expect(existsSync(join(dir, "keep"))).toBe(true);
    expect(value).toBe(false);
    const text = io.chunks.join("");
    expect(text).toContain("清理行程失敗：pid -4321，錯誤碼 EPERM\n");
    expect(text).toContain(STOP_BOOM);
    expect(io.calls).toEqual(["-4321:SIGKILL"]);
  } finally {
    io.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("stop() 拒絕但群組殺成功時仍刪資料夾並回 true", async () => {
  const dir = tempLifeDir();
  const mod = await life();
  const io = captureIo(() => null);
  try {
    const value = await mod.stopAndRemove(() => Promise.reject(new Error("stop-boom")), dir, 4321);
    expect(existsSync(dir)).toBe(false);
    expect(value).toBe(true);
    expect(io.chunks.join("")).not.toContain("清理資料夾略過");
    expect(io.calls).toEqual(["-4321:SIGKILL"]);
  } finally {
    io.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("清理失敗且子行程成功時結束碼為 1，失敗的子行程保留原碼", async () => {
  const mod = await life();
  expect(typeof mod.codeAfterCleanup).toBe("function");
  expect(mod.codeAfterCleanup(0, false)).toBe(1);
  expect(mod.codeAfterCleanup(0, true)).toBe(0);
  expect(mod.codeAfterCleanup(2, false)).toBe(2);
  expect(mod.codeAfterCleanup(7, true)).toBe(7);
});

it("with-pg 用 codeAfterCleanup 決定結束碼", () => {
  const src = readFileSync(new URL("../with-pg.mjs", import.meta.url), "utf8");
  expect(src).toContain("codeAfterCleanup(code, await shutdown())");
});

// 實作後 it.fails 已改回 it()。折空白後超過 200 字截到 200，與查詢／客戶端錯誤上限相同。
it("stop 錯誤超過 200 字會截斷", async () => {
  const dir = tempLifeDir();
  const mod = await life();
  const io = captureIo(() => errno("EPERM"));
  try {
    await mod.stopAndRemove(() => Promise.reject(new Error("E".repeat(360))), dir, 4321);
    const text = io.chunks.join("");
    const marker = "未確認結束，錯誤 ";
    const at = text.lastIndexOf(marker);
    expect(at).toBeGreaterThan(-1);
    expect(text.slice(at + marker.length).replace(/\n$/, "")).toBe("E".repeat(200));
  } finally {
    io.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function stopNote(message: string): Promise<string> {
  const dir = tempLifeDir();
  const mod = await life();
  const io = captureIo(() => errno("EPERM"));
  try {
    await mod.stopAndRemove(() => Promise.reject(new Error(message)), dir, 4321);
    const text = io.chunks.join("");
    const marker = "未確認結束，錯誤 ";
    const at = text.lastIndexOf(marker);
    return text.slice(at + marker.length).replace(/\n$/, "");
  } finally {
    io.restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

// 實作後 it.fails 已改回 it()。截到 200 時不留下半個高位代理。
it("stop 錯誤截到 200 時不切開代理對", async () => {
  const pair = "\uD83D\uDE00";
  expect(await stopNote(`${"a".repeat(199)}${pair}`)).toBe("a".repeat(199));
});

it("放得進 200 的代理對整對留下", async () => {
  const pair = "\uD83D\uDE00";
  expect(await stopNote(`x${pair}`)).toBe(`x${pair}`);
  expect(await stopNote(`${"a".repeat(198)}${pair}Z`)).toBe(`${"a".repeat(198)}${pair}`);
});

it.fails("stop 錯誤截到 200 時不切開組合字", async () => {
  expect(await stopNote(`${"a".repeat(199)}e\u0301${"b".repeat(10)}`)).toBe("a".repeat(199));
});

it.fails("stop 錯誤截到 200 時不切開 ZWJ 家庭字素", async () => {
  const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
  expect(await stopNote(`${"a".repeat(194)}${family}${"b".repeat(10)}`)).toBe("a".repeat(194));
});

function withPgExit(args: string[]): number | null {
  const script = fileURLToPath(new URL("../with-pg.mjs", import.meta.url));
  const env = { ...process.env, DATABASE_URL: "postgres://ci:pw@127.0.0.1:1/sd_ci" };
  const ran = spawnSync(process.execPath, guardedNodeArgs([script, ...args]), { encoding: "utf8", env });
  return ran.status;
}

// 實作後 it.fails 已改回 it()。undefined／null 收成 1；0 與其他非 0 保留。
// codeAfterCleanup 語意不動：清理失敗仍只把 0 轉成 1。
it("run 之前沒有結束碼時以 1 結束，0 與非 0 仍保留", async () => {
  const mod = await life() as LifeMod & { explicitRunCode?: (code: number | null | undefined) => number };
  expect(mod.explicitRunCode?.(undefined)).toBe(1);
  expect(mod.explicitRunCode?.(null)).toBe(1);
  expect(mod.explicitRunCode?.(0)).toBe(0);
  expect(mod.explicitRunCode?.(4)).toBe(4);
  expect(mod.codeAfterCleanup(0, false)).toBe(1);
  expect(mod.codeAfterCleanup(4, false)).toBe(4);
  expect(mod.codeAfterCleanup(mod.explicitRunCode?.(0) ?? -1, false)).toBe(1);
  expect(mod.codeAfterCleanup(mod.explicitRunCode?.(4) ?? -1, true)).toBe(4);
  const src = readFileSync(new URL("../with-pg.mjs", import.meta.url), "utf8");
  expect(src).toContain("explicitRunCode(code)");
  expect(src).toContain("codeAfterCleanup(code, await shutdown())");
  expect(withPgExit([])).toBe(1);
  expect(withPgExit([process.execPath, "-e", "process.exit(5)"])).toBe(5);
  expect(withPgExit([process.execPath, "-e", "process.exit(0)"])).toBe(0);
});

const WITH_PG = fileURLToPath(new URL("../with-pg.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

function writeStubFile(dir: string, name: string, lines: string[]): string {
  const path = join(dir, name);
  writeFileSync(path, lines.join("\n"));
  return path;
}

function explicitHook(dir: string): { hook: string; env: NodeJS.ProcessEnv } {
  const runStub = writeStubFile(dir, "run-child.mjs", [
    "export function currentChild() { return null; }",
    "export function runChild() { return Promise.resolve(undefined); }",
  ]);
  const pgStub = writeStubFile(dir, "embedded.mjs", [
    "export default class EmbeddedPostgres {",
    "  constructor() { this.process = {}; }",
    "  initialise() { return Promise.resolve(); }",
    "  start() { return Promise.resolve(); }",
    "  createDatabase() { return Promise.resolve(); }",
    "  stop() { return Promise.resolve(); }",
    "}",
  ]);
  const hook = writeStubFile(dir, "hook.mjs", [
    "import { registerHooks } from \"node:module\";",
    "import { pathToFileURL } from \"node:url\";",
    "const runUrl = pathToFileURL(process.env.SD_STUB_RUN).href;",
    "const pgUrl = pathToFileURL(process.env.SD_STUB_PG).href;",
    "registerHooks({ resolve(specifier, context, next) {",
    "  if (specifier === \"./run-child.mjs\") return { url: runUrl, shortCircuit: true };",
    "  if (specifier === \"embedded-postgres\") return { url: pgUrl, shortCircuit: true };",
    "  return next(specifier, context);",
    "}});",
  ]);
  return { hook, env: { SD_STUB_RUN: runStub, SD_STUB_PG: pgStub } };
}

// run 固定回 undefined。兩處 explicitRunCode 各收一條路徑：拿掉提早結束那一處，第一筆變 0；拿掉內嵌那一處，第二筆變 0。
function explicitExit(early: boolean): number | null {
  const dir = mkdtempSync(join(tmpdir(), "sd-explicit-"));
  try {
    const stub = explicitHook(dir);
    const env: NodeJS.ProcessEnv = { ...process.env, ...stub.env };
    if (early) env.DATABASE_URL = "postgres://ci:pw@127.0.0.1:1/sd_ci";
    else delete env.DATABASE_URL;
    delete env.CI_FORCE_PG;
    const ran = spawnSync(process.execPath, guardedNodeArgs(["--import", stub.hook, WITH_PG, "ignored"]), {
      encoding: "utf8", cwd: REPO_ROOT, env, timeout: 8000,
    });
    return ran.status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("提早結束的路徑把未定義結束碼收成 1", () => {
  expect(explicitExit(true)).toBe(1);
});

it("內嵌的路徑把未定義結束碼收成 1", () => {
  expect(explicitExit(false)).toBe(1);
});
