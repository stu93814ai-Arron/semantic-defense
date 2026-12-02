import { describe, expect, it, vi } from "vitest";
import {
  createWhitelistEntry,
  loadWhitelist,
  removeWhitelistEntry,
  updateWhitelistReason,
  type WhitelistSource,
} from "./whitelistActions";
import type { AllowlistItem } from "./types";

const ITEM = { entry_id: "e1", cidr: "198.51.100.0/24", reason: "reason-fixture", expires_at: null } as unknown as AllowlistItem;

function source(over: Record<string, unknown> = {}) {
  const s = {
    listWhitelist: vi.fn(),
    createWhitelist: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    updateWhitelist: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    deleteWhitelist: vi.fn().mockResolvedValue({ ok: true, value: undefined }),
    ...over,
  };
  return s as typeof s & WhitelistSource;
}

describe("loadWhitelist", () => {
  it("成功：回傳項目、無錯誤", async () => {
    const s = source({ listWhitelist: vi.fn().mockResolvedValue({ ok: true, value: [ITEM] }) });
    expect(await loadWhitelist(s)).toEqual({ items: [ITEM], error: null });
  });

  it("失敗：清空項目並回傳後端訊息", async () => {
    const s = source({ listWhitelist: vi.fn().mockResolvedValue({ ok: false, status: 503, code: "backend_unreachable", message: "msg-fixture" }) });
    expect(await loadWhitelist(s)).toEqual({ items: [], error: "msg-fixture" });
  });
});

describe("createWhitelistEntry", () => {
  const input = { cidr: "203.0.113.0/24", reason: "r" };

  it("未登入不送出", async () => {
    const s = source();
    const onChanged = vi.fn();
    expect(await createWhitelistEntry(s, undefined, input, onChanged)).toEqual({ status: "skipped" });
    expect(s.createWhitelist).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("成功：以登入者送出（expires_at 為 null）並觸發 refresh", async () => {
    const s = source();
    const onChanged = vi.fn();
    expect(await createWhitelistEntry(s, "actor-fixture", input, onChanged)).toEqual({ status: "ok" });
    expect(s.createWhitelist).toHaveBeenCalledWith({ ...input, expires_at: null }, "actor-fixture");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("失敗：回傳後端訊息、不 refresh；沒有訊息用「新增失敗」", async () => {
    const onChanged = vi.fn();
    const withMsg = source({ createWhitelist: vi.fn().mockResolvedValue({ ok: false, message: "格式錯誤-fixture" }) });
    expect(await createWhitelistEntry(withMsg, "a", input, onChanged)).toEqual({ status: "error", message: "格式錯誤-fixture" });
    const noMsg = source({ createWhitelist: vi.fn().mockResolvedValue({ ok: false }) });
    expect(await createWhitelistEntry(noMsg, "a", input, onChanged)).toEqual({ status: "error", message: "新增失敗" });
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe("updateWhitelistReason", () => {
  it("未登入不送出", async () => {
    const s = source();
    const onChanged = vi.fn();
    expect(await updateWhitelistReason(s, undefined, ITEM, "new", onChanged)).toEqual({ status: "skipped" });
    expect(s.updateWhitelist).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("成功：沿用原 expires_at 送出並觸發 refresh", async () => {
    const s = source();
    const onChanged = vi.fn();
    expect(await updateWhitelistReason(s, "a", ITEM, "new", onChanged)).toEqual({ status: "ok" });
    expect(s.updateWhitelist).toHaveBeenCalledWith("e1", { reason: "new", expires_at: null }, "a");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("失敗：回傳訊息或「更新失敗」，不 refresh", async () => {
    const onChanged = vi.fn();
    const withMsg = source({ updateWhitelist: vi.fn().mockResolvedValue({ ok: false, message: "conflict-fixture" }) });
    expect(await updateWhitelistReason(withMsg, "a", ITEM, "x", onChanged)).toEqual({ status: "error", message: "conflict-fixture" });
    const noMsg = source({ updateWhitelist: vi.fn().mockResolvedValue({ ok: false }) });
    expect(await updateWhitelistReason(noMsg, "a", ITEM, "x", onChanged)).toEqual({ status: "error", message: "更新失敗" });
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe("removeWhitelistEntry", () => {
  it("未登入不送出", async () => {
    const s = source();
    const onChanged = vi.fn();
    expect(await removeWhitelistEntry(s, undefined, "e1", onChanged)).toEqual({ status: "skipped" });
    expect(s.deleteWhitelist).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("送出後一律觸發 refresh（沿用原行為：刪除失敗也重新載入以反映後端狀態）", async () => {
    const onChanged = vi.fn();
    const ok = source();
    expect(await removeWhitelistEntry(ok, "a", "e1", onChanged)).toEqual({ status: "done" });
    expect(ok.deleteWhitelist).toHaveBeenCalledWith("e1", "a");
    const bad = source({ deleteWhitelist: vi.fn().mockResolvedValue({ ok: false, message: "x" }) });
    expect(await removeWhitelistEntry(bad, "a", "e1", onChanged)).toEqual({ status: "done" });
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});
