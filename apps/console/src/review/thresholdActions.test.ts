import { describe, expect, it, vi } from "vitest";
import { loadThresholds, saveThresholds } from "./thresholdActions";
import { DEFAULT_THRESHOLDS } from "./thresholds";

const NEXT = { ...DEFAULT_THRESHOLDS };

describe("loadThresholds", () => {
  it("成功回傳門檻；失敗回 null（呼叫端保留目前值）", async () => {
    const ok = { getThresholds: vi.fn().mockResolvedValue({ ok: true, value: NEXT }) };
    expect(await loadThresholds(ok)).toBe(NEXT);
    const bad = { getThresholds: vi.fn().mockResolvedValue({ ok: false, message: "x" }) };
    expect(await loadThresholds(bad)).toBeNull();
  });
});

describe("saveThresholds", () => {
  it("未登入不送出，回「未登入」", async () => {
    const s = { updateThresholds: vi.fn() };
    const onSaved = vi.fn();
    expect(await saveThresholds(s, undefined, NEXT, onSaved)).toEqual({ ok: false, message: "未登入" });
    expect(s.updateThresholds).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("成功：以登入者送出、觸發 refresh、回已寫入稽核的提示", async () => {
    const s = { updateThresholds: vi.fn().mockResolvedValue({ ok: true, value: NEXT }) };
    const onSaved = vi.fn();
    expect(await saveThresholds(s, "actor-fixture", NEXT, onSaved)).toEqual({ ok: true, notice: "已更新門檻（已寫入稽核）" });
    expect(s.updateThresholds).toHaveBeenCalledWith(NEXT, "actor-fixture");
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("失敗：回後端訊息或「更新失敗」，不 refresh", async () => {
    const onSaved = vi.fn();
    const withMsg = { updateThresholds: vi.fn().mockResolvedValue({ ok: false, message: "msg-fixture" }) };
    expect(await saveThresholds(withMsg, "a", NEXT, onSaved)).toEqual({ ok: false, message: "msg-fixture" });
    const noMsg = { updateThresholds: vi.fn().mockResolvedValue({ ok: false }) };
    expect(await saveThresholds(noMsg, "a", NEXT, onSaved)).toEqual({ ok: false, message: "更新失敗" });
    expect(onSaved).not.toHaveBeenCalled();
  });
});
