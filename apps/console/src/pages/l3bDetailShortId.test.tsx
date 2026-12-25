import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("../api", () => ({
  apiGet: vi.fn(),
}));
vi.mock("../review/reviewSource", () => ({
  reviewSource: {
    approve: vi.fn(),
    reject: vi.fn(),
  },
}));

import { apiGet } from "../api";
import { reviewSource } from "../review/reviewSource";
import { JudgmentDetailPage } from "./JudgmentDetailPage";
import { AiCaseChat } from "../judgments/AiCaseChat";
import { CaseDecision } from "../judgments/CaseDecision";
import { responseFixture } from "../judgments/caseAdvice.fixture";
import { AUDIT_OK, adviceFixture, askChat, memoryChatStore } from "../../test/helpers/chatHarness";

const mockedGet = vi.mocked(apiGet);
const mockedApprove = vi.mocked(reviewSource.approve);

const UUID = "33333333-3333-4333-8333-333333333333";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function renderDetail(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/judgments/:caseId" element={<JudgmentDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("L3b：詳情麵包屑、聊天帶入提示、決定結果縮寫與 AI 回覆不動", () => {
  it("詳情麵包屑將 UUID 縮成前 8 碼＋…並附複製鈕（寫入完整 UUID、role=status 顯示已複製、無 title）", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mockedGet.mockResolvedValue({ status: 200, data: responseFixture({ case_id: UUID }) });

    renderDetail(`/judgments/${UUID}`);
    await waitFor(() => expect(document.querySelector(".eyebrow")?.textContent).toBe("封鎖 / 待審佇列 / 33333333…"));

    const eyebrow = document.querySelector(".eyebrow") as HTMLElement;
    expect(eyebrow.textContent).not.toContain(UUID);
    expect(eyebrow.querySelector('[aria-hidden="true"]')?.textContent).toBe("…");
    expect(eyebrow.querySelector("[title]")).toBeNull();

    vi.useFakeTimers();
    const copyBtn = screen.getByRole("button", { name: "複製完整案件編號" });
    await act(async () => {
      fireEvent.click(copyBtn);
    });
    expect(writeText).toHaveBeenCalledWith(UUID);
    expect(within(eyebrow).getByRole("status").textContent).toBe("已複製");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(within(eyebrow).queryByRole("status")).toBeNull();
  });

  it("非 UUID 詳情麵包屑原樣顯示且仍提供複製鈕；不合法編號不洩漏且無複製鈕", async () => {
    mockedGet.mockResolvedValue({ status: 404, data: null, error: "case_not_found" });
    renderDetail("/judgments/case-fixture-1");
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    expect(document.querySelector(".eyebrow")?.textContent).toBe("待判斷 / case-fixture-1");
    expect(screen.getByRole("button", { name: "複製完整案件編號" })).toBeTruthy();

    cleanup();
    vi.clearAllMocks();
    renderDetail("/judgments/..%2Fsecret");
    await screen.findByTestId("empty-state");
    expect(document.querySelector(".eyebrow")?.textContent).toBe("待判斷");
    expect(screen.queryByRole("button", { name: "複製完整案件編號" })).toBeNull();
  });

});

describe("L3b：聊天帶入提示、決定結果縮寫與 AI 回覆不動", () => {
  it("AiCaseChat 帶入提示縮寫為前 8 碼＋…且無複製鈕，但 AI 回覆第一行保留完整 UUID 不動", async () => {
    const advice = adviceFixture();
    const store = memoryChatStore("alice", new Map());
    const audit = vi.fn().mockResolvedValue(AUDIT_OK);
    render(<AiCaseChat caseId={UUID} advice={advice} store={store} audit={audit} />);

    const note = document.querySelector(".case-chat__note") as HTMLElement;
    expect(note.textContent).toContain("已帶入案件 33333333…。");
    expect(note.textContent).not.toContain(UUID);
    expect(screen.queryByRole("button", { name: "複製完整案件編號" })).toBeNull();

    askChat("摘要");
    const aiMsg = await screen.findByTestId("chat-msg-ai");
    expect(aiMsg.textContent).toContain(`案件 ${UUID}：規則分數 ${advice.ruleScore}。`);
  });

  it("CaseDecision 決定結果將 UUID 縮寫為前 8 碼＋…且無複製鈕", async () => {
    mockedApprove.mockResolvedValue({
      ok: true,
      value: {
        entry_id: UUID,
        ip: "203.0.113.18",
        source: "manual",
        confidence: 0.85,
        case_id: UUID,
        created_at: "2026-12-10T03:00:00Z",
        expires_at: "2026-12-11T03:00:00Z",
        approved_by: "op1",
        approved_at: "2026-12-10T03:05:00Z",
        revoked_at: null,
      },
    });
    render(<CaseDecision caseId={UUID} />);
    fireEvent.click(screen.getByRole("button", { name: "核准" }));
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    await waitFor(() =>
      expect(screen.getByTestId("decision-result").textContent).toBe("案件 33333333…：已核准（由人員確認送出）"),
    );
    expect(screen.getByTestId("decision-result").textContent).not.toContain(UUID);
    expect(screen.queryByRole("button", { name: "複製完整案件編號" })).toBeNull();
  });
});
