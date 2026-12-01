/* eslint-disable security/detect-non-literal-fs-filename -- 測試夾具：路徑來自 mkdtemp 暫存目錄 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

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

// stop() 拒絕會被 .catch 吞掉，stopWithin 仍回成功，stopAndRemove 接著 rmSync。
// 訂成：拒絕後仍送程序群組 SIGKILL。群組殺回傳不是 false 算已停止（與逾時相同）；
// 回 false 才是未確認結束，stopWithin 回 false。
// 未確認結束時不 rmSync，stderr 為「清理資料夾略過：行程 pid X 未確認結束，錯誤 <message>」。
// with-pg 用 codeAfterCleanup：清理失敗且子行程結束碼為 0 時改以 1 結束，非 0 保留原碼。
// 這些斷言用 it.fails，所以這個 commit 本身是綠的。實作後改回 it()。

const STOP_BOOM = "清理資料夾略過：行程 pid 4321 未確認結束，錯誤 stop-boom\n";

it.fails("stop() 拒絕且群組殺失敗時 stopWithin 回 false", async () => {
  const mod = await life();
  const calls: string[] = [];
  const value = await mod.stopWithin(() => Promise.reject(new Error("stop-boom")), 4321, 5000, (pid, sig) => {
    calls.push(`${pid}:${sig}`);
    return false;
  });
  expect(calls).toEqual(["4321:SIGKILL"]);
  expect(value).toBe(false);
});

it.fails("stop() 拒絕但群組殺成功時 stopWithin 回 true", async () => {
  const mod = await life();
  let called = false;
  const value = await mod.stopWithin(() => Promise.reject(new Error("stop-boom")), 4321, 5000, () => {
    called = true;
    return true;
  });
  expect(called).toBe(true);
  expect(value).toBe(true);
});

it.fails("stop() 拒絕且群組殺失敗時不刪資料夾，stderr 帶錯誤並回 false", async () => {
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

it.fails("stop() 拒絕但群組殺成功時仍刪資料夾並回 true", async () => {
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

it.fails("清理失敗且子行程成功時結束碼為 1，失敗的子行程保留原碼", async () => {
  const mod = await life();
  expect(typeof mod.codeAfterCleanup).toBe("function");
  expect(mod.codeAfterCleanup(0, false)).toBe(1);
  expect(mod.codeAfterCleanup(0, true)).toBe(0);
  expect(mod.codeAfterCleanup(2, false)).toBe(2);
  expect(mod.codeAfterCleanup(7, true)).toBe(7);
});

it.fails("with-pg 用 codeAfterCleanup 決定結束碼", () => {
  const src = readFileSync(new URL("../with-pg.mjs", import.meta.url), "utf8");
  expect(src).toContain("codeAfterCleanup(code, await shutdown())");
});
