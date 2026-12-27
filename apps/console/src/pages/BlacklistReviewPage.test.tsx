import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminApiErr } from "../review/adminApi";
import type { PendingCandidate } from "../review/types";

vi.mock("../auth", () => ({
  useAuth: () => ({ user: { username: "operator1", role: "operator" } }),
}));

vi.mock("../review/reviewSource", () => ({
  reviewSource: {
    listPending: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    isUnreachable: vi.fn(() => false),
    isDemo: vi.fn(() => false),
  },
}));

import { reviewSource } from "../review/reviewSource";
import { formatShortId } from "../caseId/shortId";
import { BlacklistReviewPage } from "./BlacklistReviewPage";

const listPending = vi.mocked(reviewSource.listPending);
const approve = vi.mocked(reviewSource.approve);
const reject = vi.mocked(reviewSource.reject);
const isUnreachable = vi.mocked(reviewSource.isUnreachable);

const CASE = "11111111-1111-4111-8111-111111111111";
const about = (id: string, text: string) => `案件 ${formatShortId(id)}：${text}`;

function item(partial: Partial<PendingCandidate> = {}): PendingCandidate {
  return {
    ip: "203.0.113.18",
    confidence: 0.87,
    case_id: CASE,
    created_at: "2026-11-16T06:51:02Z",
    hit_count: 3,
    last_hit_at: "2026-11-16T06:51:02Z",
    ...partial,
  };
}

function apiErr(code: AdminApiErr["code"], message: string, status: number): AdminApiErr {
  return { ok: false, status, code, message };
}

const NOW = "2026-11-16T07:00:00Z";

async function renderReview(): Promise<void> {
  const before = listPending.mock.calls.length; // 同一個測試可能先前已 render 過，只認這次新增的呼叫
  render(<BlacklistReviewPage nowIso={NOW} />);
  await waitFor(() => expect(listPending.mock.calls.length).toBeGreaterThan(before));
  // 只等到「已呼叫」不夠：清單內容要等這次載入的結果畫上畫面，後續同步查詢才不會搶在前面
  const first = await listPending.mock.results.slice(before)[0]?.value;
  if (first?.ok) await screen.findByText(`${first.value.length} 件待審`);
  else if (first && !isUnreachable()) await screen.findByTestId("review-list-error");
}

/** 第二次 listPending 先停住。決策訊息出現後才放行，重整完成後訊息仍須在。 */
async function expectMessageSurvivesReload(click: () => void, expected: string): Promise<void> {
  let release!: () => void;
  const reload = new Promise<{ ok: true; value: PendingCandidate[] }>((resolve) => {
    release = () => resolve({ ok: true, value: [] });
  });
  listPending
    .mockResolvedValueOnce({ ok: true, value: [item()] })
    .mockImplementationOnce(() => reload);
  await renderReview();
  click();
  await waitFor(() => expect(screen.getByTestId("review-status").textContent).toBe(expected));
  release();
  await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
  expect(listPending).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("review-status").textContent).toBe(expected);
}

beforeEach(() => {
  listPending.mockResolvedValue({ ok: true, value: [] });
  approve.mockResolvedValue({ ok: true, value: undefined as never });
  reject.mockResolvedValue({ ok: true, value: undefined });
  isUnreachable.mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BlacklistReviewPage 待審列", () => {
  it("空清單顯示繁中空狀態，標題仍為黑名單審核", async () => {
    await renderReview();
    expect(screen.getByRole("heading", { name: "黑名單審核" })).toBeTruthy();
    expect(screen.getByTestId("empty-state").textContent).toMatch(/尚無待審黑名單/);
    expect(screen.queryByTestId("reject-reason-" + CASE)).toBeNull();
  });

  it("列出真實欄位，缺資料與 AI 版位為占位，不顯示預設門檻數字", async () => {
    listPending.mockResolvedValue({ ok: true, value: [item()] });
    await renderReview();
    const row = screen.getByTestId("blacklist-pending-list").textContent ?? "";
    expect(row).toContain(formatShortId(CASE));
    expect(row).toContain("203.0.113.18");
    expect(row).toContain("0.87");
    expect(screen.getByTestId("blacklist-pending-list").querySelector(".confidence-cell")?.textContent).toBe("0.87");
    expect(row).toContain("2026-11-16 14:51");
    expect(screen.getByTestId(`hits-${CASE}`).textContent).toMatch(/命中 3 次/);
    expect(screen.getAllByText("AI 尚未啟用").length).toBeGreaterThan(0);
    expect(screen.getAllByText("尚未接線").length).toBeGreaterThan(0);
    expect(screen.queryByRole("columnheader", { name: "建議封鎖" })).toBeNull();
    expect(row).not.toMatch(/建議封鎖|\/32/);
    expect(screen.getByRole("columnheader", { name: "期間" })).toBeTruthy();
    expect(row).toMatch(/核准後封鎖 24 小時/);
    expect(screen.queryByText("0.50")).toBeNull();
    expect(screen.queryByText("退回理由")).toBeNull();
    expect(screen.getByTestId(`approve-${CASE}`).textContent).toMatch(/核准/);
    expect(screen.getByTestId(`reject-${CASE}`).textContent).toMatch(/駁回/);
    expect(screen.getByText(/1 件待審/)).toBeTruthy();
  });

  it("未滿兩位的長小數分數顯示到小數點後 2 位，信心儲存格不換行", async () => {
    listPending.mockResolvedValue({ ok: true, value: [item({ confidence: 0.766666667 })] });
    await renderReview();
    const cell = screen.getByTestId("blacklist-pending-list").querySelector(".confidence-cell");
    expect(cell?.textContent).toBe("0.77");
    expect(cell?.className).toMatch(/confidence-cell/);
    expect(screen.getByTestId("blacklist-pending-list").textContent).not.toContain("6666");
  });
});

describe("BlacklistReviewPage 核准與退回", () => {
  it("核准呼叫 API 且重整列表", async () => {
    listPending
      .mockResolvedValueOnce({ ok: true, value: [item()] })
      .mockResolvedValueOnce({ ok: true, value: [] });
    approve.mockResolvedValue({
      ok: true,
      value: {
        entry_id: "22222222-2222-4222-8222-222222222222",
        ip: "203.0.113.18",
        source: "manual",
        confidence: 0.87,
        case_id: CASE,
        created_at: "2026-11-16T06:51:02Z",
        expires_at: "2026-11-17T08:00:00Z",
        approved_by: "operator1",
        approved_at: "2026-11-16T08:00:00Z",
        revoked_at: null,
      },
    });
    await renderReview();
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() => expect(approve).toHaveBeenCalledWith(CASE));
    await waitFor(() => expect(screen.getByTestId("review-status").textContent).toBe(about(CASE, "已核准")));
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    expect(listPending).toHaveBeenCalledTimes(2);
  });

  it("駁回不送理由；409 顯示後端原文並重整列表", async () => {
    listPending
      .mockResolvedValueOnce({ ok: true, value: [item()] })
      .mockResolvedValueOnce({ ok: true, value: [] });
    reject.mockResolvedValue(apiErr("conflict", "backend-409-fixture", 409));
    await renderReview();
    fireEvent.click(screen.getByTestId(`reject-${CASE}`));
    await waitFor(() => expect(reject).toHaveBeenCalledWith(CASE));
    expect(reject.mock.calls[0]?.length).toBe(1);
    await waitFor(() =>
      expect(screen.getByTestId("review-status").textContent).toBe(
        about(CASE, "backend-409-fixture"),
      ),
    );
    expect(listPending).toHaveBeenCalledTimes(2);
  });

  it("核准或駁回進行中時停用該列按鈕，其他列仍可操作", async () => {
    const otherId = "22222222-2222-4222-8222-222222222222";
    let release!: () => void;
    approve.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, value: undefined as never });
        }),
    );
    listPending.mockResolvedValue({ ok: true, value: [item(), item({ case_id: otherId })] });
    await renderReview();
    const approveBtn = screen.getByTestId(`approve-${CASE}`);
    const rejectBtn = screen.getByTestId(`reject-${CASE}`);
    const otherApprove = screen.getByTestId(`approve-${otherId}`);
    fireEvent.click(approveBtn);
    await waitFor(() => expect((approveBtn as HTMLButtonElement).disabled).toBe(true));
    expect((rejectBtn as HTMLButtonElement).disabled).toBe(true);
    expect((otherApprove as HTMLButtonElement).disabled).toBe(false);
    release();
    await waitFor(() => expect((approveBtn as HTMLButtonElement).disabled).toBe(false));
    expect((rejectBtn as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("BlacklistReviewPage busyId 逐列鎖定", () => {
  it("A 列進行中時點 B 列：B 可送出，A 仍鎖定直到 A 自己完成", async () => {
    const B = "22222222-2222-4222-8222-222222222222";
    const release = new Map<string, () => void>();
    approve.mockImplementation(
      (id: string) =>
        new Promise((resolve) => {
          release.set(id, () => resolve({ ok: true, value: undefined as never }));
        }),
    );
    listPending.mockResolvedValue({ ok: true, value: [item(), item({ case_id: B })] });
    await renderReview();
    const aApprove = screen.getByTestId(`approve-${CASE}`) as HTMLButtonElement;
    const bApprove = screen.getByTestId(`approve-${B}`) as HTMLButtonElement;
    fireEvent.click(aApprove);
    await waitFor(() => expect(aApprove.disabled).toBe(true));
    expect(bApprove.disabled).toBe(false);
    fireEvent.click(bApprove);
    await waitFor(() => expect(approve).toHaveBeenCalledWith(B));
    expect(aApprove.disabled).toBe(true);
    expect(bApprove.disabled).toBe(true);
    release.get(B)!();
    await waitFor(() => expect(bApprove.disabled).toBe(false));
    expect(aApprove.disabled).toBe(true);
    fireEvent.click(aApprove);
    expect(approve).toHaveBeenCalledTimes(2);
    release.get(CASE)!();
    await waitFor(() => expect(aApprove.disabled).toBe(false));
  });
});

describe("BlacklistReviewPage K5：已取消（cancelled）的舊重整結果", () => {
  it("較早的重整晚回來（失敗）時被丟棄，不覆蓋較新的清單與訊息", async () => {
    const B = "22222222-2222-4222-8222-222222222222";
    let releaseStale!: () => void;
    const stale = new Promise<AdminApiErr>((resolve) => {
      releaseStale = () => resolve(apiErr("client_error", "stale-list-error-fixture", 400));
    });
    listPending
      .mockResolvedValueOnce({ ok: true, value: [item(), item({ case_id: B })] })
      .mockImplementationOnce(() => stale)
      .mockResolvedValueOnce({ ok: true, value: [] });
    await renderReview();
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() => expect(listPending).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId(`approve-${B}`));
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    releaseStale();
    await stale;
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByTestId("empty-state")).toBeTruthy();
    expect(document.body.textContent).not.toContain("stale-list-error-fixture");
  });
});

describe("BlacklistReviewPage 決策訊息", () => {
  // 實作後 it.fails 已改回 it()。重整完成後「已核准」與 409 後端原文仍在。
  it("核准後清單重整完成仍顯示已核准", async () => {
    await expectMessageSurvivesReload(
      () => fireEvent.click(screen.getByTestId(`approve-${CASE}`)),
      about(CASE, "已核准"),
    );
  });

  it("駁回 409 後清單重整完成仍顯示後端原文", async () => {
    reject.mockResolvedValue(apiErr("conflict", "backend-409-fixture", 409));
    await expectMessageSurvivesReload(
      () => fireEvent.click(screen.getByTestId(`reject-${CASE}`)),
      about(CASE, "backend-409-fixture"),
    );
  });
});

describe("BlacklistReviewPage 動作成功後重整失敗", () => {
  it("核准成功後清單重整失敗：成功訊息保留，重整錯誤另行顯示", async () => {
    listPending
      .mockResolvedValueOnce({ ok: true, value: [item()] })
      .mockResolvedValueOnce(apiErr("client_error", "list-reload-error-fixture", 400));
    await renderReview();
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() =>
      expect(screen.getByTestId("review-list-error").textContent).toBe("list-reload-error-fixture"),
    );
    expect(screen.getByTestId("review-status").textContent).toBe(about(CASE, "已核准"));
    expect(screen.getByTestId("review-list-error").getAttribute("role")).toBe("alert");
  });
});

describe("BlacklistReviewPage 訊息標明案件", () => {
  it("駁回成功標明案件；失敗字串超過 200 字截斷；5xx 用固定前端文案", async () => {
    const B = "22222222-2222-4222-8222-222222222222";
    listPending.mockResolvedValue({ ok: true, value: [item(), item({ case_id: B })] });
    await renderReview();
    fireEvent.click(screen.getByTestId(`reject-${B}`));
    await waitFor(() =>
      expect(screen.getByTestId("review-status").textContent).toBe(about(B, "已退回")),
    );
    approve.mockResolvedValueOnce(apiErr("client_error", "x".repeat(300), 422));
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() =>
      expect(screen.getByTestId("review-status").textContent).toBe(about(CASE, "x".repeat(200))),
    );
    approve.mockResolvedValueOnce(apiErr("backend_unreachable", "backend-5xx-detail-fixture", 503));
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() =>
      expect(screen.getByTestId("review-status").textContent).toBe(
        about(CASE, "後端無法連線，請稍後再試"),
      ),
    );
  });
});

describe("BlacklistReviewPage 錯誤狀態", () => {
  it("401 與未知 4xx 顯示後端訊息，不拿 demo 頂替", async () => {
    listPending.mockResolvedValue(apiErr("unauthorized", "list-401-fixture", 401));
    await renderReview();
    await waitFor(() =>
      expect(screen.getByTestId("review-list-error").textContent).toBe("list-401-fixture"),
    );
    expect(screen.queryByTestId("review-status")).toBeNull();
    expect(screen.queryByTestId("blacklist-pending-list")).toBeNull();

    cleanup();
    listPending.mockResolvedValue({ ok: true, value: [item()] });
    approve.mockResolvedValue(apiErr("client_error", "backend-429-fixture", 429));
    await renderReview();
    fireEvent.click(screen.getByTestId(`approve-${CASE}`));
    await waitFor(() =>
      expect(screen.getByTestId("review-status").textContent).toBe(
        about(CASE, "backend-429-fixture"),
      ),
    );
  });

  it("無法連線時顯示錯誤，不列出待審", async () => {
    isUnreachable.mockReturnValue(true);
    listPending.mockResolvedValue(
      apiErr("backend_unreachable", "後端無法連線，請稍後再試", 0),
    );
    await renderReview();
    expect(screen.getByTestId("backend-unreachable").textContent).toMatch(/後端無法連線/);
    expect(screen.queryByTestId("blacklist-pending-list")).toBeNull();
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });
});
