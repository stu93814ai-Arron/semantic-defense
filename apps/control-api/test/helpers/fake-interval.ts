import { onTestFailed, vi } from "vitest";

/** 只假造判定用的 interval。setTimeout 與 Date 維持真實，避免推進時關掉 pg 閒置連線。 */
const STEP_MS = 200;

export type WaitSample = { ok: boolean; state: string };

const watch = { text: "尚未觀察", pending: false, generation: 0 };

export function useIntervalClock(): void {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
}

export function restoreClock(): void {
  vi.useRealTimers();
}

async function yieldReal(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 0); });
}

/** 測試逾時時把仍在等的那一次最後狀態加成失敗，避免只剩一行 Test timed out。 */
function reportIfStillWaiting(mine: number): void {
  onTestFailed(() => {
    if (mine !== watch.generation || !watch.pending) return;
    const message = `waitFor 最後狀態：${watch.text}`;
    console.error(message);
    throw new Error(message);
  });
}

/**
 * 沒有牆鐘截止（總召裁示 12/9 14:20）。條件成立才返回 true。
 * 每圈把假 interval 推進 200ms，再讓出事件圈。上限是呼叫端既有的 vitest timeout。
 */
export async function waitFor(check: () => Promise<WaitSample>, signal: AbortSignal): Promise<boolean> {
  const mine = ++watch.generation;
  watch.pending = true;
  watch.text = "尚未觀察";
  reportIfStillWaiting(mine);
  while (!signal.aborted) {
    const sample = await check();
    watch.text = sample.state;
    if (signal.aborted) break;
    if (sample.ok) {
      watch.pending = false;
      return true;
    }
    await vi.advanceTimersByTimeAsync(STEP_MS);
    if (signal.aborted) break;
    await yieldReal();
  }
  throw new Error(`waitFor 仍未成立。最後狀態：${watch.text}`);
}

/** 以 200ms 為一步推進 interval 時鐘，總量不超過呼叫端給的 ms。 */
export async function advanceInterval(ms: number): Promise<void> {
  let left = ms;
  while (left > 0) {
    const step = Math.min(STEP_MS, left);
    await vi.advanceTimersByTimeAsync(step);
    left -= step;
    await yieldReal();
  }
}
