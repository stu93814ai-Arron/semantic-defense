import { describe, expect, it, vi } from "vitest";
import { settleChat } from "./chatHarness";

describe("L3c 項目 3：chatHarness.settleChat 等到真正的 macrotask", () => {
  it("settleChat 回來前，先前排入的 setTimeout(0) macrotask 已執行", async () => {
    let done = false;
    setTimeout(() => (done = true), 0);
    await settleChat();
    expect(done).toBe(true);
  });

  it("不再依賴 document.body.isConnected（為 false 時仍正常完成）", async () => {
    Object.defineProperty(document.body, "isConnected", { value: false, configurable: true });
    try {
      await expect(settleChat()).resolves.toBeUndefined();
    } finally {
      delete (document.body as unknown as Record<string, unknown>).isConnected;
    }
  });

  it("fake timers（只 fake setTimeout）下不 hang", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await expect(settleChat()).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
