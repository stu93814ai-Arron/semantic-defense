/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀 src/intent 原始碼 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CASE_ADVICE_ERROR_CODES } from "@semantic-defense/contracts";
import { buildApp } from "./helpers/app.js";

/**
 * S2b。用 it.fails 釘住意圖通道池。不使用 TEST_ONLY_RED_OK。
 * 契約裡沒有 channel_busy 的那一筆用一般 it()，因為它不依賴尚未存在的模組。
 *
 * 部分設定的規則（有設定＝環境變數存在且 trim 後不是空字串）：
 * - 三個都沒設定：聊天 2、分析 6、總數 8。
 * - 只設定一個或兩個：拒絕啟動，不以預設補齊。
 * - 三個都設定：trim 後必須是不含正負號、小數、科學記號、十六進位與前導零的十進位正整數，
 *   且聊天加分析等於總數；否則拒絕。錯誤訊息固定，不含輸入原值。
 */

const REFUSE = "意圖通道設定不合法，拒絕啟動";
const TIMEOUT_MESSAGE = "意圖通道等候逾時";
const DEFAULTS = { total: 8, chat: 2, analysis: 6 };
type Counts = { total: number; chat: number; analysis: number };
type Env = Record<string, string | undefined>;
type Parse = (env?: Env) => Counts;
type Kind = "analysis" | "chat";
type Busy = { ok: false; reason: "channel_busy" };
type Lease = { readonly kind: string; release(): void };
type Acquired = { ok: true; lease: Lease } | Busy;
type Pool = {
  acquire(kind: Kind): Acquired;
  withChannel<T>(
    kind: Kind,
    fn: (signal: AbortSignal) => T | Promise<T>,
    opts?: { timeoutMs?: number },
  ): Promise<T | Busy>;
};
type PoolCtor = new (counts?: Counts) => Pool;
type Mod = { parseIntentChannels: Parse; IntentChannelPool: PoolCtor };
type BadRow = { env: Env; leaked: string };

function envOf(total?: string, chat?: string, analysis?: string): Env {
  return {
    INTENT_CHANNELS_TOTAL: total,
    INTENT_CHANNELS_CHAT: chat,
    INTENT_CHANNELS_ANALYSIS: analysis,
  };
}

const UNSET: { env: Env; want: Counts }[] = [
  { env: {}, want: DEFAULTS },
  { env: envOf(undefined, undefined, undefined), want: DEFAULTS },
  { env: envOf("", "", ""), want: DEFAULTS },
  { env: envOf(" ", "\t", "\n"), want: DEFAULTS },
];
const ADOPT: { env: Env; want: Counts }[] = [
  { env: envOf("8", "2", "6"), want: DEFAULTS },
  { env: envOf(" 8 ", " 2 ", " 6 "), want: DEFAULTS },
  { env: envOf("2", "1", "1"), want: { total: 2, chat: 1, analysis: 1 } },
  { env: envOf("8", "4", "4"), want: { total: 8, chat: 4, analysis: 4 } },
  { env: envOf("300", "100", "200"), want: { total: 300, chat: 100, analysis: 200 } },
];
const ONE: BadRow[] = [
  { env: envOf("8"), leaked: "8" },
  { env: envOf(undefined, "2"), leaked: "2" },
  { env: envOf(undefined, undefined, "6"), leaked: "6" },
];
const TWO: BadRow[] = [
  { env: envOf(undefined, "2", "6"), leaked: "2" },
  { env: envOf("8", "2"), leaked: "8" },
  { env: envOf("8", undefined, "6"), leaked: "6" },
  { env: envOf("8", "", "6"), leaked: "8" },
  { env: envOf("8", "  ", "6"), leaked: "6" },
];
const BAD: BadRow[] = [
  { env: envOf("0", "0", "0"), leaked: "0" },
  { env: envOf("5", "-1", "6"), leaked: "-1" },
  { env: envOf("3", "1.5", "1.5"), leaked: "1.5" },
  { env: envOf("8.0", "2.0", "6.0"), leaked: "8.0" },
  { env: envOf("8", "abc", "6"), leaked: "abc" },
  { env: envOf("9", "2", "6"), leaked: "9" },
  { env: envOf("08", "02", "06"), leaked: "08" },
  { env: envOf("+8", "+2", "+6"), leaked: "+8" },
  { env: envOf("8e0", "2e0", "6e0"), leaked: "8e0" },
  { env: envOf("0x8", "0x2", "0x6"), leaked: "0x8" },
  { env: envOf("8", "Infinity", "6"), leaked: "Infinity" },
  { env: envOf("9007199254740993", "1", "1"), leaked: "9007199254740993" },
  { env: envOf("8", "CANARY-原始值", "6"), leaked: "CANARY-原始值" },
];
const BAD_COUNTS: Counts[] = [
  { total: 8, chat: 2, analysis: 7 },
  { total: 0, chat: 0, analysis: 0 },
  { total: 3, chat: 1.5, analysis: 1.5 },
  { total: Number.MAX_SAFE_INTEGER, chat: Number.MAX_SAFE_INTEGER, analysis: Number.MAX_SAFE_INTEGER },
];

async function loadMod(): Promise<Mod> {
  const href = new URL("../src/intent/channels.js", import.meta.url).href;
  return await import(href) as Mod;
}

function refused(parse: Parse, env: Env, leaked: string): void {
  let caught: unknown;
  try {
    parse(env);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  if (!(caught instanceof Error)) return;
  expect(caught.message).toBe(REFUSE);
  expect(caught.cause).toBeUndefined();
  expect(caught.message.includes(leaked)).toBe(false);
  expect(String(caught)).toBe(`Error: ${REFUSE}`);
}

function refuseAll(parse: Parse, rows: BadRow[]): void {
  for (const row of rows) refused(parse, row.env, row.leaked);
}

function take(pool: Pool, kind: Kind, n: number): Lease[] {
  const held: Lease[] = [];
  for (let i = 0; i < n; i += 1) {
    const got = pool.acquire(kind);
    if (!got.ok) throw new Error(`第 ${i + 1} 個 ${kind} 不該忙碌`);
    held.push(got.lease);
  }
  return held;
}

function freeCount(pool: Pool, kind: Kind, limit: number): number {
  const held: Lease[] = [];
  for (let i = 0; i < limit; i += 1) {
    const got = pool.acquire(kind);
    if (!got.ok) break;
    held.push(got.lease);
  }
  const n = held.length;
  for (const lease of held) lease.release();
  return n;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("case_advice 契約不含通道忙碌碼", () => {
  it("channel_busy 不是 CASE_ADVICE_ERROR_CODES", () => {
    expect(CASE_ADVICE_ERROR_CODES).not.toContain("channel_busy");
  });
});

describe("意圖通道設定", () => {
  it.fails("三個都沒設定時用聊天 2、分析 6、總數 8", async () => {
    const { parseIntentChannels } = await loadMod();
    for (const row of UNSET) expect(parseIntentChannels(row.env)).toEqual(row.want);
    const total = process.env.INTENT_CHANNELS_TOTAL;
    const chat = process.env.INTENT_CHANNELS_CHAT;
    const analysis = process.env.INTENT_CHANNELS_ANALYSIS;
    delete process.env.INTENT_CHANNELS_TOTAL;
    delete process.env.INTENT_CHANNELS_CHAT;
    delete process.env.INTENT_CHANNELS_ANALYSIS;
    try {
      expect(parseIntentChannels()).toEqual(DEFAULTS);
    } finally {
      if (total === undefined) delete process.env.INTENT_CHANNELS_TOTAL;
      else process.env.INTENT_CHANNELS_TOTAL = total;
      if (chat === undefined) delete process.env.INTENT_CHANNELS_CHAT;
      else process.env.INTENT_CHANNELS_CHAT = chat;
      if (analysis === undefined) delete process.env.INTENT_CHANNELS_ANALYSIS;
      else process.env.INTENT_CHANNELS_ANALYSIS = analysis;
    }
  });

  it.fails("三個都設且合法就採用，含 trim 與自訂額度", async () => {
    const { parseIntentChannels } = await loadMod();
    for (const row of ADOPT) expect(parseIntentChannels(row.env)).toEqual(row.want);
  });

  it.fails("只設定一個就拒絕，不以預設補齊", async () => {
    const { parseIntentChannels } = await loadMod();
    refuseAll(parseIntentChannels, ONE);
  });

  it.fails("只設定兩個就拒絕，不以預設補齊", async () => {
    const { parseIntentChannels } = await loadMod();
    refuseAll(parseIntentChannels, TWO);
  });

  it.fails("0、負數、小數、非數字或加總不符都拒絕，且不回顯原值", async () => {
    const { parseIntentChannels } = await loadMod();
    refuseAll(parseIntentChannels, BAD);
  });

  it.fails("不合法設定讓 buildApp 拒絕啟動，且不回顯原值", async () => {
    const canary = "CANARY-通道原值";
    vi.stubEnv("INTENT_CHANNELS_TOTAL", "8");
    vi.stubEnv("INTENT_CHANNELS_CHAT", "2");
    vi.stubEnv("INTENT_CHANNELS_ANALYSIS", canary);
    let app: { close(): Promise<void> } | undefined;
    try {
      app = await buildApp();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "";
      expect(message).toBe(REFUSE);
      expect(message.includes(canary)).toBe(false);
      expect(err instanceof Error ? err.cause : undefined).toBeUndefined();
      expect(String(err)).toBe(`Error: ${REFUSE}`);
      return;
    } finally {
      if (app) await app.close();
    }
    throw new Error("應該拒絕啟動");
  });
});

describe("通道實作不碰契約", () => {
  it.fails("通道實作不寫入 case_advice，也不引用契約錯誤碼", () => {
    const path = fileURLToPath(new URL("../src/intent/channels.ts", import.meta.url));
    const source = readFileSync(path, "utf8");
    expect(source.includes("case_advice")).toBe(false);
    expect(source.includes("CASE_ADVICE_ERROR_CODES")).toBe(false);
  });
});

describe("兩把號誌互不借用", () => {
  it.fails("分析占滿 6 時，聊天仍能取得 2", async () => {
    const pool = new (await loadMod()).IntentChannelPool();
    take(pool, "analysis", 6);
    expect(pool.acquire("analysis")).toEqual({ ok: false, reason: "channel_busy" });
    expect(take(pool, "chat", 2)).toHaveLength(2);
    expect(pool.acquire("chat")).toEqual({ ok: false, reason: "channel_busy" });
  });

  it.fails("聊天閒置時第 7 個分析立刻被拒，不排隊也不重試", async () => {
    const pool = new (await loadMod()).IntentChannelPool();
    const held = take(pool, "analysis", 6);
    let later = false;
    void Promise.resolve().then(() => { later = true; });
    const busy = pool.acquire("analysis");
    expect(later).toBe(false);
    expect(busy).toEqual({ ok: false, reason: "channel_busy" });
    expect(busy).not.toBeInstanceOf(Promise);
    const first = held[0];
    if (!first) throw new Error("缺少租約");
    first.release();
    expect(busy).toEqual({ ok: false, reason: "channel_busy" });
    expect(pool.acquire("analysis").ok).toBe(true);
    expect(pool.acquire("chat").ok).toBe(true);
  });

  it.fails("兩把號誌互不借用", async () => {
    const pool = new (await loadMod()).IntentChannelPool();
    take(pool, "chat", 2);
    expect(pool.acquire("chat")).toEqual({ ok: false, reason: "channel_busy" });
    take(pool, "analysis", 6);
    expect(pool.acquire("analysis")).toEqual({ ok: false, reason: "channel_busy" });
    expect(pool.acquire("chat")).toEqual({ ok: false, reason: "channel_busy" });
    const custom = new (await loadMod()).IntentChannelPool({ total: 5, chat: 1, analysis: 4 });
    take(custom, "analysis", 4);
    expect(custom.acquire("analysis")).toEqual({ ok: false, reason: "channel_busy" });
    expect(custom.acquire("chat").ok).toBe(true);
    expect(custom.acquire("chat")).toEqual({ ok: false, reason: "channel_busy" });
  });

  it.fails("釋放只生效一次，重複釋放不會多出通道", async () => {
    const pool = new (await loadMod()).IntentChannelPool();
    const held = take(pool, "analysis", 6);
    take(pool, "chat", 2);
    const first = held[0];
    if (!first) throw new Error("缺少租約");
    first.release();
    first.release();
    expect(pool.acquire("analysis").ok).toBe(true);
    expect(pool.acquire("analysis")).toEqual({ ok: false, reason: "channel_busy" });
    expect(pool.acquire("chat")).toEqual({ ok: false, reason: "channel_busy" });
  });

  it.fails("不合法額度無法建立通道池，且不回顯數字", async () => {
    const Pool = (await loadMod()).IntentChannelPool;
    for (const counts of BAD_COUNTS) {
      let caught: unknown;
      try {
        void new Pool(counts);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      if (!(caught instanceof Error)) continue;
      expect(caught.message).toBe(REFUSE);
      expect(caught.message.includes("1.5")).toBe(false);
      expect(String(counts.chat)).not.toBe(caught.message);
    }
  });

  it.fails("未知種類立刻忙碌，不占用分析或聊天", async () => {
    const pool = new (await loadMod()).IntentChannelPool();
    const got = pool.acquire("nope" as Kind);
    expect(got).toEqual({ ok: false, reason: "channel_busy" });
    expect(freeCount(pool, "analysis", 6)).toBe(6);
    expect(freeCount(pool, "chat", 2)).toBe(2);
  });
});

describe("withChannel 在 finally 釋放", () => {
  it.fails("回傳、例外與拒絕都會在 finally 釋放，之後可再取得", async () => {
    const pool = new (await loadMod()).IntentChannelPool();
    expect(await pool.withChannel("analysis", () => 7)).toBe(7);
    expect(await pool.withChannel("chat", async () => "ok")).toBe("ok");
    await expect(pool.withChannel("analysis", () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(pool.withChannel("chat", () => Promise.reject(new Error("nope")))).rejects.toThrow("nope");
    expect(freeCount(pool, "analysis", 6)).toBe(6);
    expect(freeCount(pool, "chat", 2)).toBe(2);
  });

  it.fails("逾時會中止並在 finally 釋放，之後可再取得", async () => {
    vi.useFakeTimers();
    const pool = new (await loadMod()).IntentChannelPool();
    let aborted = false;
    const pending = pool.withChannel("analysis", (signal) => new Promise((resolve) => {
      signal.addEventListener("abort", () => { aborted = true; resolve("late"); }, { once: true });
    }), { timeoutMs: 40 });
    const settled = pending.then((value) => value, (err: unknown) => err);
    await vi.advanceTimersByTimeAsync(39);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const got = await settled;
    expect(aborted).toBe(true);
    expect(got).toBeInstanceOf(Error);
    if (!(got instanceof Error)) return;
    expect(got.message).toBe(TIMEOUT_MESSAGE);
    expect(got.message.includes("late")).toBe(false);
    expect(freeCount(pool, "analysis", 6)).toBe(6);
  });

  it.fails("工作準時完成不會事後中止，通道也只釋放一次", async () => {
    vi.useFakeTimers();
    const pool = new (await loadMod()).IntentChannelPool();
    let aborts = 0;
    const got = await pool.withChannel("chat", (signal) => {
      signal.addEventListener("abort", () => { aborts += 1; });
      return "done";
    }, { timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(got).toBe("done");
    expect(aborts).toBe(0);
    expect(freeCount(pool, "chat", 2)).toBe(2);
  });

  it.fails("滿載時 withChannel 立刻回忙碌且不執行工作", async () => {
    const pool = new (await loadMod()).IntentChannelPool();
    const held = take(pool, "chat", 2);
    let calls = 0;
    const got = await pool.withChannel("chat", () => { calls += 1; return 1; });
    expect(got).toEqual({ ok: false, reason: "channel_busy" });
    expect(calls).toBe(0);
    expect(pool.acquire("chat")).toEqual({ ok: false, reason: "channel_busy" });
    for (const lease of held) lease.release();
    expect(freeCount(pool, "chat", 2)).toBe(2);
  });
});
