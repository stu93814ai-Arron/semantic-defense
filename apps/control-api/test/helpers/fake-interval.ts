import { vi } from "vitest";

/** 只假造判定用的 interval。setTimeout 與 Date 維持真實，避免推進時關掉 pg 閒置連線。 */
const STEP_MS = 200;

export function useIntervalClock(): void {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
}

export function restoreClock(): void {
  vi.useRealTimers();
}

async function yieldReal(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 0); });
}

/** 期限是真實計時器，數值沿用呼叫端。條件成立就停，不拿 Date.now() 輪詢。 */
export async function waitFor(pred: () => Promise<boolean>, ms: number): Promise<boolean> {
  let stop = false;
  const timer = setTimeout(() => { stop = true; }, ms);
  try {
    while (!stop) {
      if (await pred()) return true;
      await vi.advanceTimersByTimeAsync(STEP_MS);
      await yieldReal();
    }
    return await pred();
  } finally {
    clearTimeout(timer);
  }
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
