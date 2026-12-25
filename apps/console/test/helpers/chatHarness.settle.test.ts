import { describe, expect, it, vi } from "vitest";
import { settleChat } from "./chatHarness";

describe("L3c 項目 3：chatHarness.settleChat 等到真正的 macrotask", () => {
  it("settleChat 會等 macrotask：連續清空 microtask 後仍未完成，之後才完成", async () => {
    let microtaskRan = false;
    void Promise.resolve().then(() => (microtaskRan = true));
    let settled = false;
    const p = settleChat().then(() => (settled = true));
    // microtask 一定在任何 macrotask 之前清空；若 settleChat 只等 microtask，這裡就會已完成。
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(settled).toBe(false);
    await p;
    expect(settled).toBe(true);
    expect(microtaskRan).toBe(true);
  });

  it("settleChat 會經由 MessageChannel 排入並等待 macrotask（拔掉該等待即失敗）", async () => {
    const Real = globalThis.MessageChannel;
    let posted = 0;
    class Spy extends Real {
      constructor() {
        super();
        const post = this.port2.postMessage.bind(this.port2);
        this.port2.postMessage = ((m: unknown) => {
          posted++;
          post(m);
        }) as typeof this.port2.postMessage;
      }
    }
    vi.stubGlobal("MessageChannel", Spy);
    try {
      await settleChat();
      expect(posted).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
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
