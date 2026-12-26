import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  CASE_FACTS_ID,
  fullCaseFacts,
  noWindowCaseFacts,
  singleFlowCaseFacts,
  truncatedCaseFacts,
} from "../../test/helpers/caseFactsFixtures";

vi.mock("../api", () => ({ apiGet: vi.fn() }));

import { apiGet } from "../api";
import { CaseFactsCard } from "./CaseFactsCard";

const mockedGet = vi.mocked(apiGet);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CaseFactsCard 正常與特殊資料態", () => {
  it("載入中顯示 muted「載入中…」，完成後呈現完整 7 列且無任何 title 屬性", async () => {
    let resolveReq!: (v: { status: number; data: unknown }) => void;
    mockedGet.mockReturnValue(new Promise((r) => { resolveReq = r; }));

    render(<CaseFactsCard caseId={CASE_FACTS_ID} />);
    const card = screen.getByTestId("case-facts");
    expect(card.textContent).toContain("連線事實");
    expect(card.textContent).toContain("載入中…");

    resolveReq({ status: 200, data: fullCaseFacts() });
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("ok"));

    const text = card.textContent ?? "";
    expect(text).toContain("203.0.113.42");
    expect(text).toContain("198.51.100.1");
    expect(text).toContain("2001:db8::1");
    expect(text).toContain("443");
    expect(text).toContain("2026-12-26 10:00 ～ 10:05");
    expect(text).toContain("1,234 筆連線 · 56,789 封包");
    expect(text).toContain("中位 420 ms · 最短 15 ms · 最長 1.3 s");
    expect(text).toContain("上傳 1.5 KB · 下載 2.5 MB");
    expect(text).toContain("3 個 IP · 2 個埠 · 4 個應用");
    expect(text).not.toContain("僅顯示前");

    const timeEl = card.querySelector("time");
    expect(timeEl?.classList.contains("mono")).toBe(true);
    expect(card.querySelectorAll("[title]").length).toBe(0);
    const scrollers = card.querySelectorAll(".case-facts__chips-scroll");
    expect(scrollers.length).toBe(2);
    for (const s of scrollers) expect(s.getAttribute("tabindex")).toBe("0");
  });

  it("目的端超限截斷時於 IP 與埠群組下方顯示 12px muted 總數提示", async () => {
    mockedGet.mockResolvedValue({ status: 200, data: truncatedCaseFacts() });
    render(<CaseFactsCard caseId={CASE_FACTS_ID} />);
    const card = await screen.findByTestId("case-facts");
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("ok"));

    expect(card.textContent).toContain("僅顯示前 50 筆，共 73 個 IP");
    expect(card.textContent).toContain("僅顯示前 50 筆，共 64 個埠");
  });

  it("單筆連線缺間隔時顯示「單筆連線無間隔」，跨日時間窗顯示完整日期", async () => {
    mockedGet.mockResolvedValue({ status: 200, data: singleFlowCaseFacts() });
    render(<CaseFactsCard caseId={CASE_FACTS_ID} />);
    const card = screen.getByTestId("case-facts");
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("ok"));

    expect(card.textContent).toContain("單筆連線無間隔");
    expect(card.textContent).toContain("2026-12-26 23:58 ～ 2026-12-27 00:03");
  });

  it("僅回 { case_id, src_ip } 時保留 7 列結構、顯示無窗內流量提示，其餘 6 列顯示 —", async () => {
    mockedGet.mockResolvedValue({ status: 200, data: noWindowCaseFacts() });
    render(<CaseFactsCard caseId={CASE_FACTS_ID} />);
    const card = screen.getByTestId("case-facts");
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("ok"));

    expect(card.textContent).toContain("此案件無窗內流量紀錄");
    const rows = [...card.querySelectorAll(".case-detail__fact")];
    expect(rows.length).toBe(7);
    expect(rows[0]?.querySelector(".case-detail__v")?.textContent).toBe("203.0.113.99");
    for (const row of rows.slice(1)) {
      expect(row.querySelector(".case-detail__v")?.textContent).toBe("—");
    }
  });
});

describe("CaseFactsCard 錯誤、重試與競態防護", () => {
  it("404 顯示 muted「查無此案件的連線事實」，不顯示重試按鈕", async () => {
    mockedGet.mockResolvedValue({ status: 404, data: null });
    render(<CaseFactsCard caseId={CASE_FACTS_ID} />);
    const card = screen.getByTestId("case-facts");
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("missing"));

    expect(card.textContent).toContain("查無此案件的連線事實");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
  });

  it.each([
    ["401", { status: 401, data: null }],
    ["403", { status: 403, data: null }],
    ["500", { status: 500, data: { error: "internal-stack" } }],
    ["契約不符", { status: 200, data: { case_id: CASE_FACTS_ID, bad: true } }],
  ] as const)("%s：fail-closed 顯示 alert 與重試按鈕，按下重試可重新載入", async (_label, res) => {
    mockedGet.mockResolvedValueOnce(res).mockResolvedValueOnce({ status: 200, data: fullCaseFacts() });
    render(<CaseFactsCard caseId={CASE_FACTS_ID} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("internal-stack");
    const retry = screen.getByRole("button", { name: "重試" });
    expect(retry.className).toContain("btn-neutral-outline");

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByTestId("case-facts").getAttribute("data-state")).toBe("ok"));
    expect(mockedGet).toHaveBeenCalledTimes(2);
  });

  it("網路例外 fail-closed 顯示 alert 並可重試", async () => {
    mockedGet.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ status: 200, data: fullCaseFacts() });
    render(<CaseFactsCard caseId={CASE_FACTS_ID} />);

    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(screen.getByTestId("case-facts").getAttribute("data-state")).toBe("ok"));
  });

  it("切換 caseId 時忽略較早回傳的過期回應（cancelled 競態防護）", async () => {
    const id2 = "22222222-2222-4222-8222-222222222222";
    let resolveFirst!: (v: { status: number; data: unknown }) => void;
    mockedGet
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce({ status: 200, data: noWindowCaseFacts(id2, "198.51.100.2") });

    const { rerender } = render(<CaseFactsCard caseId={CASE_FACTS_ID} />);
    rerender(<CaseFactsCard caseId={id2} />);

    await waitFor(() => expect(screen.getByTestId("case-facts").textContent).toContain("198.51.100.2"));
    await act(async () => {
      resolveFirst({ status: 200, data: fullCaseFacts({ src_ip: "203.0.113.42" }) });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("case-facts").textContent).toContain("198.51.100.2");
    expect(screen.getByTestId("case-facts").textContent).not.toContain("203.0.113.42");
  });
});
