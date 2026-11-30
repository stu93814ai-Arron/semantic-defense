import { expect, it } from "vitest";

// ESRCH（行程已不在）視為正常，不寫 stderr。其他錯誤要留下 pid 與錯誤碼。

type KillMod = { killProcessGroup: (pid: number, signal: NodeJS.Signals | number) => void };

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

const BOTH_EPERM = [
  "清理行程失敗：pid -4321，錯誤碼 EPERM\n",
  "清理行程失敗：pid 4321，錯誤碼 EPERM\n",
].join("");

// 實作後 it.fails 改回 it()。兩層 catch 吃掉的非 ESRCH 都要記，含 pid 與錯誤碼。
it.fails("群組殺與單一 pid 的 EPERM 都寫到 stderr", async () => {
  const text = await killText(() => errno("EPERM"), (calls) => {
    expect(calls).toEqual(["-4321:SIGTERM", "4321:SIGTERM"]);
  });
  expect(text).toBe(BOTH_EPERM);
});

const ONLY_ONE = "清理行程失敗：pid 4321，錯誤碼 EPERM\n";

// 實作後 it.fails 改回 it()。群組已不在不記；單一 pid 的其他錯誤仍要記。
it.fails("群組殺 ESRCH、單一 pid EPERM 時只記後者", async () => {
  const text = await killText((pid) => errno(pid < 0 ? "ESRCH" : "EPERM"), (calls) => {
    expect(calls).toEqual(["-4321:SIGTERM", "4321:SIGTERM"]);
  });
  expect(text).toBe(ONLY_ONE);
});

const BOTH_NONE = [
  "清理行程失敗：pid -4321，錯誤碼 無\n",
  "清理行程失敗：pid 4321，錯誤碼 無\n",
].join("");

// 實作後 it.fails 改回 it()。沒有 code 的錯誤也要記，錯誤碼標成無。
it.fails("kill 錯誤沒有錯誤碼時仍寫 stderr", async () => {
  const text = await killText(() => new Error("refusing SIGTERM to 4321"), (calls) => {
    expect(calls).toEqual(["-4321:SIGTERM", "4321:SIGTERM"]);
  });
  expect(text).toBe(BOTH_NONE);
});
