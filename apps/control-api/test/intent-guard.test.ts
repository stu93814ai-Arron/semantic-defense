import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMonitorCaseSummary, type MonitorCaseSummary } from "@semantic-defense/contracts";

/**
 * S4a 資安條件 A1、A2(a)、A3。實作前為 it.fails；實作後改回 it。
 * A1：log 丟例外時執行器仍 resolve，且沒有未捕捉例外。
 * A2：忽略 abort、永不結束的工作仍占分析名額，直到它自己結束。
 * A3：有 signal 時執行器不自建計時器；通道逾時是唯一計時器。
 */

const BASE = {
  case_id: "intent-case-1",
  window_start: "2026-12-03T01:00:00.000Z", window_end: "2026-12-03T01:05:00.000Z",
  n: 10, u: 8, s: 0.5, h: true, confidence: 0.6, reasons: ["u"],
  top_dst_ports: [
    { port: 443, count: 4 }, { port: 80, count: 2 }, { port: 22, count: 2 },
    { port: 8080, count: 1 }, { port: 8443, count: 1 },
  ],
  port_ranges: { well_known: 6, registered: 4, dynamic: 0 },
  app_count: 1, sensor_count: 1, src_scope: "private",
  bytes_out: { min: 0, median: 10, max: 20 }, packets: { min: 1, median: 2, max: 3 },
};
const VALID = {
  model_score: 0.62, intent_class: "port_scan", recommend_list: true, suggested_ttl_hours: 12,
  explanation: ["觀測到連接埠掃描", "短時間連向多個連接埠"],
};

type LogEntry = { status: string; error_code: string; message: string };
type RunRow = { status: string; error_code: string | null; latency_ms: number; output?: unknown };
type Model = { advise(summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown> };
type Execute = (model: Model, summary: MonitorCaseSummary, log?: (entry: LogEntry) => void, opts?: { signal?: AbortSignal }) => Promise<RunRow>;
type Kind = "analysis" | "chat";
type Lease = { release(): void };
type Busy = { ok: false; reason: "channel_busy" };
type Pool = {
  acquire(kind: Kind): { ok: true; lease: Lease } | Busy;
  withChannel<T>(kind: Kind, fn: (signal: AbortSignal) => T | Promise<T>, opts?: { timeoutMs?: number }): Promise<T | Busy>;
};
type Mod = { executeIntent: Execute; INTENT_TIMEOUT_MS?: number };
type Ears = { unhandled: number; uncaught: number; stop(): void };

function scan(): MonitorCaseSummary {
  const parsed = parseMonitorCaseSummary(BASE);
  if (!parsed.ok) throw new Error("SCAN 不合格");
  return parsed.value;
}
const SCAN = scan();

function boomLog(): (entry: LogEntry) => void {
  return () => { throw new Error("log-boom"); };
}

function listen(): Ears {
  const ears: Ears = { unhandled: 0, uncaught: 0, stop: () => {} };
  const onReject = (): void => { ears.unhandled += 1; };
  const onThrow = (): void => { ears.uncaught += 1; };
  process.on("unhandledRejection", onReject);
  process.on("uncaughtException", onThrow);
  ears.stop = () => {
    process.off("unhandledRejection", onReject);
    process.off("uncaughtException", onThrow);
  };
  return ears;
}

async function loadExecute(): Promise<Mod> {
  const href = new URL("../src/intent/execute.js", import.meta.url).href;
  return await import(href) as Mod;
}

async function loadPool(): Promise<{ IntentChannelPool: new () => Pool }> {
  const href = new URL("../src/intent/channels.js", import.meta.url).href;
  return await import(href) as { IntentChannelPool: new () => Pool };
}

async function settled(run: Promise<unknown>): Promise<unknown> {
  let row: unknown = "pending";
  void run.then((value) => { row = value; }, (err: unknown) => { row = err; });
  await vi.advanceTimersByTimeAsync(0);
  return row;
}

function quiet(ears: Ears, row: unknown, status: string): void {
  expect(row).toMatchObject({ status, error_code: status });
  expect(ears.unhandled).toBe(0);
  expect(ears.uncaught).toBe(0);
}

async function burst(pool: Pool): Promise<{ peak: number; live: number; finish: Array<() => void> }> {
  let live = 0;
  let peak = 0;
  const finish: Array<() => void> = [];
  const pending: Promise<unknown>[] = [];
  for (let i = 0; i < 600; i += 1) {
    pending.push(pool.withChannel("analysis", () => {
      live += 1;
      if (live > peak) peak = live;
      return new Promise<void>((resolve) => { finish.push(() => { live -= 1; resolve(); }); });
    }, { timeoutMs: 5 }).then(() => undefined, () => undefined));
    await vi.advanceTimersByTimeAsync(5);
  }
  await Promise.all(pending);
  return { peak, live, finish };
}

function takeChat(pool: Pool): Lease[] {
  const held: Lease[] = [];
  for (let i = 0; i < 2; i += 1) {
    const got = pool.acquire("chat");
    if (!got.ok) throw new Error("聊天通道應可取得");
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

afterEach(() => { vi.useRealTimers(); });

describe("A1 log 丟例外仍 resolve", () => {
  it.fails("畸形輸出是 invalid，沒有未捕捉例外", async () => {
    vi.useFakeTimers();
    const ears = listen();
    try {
      const { executeIntent } = await loadExecute();
      const row = await settled(executeIntent({ advise: () => Promise.resolve({ bad: true }) }, SCAN, boomLog()));
      quiet(ears, row, "invalid");
    } finally { ears.stop(); }
  });

  it.fails("模型拒絕是 unavailable，沒有未捕捉例外", async () => {
    vi.useFakeTimers();
    const ears = listen();
    try {
      const { executeIntent } = await loadExecute();
      const row = await settled(executeIntent({ advise: () => Promise.reject(new Error("x")) }, SCAN, boomLog()));
      quiet(ears, row, "unavailable");
    } finally { ears.stop(); }
  });

  it.fails("摘要未過契約是 unavailable 且不呼叫模型", async () => {
    vi.useFakeTimers();
    const ears = listen();
    try {
      const { executeIntent } = await loadExecute();
      let calls = 0;
      const bad = { ...SCAN, window_end: SCAN.window_start } as MonitorCaseSummary;
      const row = await settled(executeIntent({ advise: () => { calls += 1; return Promise.resolve(VALID); } }, bad, boomLog()));
      quiet(ears, row, "unavailable");
      expect(row).toMatchObject({ latency_ms: 0 });
      expect(calls).toBe(0);
    } finally { ears.stop(); }
  });

  it.fails("逾時仍 resolve 為 timeout，沒有未捕捉例外", async () => {
    vi.useFakeTimers();
    const ears = listen();
    try {
      const { executeIntent } = await loadExecute();
      const pending = executeIntent({ advise: () => new Promise(() => {}) }, SCAN, boomLog());
      let row: unknown = "pending";
      void pending.then((value) => { row = value; }, (err: unknown) => { row = err; });
      await vi.advanceTimersByTimeAsync(4_000);
      quiet(ears, row, "timeout");
    } finally { ears.stop(); }
  });
});

describe("A2 忽略中止的工作占名額", () => {
  it.fails("連續 600 次逾時後同時存活的分析工作不超過 6，聊天仍可取得，結束後額度恢復", async () => {
    vi.useFakeTimers();
    const pool = new (await loadPool()).IntentChannelPool();
    const ran = await burst(pool);
    expect(ran.peak).toBeLessThanOrEqual(6);
    expect(ran.live).toBeLessThanOrEqual(6);
    expect(pool.acquire("analysis")).toEqual({ ok: false, reason: "channel_busy" });
    const chat = takeChat(pool);
    for (const done of ran.finish) done();
    await vi.advanceTimersByTimeAsync(0);
    for (const lease of chat) lease.release();
    expect(freeCount(pool, "analysis", 6)).toBe(6);
    expect(freeCount(pool, "chat", 2)).toBe(2);
  });
});

describe("A3 單一計時器與外部 signal", () => {
  it.fails("進行中只有通道的一個計時器；3999 不逾時，4000 才逾時且執行器回 timeout", async () => {
    vi.useFakeTimers();
    const mod = await loadExecute();
    expect(mod.INTENT_TIMEOUT_MS).toBe(4_000);
    const pool = new (await loadPool()).IntentChannelPool();
    let signal: AbortSignal | undefined;
    let inner: Promise<RunRow> | undefined;
    const pending = pool.withChannel("analysis", (given) => {
      inner = mod.executeIntent({ advise(_summary, sig) { signal = sig; return new Promise(() => {}); } }, SCAN, undefined, { signal: given });
      return inner;
    }, { timeoutMs: mod.INTENT_TIMEOUT_MS });
    const caught = pending.then((value) => value, (err: unknown) => err);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const got = await caught;
    expect(got).toBeInstanceOf(Error);
    if (got instanceof Error) expect(got.message).toBe("意圖通道等候逾時");
    expect(await inner).toMatchObject({ status: "timeout", error_code: "timeout", latency_ms: 4_000 });
    expect(await inner).not.toHaveProperty("output");
  });
});
