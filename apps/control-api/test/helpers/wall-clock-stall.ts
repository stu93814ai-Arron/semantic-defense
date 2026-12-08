import { vi } from "vitest";

/** 兩支鎖測試原本的 vitest 期限。牆鐘跳過這段，舊寫法會先失敗。 */
export const LOCK_TEST_DEADLINE_MS = 20_000;

/** 比舊期限多 1 秒。只改 Date，不真的睡，也不換掉 pg 用的 setTimeout。 */
export const LOCK_TEST_STALL_MS = LOCK_TEST_DEADLINE_MS + 1_000;

export function deadlineTimeoutMessage(deadlineMs: number): string {
  return `Test timed out in ${deadlineMs}ms`;
}

export function wallClockPastDeadline(startMs: number, deadlineMs: number): boolean {
  return Date.now() - startMs >= deadlineMs;
}

/** 把牆鐘撥到 startMs + jumpMs。回傳還原真實時鐘的函式。 */
export function installWallClockStall(startMs: number, jumpMs: number): () => void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(startMs + jumpMs);
  return () => {
    vi.useRealTimers();
  };
}

export async function withStalledClock<T>(startMs: number, jumpMs: number, run: () => Promise<T>): Promise<T> {
  const restore = installWallClockStall(startMs, jumpMs);
  try {
    return await run();
  } finally {
    restore();
  }
}
