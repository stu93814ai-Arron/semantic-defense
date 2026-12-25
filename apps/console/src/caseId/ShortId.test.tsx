import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CopyCaseIdButton, ShortId } from "./ShortId";

const UUID = "11111111-1111-4111-8111-111111111111";
const ORIGINAL_CLIPBOARD = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  // L3c R2：還原 navigator.clipboard 原本的 descriptor，避免污染後續測試。
  if (ORIGINAL_CLIPBOARD) Object.defineProperty(navigator, "clipboard", ORIGINAL_CLIPBOARD);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
});

describe("ShortId 與 CopyCaseIdButton", () => {
  it("UUID 渲染前 8 碼與 aria-hidden 的「…」，不設 title 屬性", () => {
    const { container } = render(<ShortId id={UUID} />);
    expect(container.textContent).toBe("11111111…");
    expect(container.textContent).not.toContain(UUID);
    const ellipsis = container.querySelector('[aria-hidden="true"]');
    expect(ellipsis?.textContent).toBe("…");
    expect(container.querySelector("[title]")).toBeNull();
  });

  it("非 UUID 原樣渲染且不含 aria-hidden 的「…」", () => {
    const { container } = render(<ShortId id="case-fixture-1" />);
    expect(container.textContent).toBe("case-fixture-1");
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it("複製鈕寫入完整 UUID，以 role=status 顯示「已複製」並於 2 秒後清除，不設 title", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const { container } = render(<CopyCaseIdButton caseId={UUID} />);
    const btn = screen.getByRole("button", { name: "複製完整案件編號" });
    expect(btn.getAttribute("type")).toBe("button");
    expect(btn.getAttribute("title")).toBeNull();
    expect(container.querySelector("[title]")).toBeNull();

    await act(async () => {
      fireEvent.click(btn);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(UUID);
    expect(screen.getByRole("status").textContent).toBe("已複製");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("剪貼簿失敗時以 role=status 顯示「無法複製」並於 2 秒後清除", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    render(<CopyCaseIdButton caseId={UUID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "複製完整案件編號" }));
    });
    expect(screen.getByRole("status").textContent).toBe("無法複製");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });
  it.each([["navigator.clipboard 為 undefined", undefined], ["clipboard 缺少 writeText", {}]])(
    "L3c 項目 4（#205 M03）：%s 時 fail-closed 顯示「無法複製」，不殘留「已複製」",
    async (_label, clipboard) => {
      vi.useFakeTimers();
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      render(<CopyCaseIdButton caseId={UUID} />);
      const btn = screen.getByRole("button", { name: "複製完整案件編號" });
      await act(async () => fireEvent.click(btn));
      expect(screen.getByRole("status").textContent).toBe("已複製");

      Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
      await act(async () => fireEvent.click(btn));
      expect(screen.getByRole("status").textContent).toBe("無法複製");
      expect(screen.queryByText("已複製")).toBeNull();
    },
  );
});
