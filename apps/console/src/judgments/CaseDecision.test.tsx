import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminApiErr } from "../review/adminApi";

vi.mock("../review/reviewSource", () => ({
  reviewSource: { approve: vi.fn(), reject: vi.fn() },
}));

import { reviewSource } from "../review/reviewSource";
import { CaseDecision } from "./CaseDecision";

const approve = vi.mocked(reviewSource.approve);
const reject = vi.mocked(reviewSource.reject);
type ApproveResult = Awaited<ReturnType<typeof reviewSource.approve>>;
type RejectResult = Awaited<ReturnType<typeof reviewSource.reject>>;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function err(status: number, code: AdminApiErr["code"], message: string): AdminApiErr {
  return { ok: false, status, code, message };
}

const APPROVED = { ok: true, value: {} } as unknown as ApproveResult;
const REJECTED = { ok: true, value: undefined } as unknown as RejectResult;

function show(caseId = "case-fixture-1", timeoutMs?: number) {
  render(<CaseDecision caseId={caseId} timeoutMs={timeoutMs} />);
}

const approveBtn = () => screen.getByRole("button", { name: "核准" });
const rejectBtn = () => screen.getByRole("button", { name: "駁回" });
const dialog = () => screen.queryByRole("alertdialog");

describe("CaseDecision：只有人按下並在對話框確認後才送出", () => {
  it("渲染本身不送出；按「核准」只開確認對話框，未確認不呼叫 approve", () => {
    show();
    expect(approve).not.toHaveBeenCalled();
    expect(reject).not.toHaveBeenCalled();
    fireEvent.click(approveBtn());
    expect(dialog()).not.toBeNull();
    expect(dialog()?.textContent).toMatch(/將簽名並送往入口執行/);
    expect(approve).not.toHaveBeenCalled();
  });

  it("確認後 approve 只呼叫一次，且帶入本案 caseId；成功才顯示已核准", async () => {
    approve.mockResolvedValue(APPROVED);
    show("case-fixture-2");
    fireEvent.click(approveBtn());
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    await waitFor(() => expect(screen.getByTestId("decision-result").textContent).toMatch(/已核准/));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve).toHaveBeenCalledWith("case-fixture-2");
    expect(reject).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(approveBtn()).toHaveProperty("disabled", true);
    expect(rejectBtn()).toHaveProperty("disabled", true);
  });

  it("駁回同樣要確認；確認後 reject 只呼叫一次", async () => {
    reject.mockResolvedValue(REJECTED);
    show();
    fireEvent.click(rejectBtn());
    expect(reject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "確認駁回" }));
    await waitFor(() => expect(screen.getByTestId("decision-result").textContent).toMatch(/已駁回/));
    expect(reject).toHaveBeenCalledTimes(1);
    expect(approve).not.toHaveBeenCalled();
  });

  it("取消或 Esc 關閉對話框，不送出，焦點回到觸發按鈕", () => {
    show();
    fireEvent.click(approveBtn());
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(dialog()).toBeNull();
    fireEvent.click(rejectBtn());
    fireEvent.keyDown(dialog() as HTMLElement, { key: "Escape" });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(rejectBtn());
    expect(approve).not.toHaveBeenCalled();
    expect(reject).not.toHaveBeenCalled();
  });

  it("對話框焦點鎖定：開啟時焦點在「取消」，Tab／Shift+Tab 只在對話框內循環", () => {
    show();
    fireEvent.click(approveBtn());
    const box = dialog() as HTMLElement;
    expect(box.getAttribute("aria-modal")).toBe("true");
    const cancel = screen.getByRole("button", { name: "取消" });
    const confirm = screen.getByRole("button", { name: "確認核准" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(box, { key: "Tab" });
    expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(box, { key: "Tab" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(confirm);
    expect(approve).not.toHaveBeenCalled();
  });
});

describe("CaseDecision：送出中同案不可重送", () => {
  it("確認鍵連按兩次只送一次；送出中核准／駁回停用，無法再開對話框", async () => {
    let resolve!: (r: ApproveResult) => void;
    approve.mockReturnValue(new Promise<ApproveResult>((r) => (resolve = r)));
    show();
    fireEvent.click(approveBtn());
    const confirm = screen.getByRole("button", { name: "確認核准" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approveBtn()).toHaveProperty("disabled", true);
    expect(rejectBtn()).toHaveProperty("disabled", true);
    fireEvent.click(approveBtn());
    fireEvent.click(rejectBtn());
    expect(dialog()).toBeNull();
    expect(screen.getByTestId("decision-result").textContent).toMatch(/送出中/);
    expect(screen.getByTestId("decision-result").textContent).not.toMatch(/已核准/);
    await act(async () => resolve(APPROVED));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(reject).not.toHaveBeenCalled();
  });
});

describe("CaseDecision：409／逾時／失敗 fail-closed，可重試", () => {
  it("409 顯示「已由他人處理」類文案，不顯示已核准，按鈕恢復可重試", async () => {
    approve.mockResolvedValue(err(409, "conflict", "conflict-message-fixture"));
    show();
    fireEvent.click(approveBtn());
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/已由他人處理/);
    expect(alert.textContent).toMatch(/核准未寫入/);
    expect(screen.queryByText(/已核准/)).toBeNull();
    expect(approveBtn()).toHaveProperty("disabled", false);
    approve.mockResolvedValue(APPROVED);
    fireEvent.click(approveBtn());
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    await waitFor(() => expect(screen.getByTestId("decision-result").textContent).toMatch(/已核准/));
    expect(approve).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("逾時：不顯示已核准，顯示逾時錯誤並解除鎖定；逾時後才回來的成功也不採用", async () => {
    vi.useFakeTimers();
    let resolve!: (r: ApproveResult) => void;
    approve.mockReturnValue(new Promise<ApproveResult>((r) => (resolve = r)));
    show("case-fixture-1", 1000);
    fireEvent.click(approveBtn());
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1001);
    });
    expect(screen.getByRole("alert").textContent).toMatch(/逾時/);
    expect(screen.queryByText(/已核准/)).toBeNull();
    expect(approveBtn()).toHaveProperty("disabled", false);
    await act(async () => resolve(APPROVED));
    expect(screen.queryByText(/已核准/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/逾時/);
  });

  it("5xx／連不上顯示固定前端文案，不採用後端本文", async () => {
    reject.mockResolvedValue(err(503, "backend_unreachable", "internal secret stack"));
    show();
    fireEvent.click(rejectBtn());
    fireEvent.click(screen.getByRole("button", { name: "確認駁回" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/後端無法連線，請稍後再試/);
    expect(alert.textContent).not.toMatch(/internal secret stack/);
    expect(screen.queryByText(/已駁回/)).toBeNull();
  });

  it("其他 4xx 後端字串截斷至 200 字；回傳非預期形狀或拋錯一律當失敗", async () => {
    approve.mockResolvedValue(err(400, "bad_request", "錯".repeat(250)));
    show();
    fireEvent.click(approveBtn());
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("錯".repeat(200));
    expect(alert.textContent).not.toContain("錯".repeat(201));

    for (const bad of [undefined, { ok: "yes" }]) {
      cleanup();
      approve.mockResolvedValue(bad as unknown as ApproveResult);
      show();
      fireEvent.click(approveBtn());
      fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
      await screen.findByRole("alert");
      expect(screen.queryByText(/已核准/)).toBeNull();
    }

    cleanup();
    approve.mockRejectedValue(new Error("boom-fixture"));
    show();
    fireEvent.click(approveBtn());
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    expect((await screen.findByRole("alert")).textContent).not.toMatch(/boom-fixture/);
    expect(screen.queryByText(/已核准/)).toBeNull();
  });
});
