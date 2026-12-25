import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { titleFor } from "../roles";
import { isJudgmentCaseId } from "../routing/safeSegment";
import { MODEL_FIXTURE, nonOkFixture, responseFixture } from "../judgments/caseAdvice.fixture";
import { JudgmentDetailPage } from "./JudgmentDetailPage";

vi.mock("../api", () => ({
  apiGet: vi.fn(),
}));

vi.mock("../review/reviewSource", () => ({
  reviewSource: { approve: vi.fn(), reject: vi.fn() },
}));

import { apiGet } from "../api";
import { reviewSource } from "../review/reviewSource";

const mockedGet = vi.mocked(apiGet);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear(); // 總召 12/8 00:10 裁示：只修隔離
});

function renderPage(path = "/judgments/case-fixture-1"): void {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/judgments/:caseId" element={<JudgmentDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function stub(status: number, error?: string): void {
  mockedGet.mockResolvedValue({ status, data: null, error });
}

describe("JudgmentDetailPage 標題與查詢", () => {
  it("h1 使用 titleFor(\"/judgments/:id\")，並以編碼後路徑查詢合法 caseId", async () => {
    const caseId = "case-fixture-1";
    stub(404, "查無案件");
    renderPage(`/judgments/${caseId}`);
    expect(screen.getByRole("heading", { level: 1, name: titleFor("/judgments/:id") })).toBeTruthy();
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    expect(mockedGet).toHaveBeenCalledWith(`/api/cases/${encodeURIComponent(caseId)}/advice`);
  });

  it("404 顯示尚無此案件資料空狀態", async () => {
    stub(404, "查無案件");
    renderPage();
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    expect(screen.getByTestId("empty-state").textContent).toMatch(/尚無此案件資料/);
    expect(screen.getByTestId("empty-state").textContent).toMatch(/尚無|沒有|尚不|暫無/);
  });
});


describe("JudgmentDetailPage 案件編號驗證", () => {
  it("不合法或超長 caseId 不發請求、顯示空狀態，且不把原文寫入眉題", async () => {
    const cases = ["case/id?x=1", "a".repeat(65), "case id", "../etc", "id<script>"];
    for (const caseId of cases) {
      cleanup();
      vi.clearAllMocks();
      stub(404, "查無案件");
      renderPage(`/judgments/${encodeURIComponent(caseId)}`);
      await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
      expect(screen.getByTestId("empty-state").textContent).toMatch(/尚無此案件資料/);
      expect(mockedGet).not.toHaveBeenCalled();
      const page = (document.querySelector("main.case-detail") as HTMLElement | null)?.textContent ?? "";
      expect(page).toMatch(/^\s*待判斷/);
      expect(page).not.toContain(caseId);
      expect(page).not.toMatch(/待判斷 \/ /);
    }
  });

  it("isJudgmentCaseId 拒收「.」「..」「.x」，合法編號仍通過", () => {
    expect(isJudgmentCaseId(".")).toBe(false);
    expect(isJudgmentCaseId("..")).toBe(false);
    expect(isJudgmentCaseId(".x")).toBe(false);
    expect(isJudgmentCaseId("case-fixture-1")).toBe(true);
    expect(isJudgmentCaseId("a")).toBe(true);
  });

  it("「.」「..」「.x」不發請求、顯示尚無此案件資料，且不把原文寫入頁面", async () => {
    for (const caseId of [".", "..", ".x"]) {
      cleanup();
      vi.clearAllMocks();
      stub(404, "查無案件");
      renderPage(`/judgments/${encodeURIComponent(caseId)}`);
      await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
      expect(screen.getByTestId("empty-state").textContent).toMatch(/尚無此案件資料/);
      expect(mockedGet).not.toHaveBeenCalled();
      const page = (document.querySelector("main.case-detail") as HTMLElement | null)?.textContent ?? "";
      expect(page).toMatch(/^\s*待判斷/);
      expect(page).not.toContain(caseId);
      expect(page).not.toMatch(/待判斷 \/ /);
    }
  });

  it("case-fixture-1 與 64 字安全字元為合法，會發查詢並可出現在眉題", async () => {
    stub(404, "查無案件");
    renderPage("/judgments/case-fixture-1");
    await waitFor(() => expect(mockedGet).toHaveBeenCalledTimes(1));
    expect(mockedGet).toHaveBeenCalledWith("/api/cases/case-fixture-1/advice");
    expect((document.querySelector("main.case-detail") as HTMLElement).textContent).toMatch(/待判斷 \/ case-fixture-1/);

    cleanup();
    vi.clearAllMocks();
    const allowed = `${"a".repeat(60)}_.:-`;
    expect(allowed).toHaveLength(64);
    stub(404, "查無案件");
    renderPage(`/judgments/${encodeURIComponent(allowed)}`);
    await waitFor(() => expect(mockedGet).toHaveBeenCalledTimes(1));
    expect(mockedGet).toHaveBeenCalledWith(`/api/cases/${encodeURIComponent(allowed)}/advice`);
    const page = (document.querySelector("main.case-detail") as HTMLElement | null)?.textContent ?? "";
    expect(page).toContain(`待判斷 / ${allowed}`);
  });
});

describe("JudgmentDetailPage 錯誤處理", () => {
  it("401 顯示未登入，不顯示空狀態或連線錯誤", async () => {
    stub(401);
    renderPage();
    await waitFor(() => expect(screen.getByText("未登入")).toBeTruthy());
    expect(screen.queryByTestId("empty-state")).toBeNull();
    expect(screen.queryByText("後端無法連線，請稍後再試")).toBeNull();
  });

  it("403 顯示權限不足，不顯示空狀態或連線錯誤", async () => {
    stub(403);
    renderPage();
    await waitFor(() => expect(screen.getByText("權限不足")).toBeTruthy());
    expect(screen.queryByTestId("empty-state")).toBeNull();
    expect(screen.queryByText("後端無法連線，請稍後再試")).toBeNull();
  });

  it("5xx 與連線失敗顯示固定前端文案，不採用後端本文", async () => {
    stub(500, "internal secret stack");
    renderPage();
    await waitFor(() => expect(screen.getByText("後端無法連線，請稍後再試")).toBeTruthy());
    expect(screen.queryByText("internal secret stack")).toBeNull();
    expect(screen.queryByTestId("empty-state")).toBeNull();

    cleanup();
    mockedGet.mockRejectedValueOnce(new Error("network"));
    renderPage();
    await waitFor(() => expect(screen.getByText("後端無法連線，請稍後再試")).toBeTruthy());
  });

  it("400／409／429 的後端字串訊息截斷至約 200 字", async () => {
    const long = "錯".repeat(250);
    for (const status of [400, 409, 429]) {
      cleanup();
      stub(status, long);
      renderPage();
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("錯".repeat(200)));
      expect(screen.getByRole("alert").textContent?.length).toBe(200);
      expect(screen.queryByTestId("empty-state")).toBeNull();
    }
  });

  it("非字串後端訊息改用固定後備文案，不顯示物件內容", async () => {
    mockedGet.mockResolvedValue({
      status: 400,
      data: null,
      error: { code: "bad" } as unknown as string,
    });
    renderPage();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("請求失敗"));
    expect(screen.queryByText(/object|bad/i)).toBeNull();
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });
});

describe("JudgmentDetailPage 版面占位", () => {
  it("連線事實欄位皆為尚未接線，AI 僅顯示尚未啟用，不含示範數字或產品宣稱", async () => {
    stub(404, "查無案件");
    renderPage();
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    const facts = screen.getByTestId("case-facts").textContent ?? "";
    for (const label of ["來源", "目的端", "時間窗", "連線數", "間隔", "上傳／下載", "目的變化"]) {
      expect(facts).toContain(label);
    }
    expect(facts).toMatch(/尚未接線/);
    expect(screen.getByTestId("case-ai").textContent).toMatch(/AI 尚未啟用/);
    const page = (document.querySelector("main.case-detail") as HTMLElement | null)?.textContent ?? "";
    expect(page).toMatch(/待判斷 \/ case-fixture-1/);
    expect(page).not.toMatch(/只接收鏡像流量|以 AI 偵測|所有操作|不解密|C-2416|短時間輪換|Llama|0\.87|示範資料/);
    expect(screen.queryByRole("button", { name: /核准|駁回/ })).toBeNull();
  });

  it("2xx 仍不解析未知欄位，維持尚未接線與 AI 尚未啟用", async () => {
    mockedGet.mockResolvedValue({
      status: 200,
      data: { title: "短時間輪換手法試探", confidence: 0.87 },
    });
    renderPage("/judgments/abc");
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    expect(screen.queryByTestId("empty-state")).toBeNull();
    expect(screen.getByTestId("case-facts").textContent).toMatch(/尚未接線/);
    expect(screen.getByTestId("case-ai").textContent).toMatch(/AI 尚未啟用/);
    const page = (document.querySelector("main.case-detail") as HTMLElement | null)?.textContent ?? "";
    expect(page).not.toContain("短時間輪換手法試探");
    expect(page).not.toContain("0.87");
  });
});

function settledMainHtml(): string {
  const main = document.querySelector("main.case-detail") as HTMLElement | null;
  if (!main) throw new Error("missing main.case-detail");
  const clone = main.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-testid="empty-state"]').forEach((el) => el.remove());
  return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
}

function mainChildFingerprint(): string[] {
  const main = document.querySelector("main.case-detail") as HTMLElement | null;
  if (!main) throw new Error("missing main.case-detail");
  return Array.from(main.children)
    .filter((el) => el.getAttribute("data-testid") !== "empty-state")
    .map((el) => `${el.tagName}:${el.className}`);
}

describe("JudgmentDetailPage 2xx 不顯示判決或狀態", () => {
  it("2xx 不渲染 StatusBanner，無 alert／status，頭卡與 404 除去空狀態後完全相同", async () => {
    const path = "/judgments/abc";

    stub(404, "查無案件");
    renderPage(path);
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    const emptyText = settledMainHtml();
    const emptyFingerprint = mainChildFingerprint();

    cleanup();
    vi.clearAllMocks();
    mockedGet.mockResolvedValue({
      status: 200,
      data: {
        verdict: "block",
        status: "pending",
        decision: "核准",
        state: "待審",
        confidence: 0.87,
        label: "已判定：惡意",
      },
    });
    renderPage(path);
    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalled();
      expect(screen.queryByText("載入中…")).toBeNull();
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByTestId("empty-state")).toBeNull();
    expect(screen.queryByText("載入中…")).toBeNull();
    // StatusBanner 對 2xx 必須不渲染任何節點：main 子節點只剩眉題、標題與內容列
    expect(mainChildFingerprint()).toEqual(["P:eyebrow", "H1:", "DIV:case-detail__row"]);
    expect(mainChildFingerprint()).toEqual(emptyFingerprint);
    expect(settledMainHtml()).toBe(emptyText);
  });
});

function stubAdvice(raw: unknown = responseFixture()): void {
  mockedGet.mockResolvedValue({ status: 200, data: raw });
}

const pageText = () => (document.querySelector("main.case-detail") as HTMLElement).textContent ?? "";

async function renderAdvice(raw: unknown = responseFixture(), path = "/judgments/case-fixture-1"): Promise<HTMLElement> {
  stubAdvice(raw);
  renderPage(path);
  const ai = await screen.findByTestId("case-ai");
  await waitFor(() => expect(ai.getAttribute("data-state")).not.toBe("placeholder"));
  return ai;
}

describe("JudgmentDetailPage F1 規則分數與模型建議（O2，僅建議）", () => {
  it("規則分數與模型分數並列、不合併；顯示意圖分類、建議、說明與「僅為建議」", async () => {
    const ai = await renderAdvice();
    expect(ai.getAttribute("data-state")).toBe("ready");
    const rule = screen.getByTestId("score-rule");
    const model = screen.getByTestId("score-model");
    expect(rule.textContent).toContain("規則分數");
    expect(rule.textContent).toContain("0.87");
    expect(model.textContent).toContain("模型分數");
    expect(model.textContent).toContain("0.64");
    expect(rule.parentElement).toBe(model.parentElement);
    expect(pageText()).not.toMatch(/信心/);
    expect(screen.getByTestId("advice-intent").textContent).toBe("連接埠掃描");
    expect(screen.getByTestId("advice-recommend").textContent).toMatch(/建議列入待審/);
    expect(screen.getByTestId("advice-recommend").textContent).toMatch(/12 小時/);
    expect(screen.getAllByTestId("advice-reason").map((e) => e.textContent)).toEqual([
      "explanation-one-fixture",
      "explanation-two-fixture",
    ]);
    expect(screen.getByTestId("advice-note").textContent).toMatch(/僅為建議/);
  });

  it("任何狀態都不出現「AI 自動」字樣", async () => {
    for (const raw of [responseFixture(), nonOkFixture("timeout"), nonOkFixture("invalid"), nonOkFixture("unavailable")]) {
      cleanup();
      await renderAdvice(raw);
      expect(document.body.textContent).not.toMatch(/AI 自動/);
    }
  });

  it("model.kind 非 fake 時不標示「假模型」", async () => {
    await renderAdvice(responseFixture({}, { model: { ...MODEL_FIXTURE, kind: "local" } }));
    expect(screen.queryByTestId("fake-model-banner")).toBeNull();
    expect(screen.queryByTestId("fake-model-badge")).toBeNull();
    expect(pageText()).not.toMatch(/假模型/);
    expect((document.querySelector("main.case-detail") as HTMLElement).getAttribute("data-model-kind")).toBe("local");
  });

  it.each(["timeout", "invalid", "unavailable"] as const)("狀態 %s：只顯示規則分數與「尚無結果」，不顯示模型內容", async (status) => {
    const ai = await renderAdvice(nonOkFixture(status));
    expect(ai.getAttribute("data-state")).toBe("no-result");
    expect(screen.getByTestId("score-rule").textContent).toContain("0.87");
    expect(screen.queryByTestId("score-model")).toBeNull();
    expect(screen.queryByTestId("advice-intent")).toBeNull();
    expect(screen.queryByTestId("advice-recommend")).toBeNull();
    expect(screen.queryByTestId("advice-reason")).toBeNull();
    expect(ai.textContent).toMatch(/尚無結果/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("模型輸出畸形（例如分數越界）整份作廢，只顯示規則分數", async () => {
    const ai = await renderAdvice(responseFixture({}, {}, { model_score: 3 }));
    expect(ai.getAttribute("data-state")).toBe("no-result");
    expect(screen.queryByTestId("score-model")).toBeNull();
    expect(screen.getByTestId("score-rule").textContent).toContain("0.87");
  });

});

describe("JudgmentDetailPage F1 建議內容、占位與只有建議權", () => {
  it("建議列入為 false：顯示不建議、不顯示期限；說明為 null 不渲染說明；前端不推導（高分也一樣）", async () => {
    await renderAdvice(responseFixture({}, {}, { recommend_list: false, suggested_ttl_hours: null, explanation: null, model_score: 0.99 }));
    expect(screen.getByTestId("advice-recommend").textContent).toMatch(/不建議列入待審/);
    expect(screen.getByTestId("advice-recommend").textContent).not.toMatch(/小時/);
    expect(screen.queryByTestId("advice-reason")).toBeNull();
    expect(screen.getByTestId("score-model").textContent).toContain("0.99");
  });

  it("麵包屑依設計稿為「封鎖 / 待審佇列 / 案件編號」，網址與查詢路徑不變", async () => {
    await renderAdvice();
    expect(document.querySelector(".eyebrow")?.textContent).toBe("封鎖 / 待審佇列 / case-fixture-1");
    expect(mockedGet).toHaveBeenCalledWith("/api/cases/case-fixture-1/advice");
  });

  it("沒有規則分數（未知欄位）維持占位：尚未接線、AI 尚未啟用", async () => {
    stubAdvice({ advice: { status: "ok" } });
    renderPage();
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("載入中…")).toBeNull());
    expect(screen.getByTestId("case-ai").getAttribute("data-state")).toBe("placeholder");
    expect(screen.getByTestId("case-ai").textContent).toMatch(/AI 尚未啟用/);
    expect(screen.queryByTestId("fake-model-banner")).toBeNull();
  });

  it("後端文字以純文字呈現（含 HTML 字串不產生元素）", async () => {
    await renderAdvice(responseFixture({}, {}, { explanation: ["<b>x</b>"] }));
    expect(screen.getByTestId("advice-reason").textContent).toBe("<b>x</b>");
    expect(screen.getByTestId("advice-reason").querySelector("*")).toBeNull();
  });

  it("只有建議權：載入頁面不送核准、駁回或任何寫入請求；唯一的操作按鈕是人員核准／駁回，且未開確認對話框", async () => {
    await renderAdvice();
    // ../api 被完整 mock，只匯出 apiGet；頁面不會碰到真實 fetch，先前對 globalThis.fetch 的 spy 是空轉。
    expect(mockedGet).toHaveBeenCalled();
    expect(mockedGet.mock.calls.every((c) => c.length === 1 && String(c[0]).startsWith("/api/cases/") && String(c[0]).endsWith("/advice"))).toBe(true);
    expect(vi.mocked(reviewSource.approve)).not.toHaveBeenCalled();
    expect(vi.mocked(reviewSource.reject)).not.toHaveBeenCalled();
    // 總召 12/2 13:53 裁示：F2 起改為只有人員核准／駁回兩顆按鈕（原期望：頁面沒有任何按鈕）。
    // 總召 12/2 19:20 裁示（方案 1）：此期望改為只看 case-decision 區域，該區仍必須恰好是「核准」「駁回」。
    const decision = screen.getByTestId("case-decision");
    expect(within(decision).getAllByRole("button").map((b) => b.textContent)).toEqual(["核准", "駁回"]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // 同裁示新增：聊天面板恰好一顆「送出」；按送出不呼叫核准／駁回、不開確認對話框。
    const chat = screen.getByTestId("case-chat");
    expect(within(chat).getAllByRole("button").map((b) => b.textContent)).toEqual(["送出"]);
    fireEvent.click(within(chat).getByRole("button", { name: "送出" }));
    expect(vi.mocked(reviewSource.approve)).not.toHaveBeenCalled();
    expect(vi.mocked(reviewSource.reject)).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("JudgmentDetailPage 逾時與衝突：fail-closed，只顯示錯誤並可重試", () => {
  it.each([
    [503, "unused-body-fixture", "後端無法連線，請稍後再試"],
    [409, "conflict-message-fixture", "conflict-message-fixture"],
  ])("%s：顯示錯誤、不採取任何動作；按「重試」重新查詢並可恢復", async (status, body, shown) => {
    stub(status, body);
    renderPage();
    expect((await screen.findByRole("alert")).textContent).toBe(shown);
    expect(screen.getByTestId("case-ai").getAttribute("data-state")).toBe("placeholder");
    expect(vi.mocked(reviewSource.approve)).not.toHaveBeenCalled();
    expect(vi.mocked(reviewSource.reject)).not.toHaveBeenCalled();
    stubAdvice();
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(screen.getByTestId("case-ai").getAttribute("data-state")).toBe("ready"));
    expect(mockedGet).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
  });

  it("連線中斷（reject）同樣可重試；401／403／404 不提供重試", async () => {
    mockedGet.mockRejectedValueOnce(new Error("network"));
    renderPage();
    expect(await screen.findByRole("button", { name: "重試" })).toBeTruthy();
    for (const status of [401, 403, 404]) {
      cleanup();
      stub(status);
      renderPage();
      await waitFor(() => expect(screen.queryByText("載入中…")).toBeNull());
      expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
    }
  });
});

function cssRule(css: string, re: RegExp, label: string): string {
  const m = css.match(re);
  if (!m) throw new Error(`missing CSS rule for ${label}`);
  return m[0];
}

function isConcealed(el: HTMLElement): boolean {
  return Boolean(
    el.hidden ||
      el.getAttribute("hidden") !== null ||
      el.getAttribute("aria-hidden") === "true" ||
      el.closest("[hidden]") ||
      el.closest('[aria-hidden="true"]') ||
      el.style.display === "none" ||
      el.style.visibility === "hidden",
  );
}

describe("JudgmentDetailPage 假模型標示不可隱藏（F1 審查 B1）", () => {
  it("kind=fake 且 status=ok：橫幅與徽章可見、無 hidden／aria-hidden、無關閉按鈕", async () => {
    await renderAdvice(responseFixture());
    const main = document.querySelector("main.case-detail") as HTMLElement;
    expect(main.getAttribute("data-model-kind")).toBe("fake");
    const banner = screen.getByTestId("fake-model-banner");
    const badge = screen.getByTestId("fake-model-badge");
    expect(banner.getAttribute("role")).toBe("status");
    expect(banner.textContent).toMatch(/假模型/);
    expect(badge.textContent).toMatch(/假模型/);
    expect(main.contains(banner)).toBe(true);
    expect(screen.getByTestId("case-ai").contains(banner)).toBe(false);
    expect(screen.getByTestId("case-ai").contains(badge)).toBe(true);
    expect(isConcealed(banner)).toBe(false);
    expect(isConcealed(badge)).toBe(false);
    expect(banner.querySelector("button")).toBeNull();
    expect(badge.querySelector("button")).toBeNull();
  });

  it.each(["timeout", "invalid", "unavailable"] as const)(
    "契約失敗狀態 %s 的 model 為 null，不顯示假模型橫幅與徽章",
    async (status) => {
      await renderAdvice(nonOkFixture(status));
      expect(screen.queryByTestId("fake-model-banner")).toBeNull();
      expect(screen.queryByTestId("fake-model-badge")).toBeNull();
    },
  );

  it("output 畸形作廢時，合法 kind=fake 仍顯示橫幅與徽章", async () => {
    await renderAdvice(responseFixture({}, {}, { model_score: 3 }));
    expect(screen.getByTestId("fake-model-banner").textContent).toMatch(/假模型/);
    expect(screen.getByTestId("fake-model-badge").textContent).toMatch(/假模型/);
    expect(screen.getByTestId("case-ai").getAttribute("data-state")).toBe("no-result");
  });

  it("base.css 的 .banner-fake／.badge-fake 不含隱藏規則", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles/base.css"), "utf8");
    const hide = /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0|font-size\s*:\s*0|\bclip\b|position\s*:\s*absolute/;
    expect(cssRule(css, /\.banner-fake\s*\{[^}]*\}/, ".banner-fake")).not.toMatch(hide);
    expect(cssRule(css, /\.badge-fake\s*\{[^}]*\}/, ".badge-fake")).not.toMatch(hide);
  });

  it("JudgmentDetailPage 不接受 props，無法從外部關掉標示", () => {
    expect(JudgmentDetailPage.length).toBe(0);
  });
});

describe("JudgmentDetailPage F2 人員核准／駁回（總召 12/2 13:53 裁示；建議仍只是建議）", () => {
  const approve = vi.mocked(reviewSource.approve);
  const reject = vi.mocked(reviewSource.reject);
  type ApproveResult = Awaited<ReturnType<typeof reviewSource.approve>>;
  const DISCLAIMER = /AI 不會自行封鎖或核准，需由人員確認/;

  const settle = () => new Promise((r) => setTimeout(r, 20));

  it.each([
    ["ok／建議列入、高分", responseFixture({}, {}, { model_score: 0.99 })],
    ["ok／不建議列入", responseFixture({}, {}, { recommend_list: false, suggested_ttl_hours: null })],
    ["timeout", nonOkFixture("timeout")],
    ["invalid", nonOkFixture("invalid")],
    ["unavailable", nonOkFixture("unavailable")],
  ])("%s：渲染建議不呼叫核准／駁回、不開對話框；按鈕在 AI 卡內、聲明在按鈕下方", async (_label, raw) => {
    const ai = await renderAdvice(raw);
    await settle();
    expect(approve).not.toHaveBeenCalled();
    expect(reject).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const yes = screen.getByRole("button", { name: "核准" });
    const no = screen.getByRole("button", { name: "駁回" });
    expect(ai.contains(yes) && ai.contains(no)).toBe(true);
    const note = screen.getByTestId("advice-note");
    expect(note.textContent).toMatch(/僅為建議/);
    expect(note.textContent).toMatch(DISCLAIMER);
    expect(yes.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    if (String(_label).startsWith("ok")) {
      expect(screen.getByTestId("fake-model-banner").textContent).toMatch(/假模型/);
      expect(screen.getByTestId("fake-model-badge").textContent).toMatch(/假模型/);
    } else {
      expect(screen.queryByTestId("fake-model-banner")).toBeNull();
      expect(screen.queryByTestId("fake-model-badge")).toBeNull();
    }
  });

  it("沒有可用案件（404／占位／5xx）時不出現核准／駁回", async () => {
    for (const setup of [() => stub(404, "查無案件"), () => stubAdvice({ title: "x" }), () => stub(503)]) {
      cleanup();
      setup();
      renderPage();
      await waitFor(() => expect(screen.queryByText("載入中…")).toBeNull());
      expect(screen.queryByRole("button", { name: /核准|駁回/ })).toBeNull();
    }
  });

  it("人按核准並確認後 approve 只呼叫一次（本案 caseId）；建議內容、聲明與假模型標示都不變", async () => {
    approve.mockResolvedValue({ ok: true, value: {} } as unknown as ApproveResult);
    const ai = await renderAdvice();
    const before = screen.getByTestId("advice-recommend").textContent;
    fireEvent.click(screen.getByRole("button", { name: "核准" }));
    expect(approve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    await waitFor(() => expect(screen.getByTestId("decision-result").textContent).toMatch(/已核准/));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve).toHaveBeenCalledWith("case-fixture-1");
    expect(reject).not.toHaveBeenCalled();
    expect(ai.getAttribute("data-state")).toBe("ready");
    expect(screen.getByTestId("advice-recommend").textContent).toBe(before);
    expect(screen.getByTestId("advice-note").textContent).toMatch(/僅為建議/);
    expect(screen.getByTestId("fake-model-banner")).toBeTruthy();
    expect(screen.getByTestId("fake-model-badge")).toBeTruthy();
    expect((document.querySelector("main.case-detail") as HTMLElement).getAttribute("data-model-kind")).toBe("fake");
  });

  it("409：顯示已由他人處理、不顯示已核准；聲明與假模型標示仍在", async () => {
    approve.mockResolvedValue({ ok: false, status: 409, code: "conflict", message: "conflict-message-fixture" });
    await renderAdvice();
    fireEvent.click(screen.getByRole("button", { name: "核准" }));
    fireEvent.click(screen.getByRole("button", { name: "確認核准" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/已由他人處理/);
    expect(pageText()).not.toMatch(/已核准/);
    expect(screen.getByTestId("advice-note").textContent).toMatch(DISCLAIMER);
    expect(screen.getByTestId("fake-model-banner")).toBeTruthy();
    expect(screen.getByRole("button", { name: "核准" })).toHaveProperty("disabled", false);
  });
});

describe("JudgmentDetailPage W1c：契約路由與 404 區分（總召裁示 2026-12-14 13:31 Q2／Q3）", () => {
  it("查詢改打 /api/cases/:caseId/advice", async () => {
    stub(404, "case_not_found");
    renderPage("/judgments/case-fixture-1");
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    expect(mockedGet).toHaveBeenCalledWith("/api/cases/case-fixture-1/advice");
  });

  it("404 advice_not_ready 顯示「AI 尚未產生建議」，不是錯誤也不是空案", async () => {
    stub(404, "advice_not_ready");
    renderPage();
    await waitFor(() => expect(screen.queryByText("載入中…")).toBeNull());
    expect(screen.getByText("AI 尚未產生建議")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByTestId("empty-state")).toBeNull();
    expect(screen.queryByText("尚無此案件資料")).toBeNull();
    expect(screen.queryByTestId("case-chat")).toBeNull();
    expect(screen.queryByRole("button", { name: /核准|駁回/ })).toBeNull();
  });

  it("404 advice_not_ready 的 AI 區塊 data-state 為 not-ready", async () => {
    stub(404, "advice_not_ready");
    renderPage();
    await waitFor(() => expect(screen.queryByText("載入中…")).toBeNull());
    expect(screen.getByTestId("case-ai").getAttribute("data-state")).toBe("not-ready");
  });

  it("404 case_not_found 維持尚無此案件資料", async () => {
    stub(404, "case_not_found");
    renderPage();
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    expect(screen.getByTestId("empty-state").textContent).toMatch(/尚無此案件資料/);
    expect(screen.queryByText("AI 尚未產生建議")).toBeNull();
  });
});

describe("JudgmentDetailPage F3 案件 AI 助理面板（假回覆；不觸發核准／駁回）", () => {
  const ask = (text: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "送出" }));
  };

  it("載入案件後面板帶入本案；送出得到假回覆，不送寫入、不開對話框，標示與聲明都在", async () => {
    const fetchSpy = vi.fn().mockImplementation(
      async () => new Response(JSON.stringify({ accepted: true, replay: false }), { status: 201, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    await renderAdvice();
    const chat = screen.getByTestId("case-chat");
    expect(chat.textContent).toContain("已帶入案件 case-fixture-1");
    ask("question-fixture");
    // 總召 12/8 00:10 裁示：回覆等稽核成功後才出現
    expect((await screen.findByTestId("chat-msg-ai")).textContent).toContain("不能代為封鎖／核准");
    // 總召 12/14 13:31／13:35：先 chat.opened，成功後才 chat.message_sent。兩次都只打稽核。
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const calls = fetchSpy.mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual(["/api/chat/audit", "/api/chat/audit"]);
    expect(calls.map(([, init]) => (JSON.parse(String(init.body)) as { action: string }).action)).toEqual([
      "chat.opened", "chat.message_sent",
    ]);
    expect(vi.mocked(reviewSource.approve)).not.toHaveBeenCalled();
    expect(vi.mocked(reviewSource.reject)).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("fake-model-banner")).toBeTruthy();
    expect(screen.getByTestId("fake-model-badge")).toBeTruthy();
    expect(screen.getByTestId("chat-fake-model-badge")).toBeTruthy();
    expect(screen.getByTestId("advice-note").textContent).toMatch(/僅為建議/);
    expect(pageText()).not.toMatch(/AI 自動|信心/);
  });

  it("沒有可用案件（404／占位／5xx）不顯示面板", async () => {
    for (const setup of [() => stub(404, "查無案件"), () => stubAdvice({ title: "x" }), () => stub(503)]) {
      cleanup();
      setup();
      renderPage();
      await waitFor(() => expect(screen.queryByText("載入中…")).toBeNull());
      expect(screen.queryByTestId("case-chat")).toBeNull();
    }
  });
});
