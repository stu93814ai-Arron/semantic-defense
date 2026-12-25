import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";

vi.mock("../auth", async () => (await import("../../test/helpers/reviewPageMocks")).authMock());
vi.mock("../review/reviewSource", async () => (await import("../../test/helpers/reviewPageMocks")).reviewSourceMock());

import { markReachable, pendingItem, renderPending, resetReviewMocks } from "../../test/helpers/pendingFixture";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-2222-4111-8111-222222222222";
const U3 = "22222222-2222-4222-8222-222222222222";
const NON_UUID = "case-fixture-1";

beforeEach(() => markReachable());
afterEach(() => {
  resetReviewMocks();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("L3b：待審表格案件編號縮寫、相撞加長與複製鈕", () => {
  it("UUID 縮寫為前 8 碼＋…、非 UUID 原樣保留；同頁前 8 碼相撞時加長區分；無 title 且 data-testid 保留完整 UUID", async () => {
    const table = await renderPending([
      pendingItem({ case_id: U1 }),
      pendingItem({ case_id: U2 }),
      pendingItem({ case_id: U3 }),
      pendingItem({ case_id: NON_UUID }),
    ]);

    const firstCells = [...table.querySelectorAll("tbody tr td:first-child")];
    expect(firstCells.map((c) => c.textContent)).toEqual(["11111111-1…", "11111111-2…", "22222222…", NON_UUID]);
    expect(table.textContent).not.toContain(U1);
    expect(table.textContent).not.toContain(U2);
    expect(table.textContent).not.toContain(U3);

    for (const cell of firstCells) expect(cell.querySelector("[title]")).toBeNull();
    expect(screen.getByTestId(`approve-${U1}`)).toBeTruthy();
    expect(screen.getByTestId(`hits-${U1}`)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "複製完整案件編號" })).toHaveLength(4);
  });

  it("點擊複製鈕寫入完整 UUID，並以 role=status 顯示「已複製」（2 秒後消失）", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    await renderPending([pendingItem({ case_id: U1 })]);
    vi.useFakeTimers();

    const btn = screen.getByRole("button", { name: "複製完整案件編號" });
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(writeText).toHaveBeenCalledWith(U1);
    expect(screen.getByRole("status").textContent).toBe("已複製");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
