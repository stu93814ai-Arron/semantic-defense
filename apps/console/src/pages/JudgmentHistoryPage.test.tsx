// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { SessionUser } from "../roles";
import { useOptionalAuthUser } from "../auth";
import { fetchJudgmentHistory, type JudgmentHistoryView } from "../judgments/historyApi";
import { makeHistoryItem } from "../../test/helpers/b4Fixtures";
import { JudgmentHistoryPage } from "./JudgmentHistoryPage";

vi.mock("../auth", () => ({
  useOptionalAuthUser: vi.fn(),
}));

vi.mock("../judgments/historyApi", async () => {
  const actual = await vi.importActual<typeof import("../judgments/historyApi")>(
    "../judgments/historyApi",
  );
  return {
    ...actual,
    fetchJudgmentHistory: vi.fn(),
  };
});

const OPERATOR: SessionUser = { username: "op1", role: "operator" };
const ADMIN: SessionUser = { username: "adm1", role: "platform_admin" };
const OWNER: SessionUser = { username: "own1", role: "app_owner" };

function renderPage(user: SessionUser | null) {
  vi.mocked(useOptionalAuthUser).mockReturnValue(user);
  return render(
    <MemoryRouter initialEntries={["/judgments/history"]}>
      <JudgmentHistoryPage />
    </MemoryRouter>,
  );
}

function sampleItems() {
  return [
    makeHistoryItem({
      case_id: "01944c50-0001-7000-8000-000000000001",
      ip: "198.51.100.11/32",
      outcome: "approved",
      advice_status: "ok",
      intent_class: "port_scan",
      model_score: 0.91,
      explanation: ["<img src=x onerror=alert(1)> 多埠掃描特徵明顯", "連續探測非標準管理埠位。"],
    }),
    makeHistoryItem({
      case_id: "01944c50-0002-7000-8000-000000000002",
      ip: "203.0.113.22/32",
      outcome: "rejected",
      advice_status: "timeout",
      intent_class: undefined,
      model_score: undefined,
      explanation: undefined,
    }),
    makeHistoryItem({
      case_id: "01944c50-0003-7000-8000-000000000003",
      ip: "2001:db8::cafe/128",
      outcome: "expired",
      advice_status: "invalid",
      intent_class: undefined,
      model_score: undefined,
      explanation: undefined,
    }),
    makeHistoryItem({
      case_id: "01944c50-0004-7000-8000-000000000004",
      ip: "192.0.2.44/32",
      outcome: "auto_listed",
      advice_status: "not_ready",
      intent_class: undefined,
      model_score: undefined,
      explanation: undefined,
    }),
  ];
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("JudgmentHistoryPage 角色守門", () => {
  it.each([
    ["未登入", null, "未登入"],
    ["app_owner", OWNER, "權限不足"],
  ])("非值勤角色（%s）絕不呼叫 fetchJudgmentHistory", (_label, user, expectedText) => {
    renderPage(user);
    expect(fetchJudgmentHistory).not.toHaveBeenCalled();
    const err = screen.getByTestId("history-auth-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toContain(expectedText);
  });

  it("platform_admin 會載入判斷紀錄", async () => {
    vi.mocked(fetchJudgmentHistory).mockResolvedValue({ kind: "ready", items: [] });
    renderPage(ADMIN);
    await waitFor(() => expect(fetchJudgmentHistory).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("history-auth-error")).toBeNull();
  });
});

describe("JudgmentHistoryPage 表格欄寬與標籤", () => {
  it("渲染 7 欄 colgroup、四種 outcome 與非 ok advice_status 標籤", async () => {
    vi.mocked(fetchJudgmentHistory).mockResolvedValue({ kind: "ready", items: sampleItems() });
    renderPage(OPERATOR);
    const table = await screen.findByTestId("judgment-history-table");
    const cols = [...table.querySelectorAll("colgroup col")].map((c) => (c as HTMLElement).style.width);
    expect(cols).toEqual(["144px", "128px", "160px", "104px", "", "64px", "104px"]);

    expect(screen.getByTestId("outcome-01944c50-0001-7000-8000-000000000001").textContent).toBe("已核准");
    expect(screen.getByTestId("outcome-01944c50-0001-7000-8000-000000000001").getAttribute("data-tone")).toBe("success");
    expect(screen.getByTestId("outcome-01944c50-0002-7000-8000-000000000002").textContent).toBe("已駁回");
    expect(screen.getByTestId("outcome-01944c50-0002-7000-8000-000000000002").getAttribute("data-tone")).toBe("danger");
    expect(screen.getByTestId("outcome-01944c50-0003-7000-8000-000000000003").textContent).toBe("已到期");
    expect(screen.getByTestId("outcome-01944c50-0003-7000-8000-000000000003").getAttribute("data-tone")).toBe("neutral");
    expect(screen.getByTestId("outcome-01944c50-0004-7000-8000-000000000004").textContent).toBe("自動上榜");
    expect(screen.getByTestId("outcome-01944c50-0004-7000-8000-000000000004").getAttribute("data-tone")).toBe("info");

    expect(screen.queryByTestId("advice-status-01944c50-0001-7000-8000-000000000001")).toBeNull();
    expect(screen.getByTestId("advice-status-01944c50-0002-7000-8000-000000000002").textContent).toBe("AI 逾時");
    expect(screen.getByTestId("advice-status-01944c50-0003-7000-8000-000000000003").textContent).toBe("AI 回應異常");
    expect(screen.getByTestId("advice-status-01944c50-0004-7000-8000-000000000004").textContent).toBe("AI 尚未產生建議");
  });

  it("純文字理由無 title、雙分數並列、台北時間與查看詳情連結正確", async () => {
    vi.mocked(fetchJudgmentHistory).mockResolvedValue({ kind: "ready", items: sampleItems() });
    renderPage(OPERATOR);
    const table = await screen.findByTestId("judgment-history-table");

    const reasonTd = screen.getByTestId("ai-reason-01944c50-0001-7000-8000-000000000001");
    expect(reasonTd.querySelector("img")).toBeNull();
    expect(reasonTd.getAttribute("title")).toBeNull();
    expect(reasonTd.querySelector("[title]")).toBeNull();
    expect(reasonTd.textContent).toContain("<img src=x onerror=alert(1)>");

    expect(screen.getByTestId("rule-score-01944c50-0001-7000-8000-000000000001").textContent).toContain("0.87");
    expect(screen.getByTestId("model-score-01944c50-0001-7000-8000-000000000001").textContent).toContain("0.91");

    const detailLinks = screen.getAllByRole("link", { name: "查看詳情" });
    expect(detailLinks).toHaveLength(4);
    expect(detailLinks[0]?.getAttribute("href")).toBe("/judgments/01944c50-0001-7000-8000-000000000001");
    expect(detailLinks[0]?.className).toContain("btn-neutral-outline");
    expect(detailLinks[0]?.className).toContain("nowrap");
    expect(table.textContent).toContain("2026-12-25 18:30");
  });

  it("無 AI 欄位且 advice_status 缺席時回退顯示「AI 尚未啟用」", async () => {
    const bare = makeHistoryItem({
      case_id: "01944c50-0009-7000-8000-000000000009",
      advice_status: undefined,
      intent_class: undefined,
      model_score: undefined,
      explanation: undefined,
    });
    vi.mocked(fetchJudgmentHistory).mockResolvedValue({ kind: "ready", items: [bare] });
    renderPage(OPERATOR);
    await screen.findByTestId("judgment-history-table");
    expect(screen.getByTestId("ai-reason-01944c50-0009-7000-8000-000000000009").textContent).toBe("AI 尚未啟用");
  });
});

describe("JudgmentHistoryPage 空態、錯誤態與卸載防護", () => {
  it("空資料保留卡片內「尚無判斷紀錄」", async () => {
    vi.mocked(fetchJudgmentHistory).mockResolvedValue({ kind: "ready", items: [] });
    renderPage(OPERATOR);
    const empty = await screen.findByTestId("empty-state");
    expect(empty.textContent).toContain("尚無判斷紀錄");
    expect(screen.queryByTestId("judgment-history-table")).toBeNull();
  });

  it("載入失敗採 fail-closed 錯誤卡片、不顯示偽造空表，點擊重試可重新載入", async () => {
    vi.mocked(fetchJudgmentHistory)
      .mockResolvedValueOnce({ kind: "fail", text: "回應格式不符契約" })
      .mockResolvedValueOnce({ kind: "ready", items: [] });

    renderPage(OPERATOR);
    const err = await screen.findByTestId("history-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toContain("回應格式不符契約");
    expect(screen.queryByTestId("empty-state")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    expect(fetchJudgmentHistory).toHaveBeenCalledTimes(2);
  });

  it("fetchJudgmentHistory 拋錯時 fail-closed 顯示固定錯誤", async () => {
    vi.mocked(fetchJudgmentHistory).mockRejectedValueOnce(new Error("boom"));
    renderPage(OPERATOR);
    const err = await screen.findByTestId("history-error");
    expect(err.textContent).toContain("無法載入判斷紀錄");
  });

  it("已取消的舊請求晚到 resolve 不覆蓋新狀態（cancelled 競態防護）", async () => {
    let resolveStale!: (v: JudgmentHistoryView) => void;
    vi.mocked(fetchJudgmentHistory)
      .mockReturnValueOnce(
        new Promise<JudgmentHistoryView>((r) => {
          resolveStale = r;
        }),
      )
      .mockResolvedValueOnce({ kind: "ready", items: [] });

    vi.mocked(useOptionalAuthUser).mockReturnValue(OPERATOR);
    const view = render(
      <MemoryRouter initialEntries={["/judgments/history"]}>
        <JudgmentHistoryPage />
      </MemoryRouter>,
    );
    vi.mocked(useOptionalAuthUser).mockReturnValue(OWNER);
    view.rerender(
      <MemoryRouter initialEntries={["/judgments/history"]}>
        <JudgmentHistoryPage />
      </MemoryRouter>,
    );
    vi.mocked(useOptionalAuthUser).mockReturnValue(OPERATOR);
    view.rerender(
      <MemoryRouter initialEntries={["/judgments/history"]}>
        <JudgmentHistoryPage />
      </MemoryRouter>,
    );
    await screen.findByTestId("empty-state");
    resolveStale({ kind: "fail", text: "過期錯誤不應覆寫" });
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    expect(screen.queryByTestId("history-error")).toBeNull();
  });
});
