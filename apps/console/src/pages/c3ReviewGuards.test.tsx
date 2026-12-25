import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("../auth", async () => (await import("../../test/helpers/reviewPageMocks")).authMock());

vi.mock("../review/reviewSource", async () => {
  const base = (await import("../../test/helpers/reviewPageMocks")).reviewSourceMock();
  return {
    reviewSource: { ...base.reviewSource, listActive: vi.fn(), approve: vi.fn(), reject: vi.fn() },
  };
});

import { reviewSource } from "../review/reviewSource";
import { pendingItem } from "../../test/helpers/pendingFixture";
import { BlacklistReviewPage } from "./BlacklistReviewPage";
import { DashboardPage } from "./DashboardPage";

const listPending = vi.mocked(reviewSource.listPending);
const listActive = vi.mocked(reviewSource.listActive);
const approve = vi.mocked(reviewSource.approve);
const reject = vi.mocked(reviewSource.reject);

const CASE = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-11-16T07:00:00Z";
const item = (caseId = CASE) => pendingItem({ case_id: caseId, created_at: "2026-11-16T06:51:02Z", last_hit_at: "2026-11-16T06:51:02Z" });

/** 直接同步呼叫 React onClick 兩次，模擬 disabled 重新渲染前同一 tick 的連點。 */
function reactClick(el: HTMLElement): void {
  const props = Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))?.[1] as
    | { onClick?: (e: unknown) => void }
    | undefined;
  if (!props?.onClick) throw new Error("react onClick not found");
  props.onClick({ currentTarget: el, target: el });
}

async function renderReview(): Promise<void> {
  render(<BlacklistReviewPage nowIso={NOW} />);
  await screen.findByTestId(`approve-${CASE}`);
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let rejectFn!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    rejectFn = rej;
  });
  return { promise, resolve, reject: rejectFn };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};

beforeEach(() => {
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
  listPending.mockResolvedValue({ ok: true, value: [item()] });
  listActive.mockResolvedValue({ ok: true, value: [] });
  approve.mockResolvedValue({ ok: true, value: undefined as never });
  reject.mockResolvedValue({ ok: true, value: undefined });
});
afterEach(async () => {
  cleanup();
  await tick();
  process.off("unhandledRejection", onUnhandled);
  vi.clearAllMocks();
});

describe("C3 L1：BlacklistReviewPage 同 tick 連點防重送", () => {
  it("disabled 生效前同一 tick 連點兩次核准：approve 只呼叫 1 次", async () => {
    const gate = deferred<{ ok: true; value: never }>();
    approve.mockImplementation(() => gate.promise);
    await renderReview();
    const btn = screen.getByTestId(`approve-${CASE}`);
    reactClick(btn);
    reactClick(btn);
    reactClick(btn);
    expect(approve).toHaveBeenCalledTimes(1);
    gate.resolve({ ok: true, value: undefined as never });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
  });

  it("同一 tick 核准後立刻點同一列駁回：只送出第一次動作", async () => {
    const gate = deferred<{ ok: true; value: never }>();
    approve.mockImplementation(() => gate.promise);
    await renderReview();
    reactClick(screen.getByTestId(`approve-${CASE}`));
    reactClick(screen.getByTestId(`reject-${CASE}`));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(reject).not.toHaveBeenCalled();
    gate.resolve({ ok: true, value: undefined as never });
    await waitFor(() => expect((screen.getByTestId(`approve-${CASE}`) as HTMLButtonElement).disabled).toBe(false));
  });

  it("完成後鎖釋放：可再送下一次核准", async () => {
    await renderReview();
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() => expect(listPending).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((screen.getByTestId(`approve-${CASE}`) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
  });

  it("送出失敗（後端回錯誤結果）後鎖釋放：可重試", async () => {
    approve.mockResolvedValueOnce({ ok: false, status: 409, code: "conflict", message: "conflict-fixture" } as never);
    await renderReview();
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() => expect((screen.getByTestId(`approve-${CASE}`) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
  });
});

describe("C3 項目 3：listPending() reject 的錯誤處理", () => {
  it("BlacklistReviewPage：listPending reject 不產生 unhandled rejection，並顯示錯誤狀態", async () => {
    listPending.mockRejectedValue(new Error("list-pending-reject-fixture"));
    render(<BlacklistReviewPage nowIso={NOW} />);
    const alert = await screen.findByTestId("review-list-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe("後端無法連線，請稍後再試");
    expect(screen.queryByTestId("blacklist-pending-list")).toBeNull();
    await tick();
    expect(unhandled).toEqual([]);
  });

  it("DashboardPage：listPending reject 不產生 unhandled rejection，待審區塊顯示錯誤", async () => {
    listPending.mockRejectedValue(new Error("list-pending-reject-fixture"));
    render(<DashboardPage nowIso={NOW} />);
    const box = screen.getByTestId("dashboard-pending");
    await waitFor(() => expect(box.querySelector('[role="alert"]')).toBeTruthy());
    expect(box.textContent).toContain("後端無法連線，請稍後再試");
    expect(box.textContent).not.toContain("載入中");
    await tick();
    expect(unhandled).toEqual([]);
  });

  it("BlacklistReviewPage：較早的重整 reject 晚回來時被丟棄，不覆蓋較新的清單", async () => {
    const stale = deferred<never>();
    listPending
      .mockResolvedValueOnce({ ok: true, value: [item(), item(B)] })
      .mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce({ ok: true, value: [] });
    render(<BlacklistReviewPage nowIso={NOW} />);
    await screen.findByTestId(`approve-${CASE}`);
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() => expect(listPending).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId(`approve-${B}`));
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    stale.reject(new Error("stale-reject-fixture"));
    await tick();
    await tick();
    expect(screen.getByTestId("empty-state")).toBeTruthy();
    expect(screen.queryByTestId("review-list-error")).toBeNull();
    expect(unhandled).toEqual([]);
  });

  it("BlacklistReviewPage：reject 後卸載，不再寫入狀態且無 unhandled rejection", async () => {
    const late = deferred<never>();
    listPending.mockImplementationOnce(() => late.promise);
    const view = render(<BlacklistReviewPage nowIso={NOW} />);
    view.unmount();
    late.reject(new Error("late-reject-fixture"));
    await tick();
    await tick();
    expect(unhandled).toEqual([]);
  });
});

describe("C3 項目 3：決策動作拋錯的未處理 rejection", () => {
  it("approve 拋錯：無 unhandled rejection、顯示錯誤、解除鎖定後可重試", async () => {
    approve.mockRejectedValueOnce(new Error("approve-throw-fixture"));
    render(<BlacklistReviewPage nowIso={NOW} />);
    const btn = (await screen.findByTestId(`approve-${CASE}`)) as HTMLButtonElement;
    fireEvent.click(btn);
    await waitFor(() => expect(btn.disabled).toBe(false));
    const status = await screen.findByTestId("review-status");
    expect(status.textContent).toContain("請求無法完成");
    expect(status.textContent).not.toContain("approve-throw-fixture");
    await tick();
    expect(unhandled).toEqual([]);
    fireEvent.click(btn);
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
  });
});
