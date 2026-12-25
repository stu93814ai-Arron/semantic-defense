import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { parseCssRules, readStyle } from "../../test/helpers/cssRules";

vi.mock("../api", () => ({ apiGet: vi.fn() }));

import { apiGet } from "../api";
import { CaseSourceCard } from "./CaseSourceCard";

const mockedGet = vi.mocked(apiGet);
const ID = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const SNI = ["a.example.com", "very-long-subdomain.services.example.co.uk"];
const FP = ["a".repeat(64), "0123456789abcdef".repeat(4)];
const ok = (data: unknown) => mockedGet.mockResolvedValue({ status: 200, data });
const card = () => document.querySelector("section.card.case-detail__source") as HTMLElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function shown(text: string): Promise<void> {
  await waitFor(() => expect(card().textContent).toContain(text));
}
describe("CaseSourceCard 資料呈現", () => {
  it("獨立卡片、標題「來源資訊」、兩欄標籤與 .mono 直列清單，完整顯示 64 碼、無 title、無複製鈕", async () => {
    ok({ case_id: ID, tls_sni: SNI, tls_server_cert_sha256: FP });
    render(<CaseSourceCard caseId={ID} />);
    await shown(FP[1]!);
    expect(card().querySelector("h2")?.textContent).toBe("來源資訊");
    expect(card().textContent).toContain("TLS SNI");
    expect(card().textContent).toContain("TLS 伺服器憑證 SHA-256");
    const lists = card().querySelectorAll("ul");
    expect(lists).toHaveLength(2);
    expect([...lists[0]!.querySelectorAll("li")].map((li) => li.textContent)).toEqual(SNI);
    expect([...lists[1]!.querySelectorAll("li")].map((li) => li.textContent)).toEqual(FP);
    for (const ul of lists) {
      expect(ul.classList.contains("mono")).toBe(true);
      expect(ul.getAttribute("tabindex")).toBe("0");
    }
    expect(lists[0]!.classList.contains("case-detail__source-sni")).toBe(true);
    expect(card().querySelector("[title]")).toBeNull();
    expect(card().querySelector("button")).toBeNull();
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });

  it("僅一欄有值：保留兩欄標籤，缺值欄顯示「無資料」", async () => {
    ok({ case_id: ID, tls_server_cert_sha256: FP });
    render(<CaseSourceCard caseId={ID} />);
    await shown(FP[0]!);
    expect(card().textContent).toContain("TLS SNI");
    expect(card().textContent).toContain("無資料");
    cleanup();
    ok({ case_id: ID, tls_sni: SNI });
    render(<CaseSourceCard caseId={ID} />);
    await shown(SNI[0]!);
    expect(card().textContent).toContain("TLS 伺服器憑證 SHA-256");
    expect(card().textContent).toContain("無資料");
  });

  it("兩欄皆省略：顯示「近 7 天尚無來源資訊」", async () => {
    ok({ case_id: ID });
    render(<CaseSourceCard caseId={ID} />);
    await shown("近 7 天尚無來源資訊");
    expect(card().querySelector(".case-detail__source-muted")?.textContent).toBe("近 7 天尚無來源資訊");
  });

  it("載入中顯示「載入中…」", () => {
    mockedGet.mockReturnValue(new Promise(() => {}));
    render(<CaseSourceCard caseId={ID} />);
    expect(card().querySelector(".case-detail__source-muted")?.textContent).toBe("載入中…");
  });
});
describe("CaseSourceCard 錯誤狀態", () => {
  it.each([
    [401, "未登入"],
    [403, "權限不足"],
    [404, "查無此案件的來源資訊"],
  ])("%i 顯示「%s」，不附重試鈕、非 alert", async (status, text) => {
    mockedGet.mockResolvedValue({ status, data: null, error: "backend-detail-xyz" });
    render(<CaseSourceCard caseId={ID} />);
    await shown(text);
    expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(card().textContent).not.toContain("backend-detail-xyz");
    if (status === 404) expect(card().querySelector(".case-detail__source-muted")?.textContent).toBe(text);
  });

  it.each([400, 429, 500, 503])("%i 顯示「無法載入來源資訊，請稍後再試」alert 與重試鈕，重試成功後顯示資料", async (status) => {
    mockedGet.mockResolvedValueOnce({ status, data: null, error: "backend-detail-xyz" });
    render(<CaseSourceCard caseId={ID} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("無法載入來源資訊，請稍後再試");
    expect(alert.classList.contains("case-decision__error")).toBe(true);
    expect(card().textContent).not.toContain("backend-detail-xyz");
    const retry = screen.getByRole("button", { name: "重試" });
    expect(retry.className).toBe("btn btn-neutral-outline");
    ok({ case_id: ID, tls_sni: SNI });
    fireEvent.click(retry);
    await shown(SNI[0]!);
    expect(mockedGet).toHaveBeenCalledTimes(2);
  });

  it("無法連線顯示可重試錯誤", async () => {
    mockedGet.mockRejectedValueOnce(new TypeError("offline"));
    render(<CaseSourceCard caseId={ID} />);
    expect((await screen.findByRole("alert")).textContent).toBe("無法載入來源資訊，請稍後再試");
    expect(screen.getByRole("button", { name: "重試" })).toBeTruthy();
  });

  it.each([
    ["格式不符", { case_id: ID, tls_sni: "a.example.com" }],
    ["case_id 不符", { case_id: ID2, tls_sni: SNI }],
  ])("回應%s：fail-closed 顯示「回應格式不符契約」與重試鈕，不渲染任何來源值", async (_n, data) => {
    ok(data);
    render(<CaseSourceCard caseId={ID} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("回應格式不符契約");
    expect(alert.classList.contains("case-decision__error")).toBe(true);
    expect(card().textContent).not.toContain("a.example.com");
    expect(screen.getByRole("button", { name: "重試" }).className).toBe("btn btn-neutral-outline");
  });
});

describe("CaseSourceCard 防競態", () => {
  it("切換案件後，舊案件的晚到回應不得覆蓋新案件", async () => {
    let resolveOld: (v: { status: number; data: unknown }) => void = () => {};
    mockedGet.mockReturnValueOnce(new Promise((r) => { resolveOld = r; }));
    const view = render(<CaseSourceCard caseId={ID} />);
    ok({ case_id: ID2, tls_sni: ["new.example.com"] });
    view.rerender(<CaseSourceCard caseId={ID2} />);
    await shown("new.example.com");
    await act(async () => {
      resolveOld({ status: 200, data: { case_id: ID, tls_sni: ["old.example.com"] } });
    });
    expect(card().textContent).toContain("new.example.com");
    expect(card().textContent).not.toContain("old.example.com");
  });

  it("卸載後回應才 reject 不造成 unhandled rejection", async () => {
    let rejectLate: (e: unknown) => void = () => {};
    mockedGet.mockReturnValueOnce(new Promise((_r, rej) => { rejectLate = rej; }));
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const view = render(<CaseSourceCard caseId={ID} />);
    view.unmount();
    rejectLate(new Error("late"));
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
describe("CaseSourceCard 樣式（base.css）", () => {
  const rules = parseCssRules(readStyle("base.css"));
  const body = (sel: string) => rules.filter((r) => r.selectors.includes(sel)).map((r) => r.body).join("\n");
  it("tls_sni 清單 unicode-bidi: isolate 且 overflow-wrap: anywhere；憑證清單 overflow-wrap: anywhere", () => {
    expect(body(".case-detail__source-sni")).toMatch(/unicode-bidi:\s*isolate/);
    expect(body(".case-detail__source-sni")).toMatch(/overflow-wrap:\s*anywhere/);
    expect(body(".case-detail__source-cert")).toMatch(/overflow-wrap:\s*anywhere/);
  });
  it("清單可捲動（max-height 240px、overflow-y auto、細捲軸）、全寬卡片、muted 文字用 token", () => {
    const ul = body(".case-detail__source ul");
    expect(ul).toMatch(/max-height:\s*240px/);
    expect(ul).toMatch(/overflow-y:\s*auto/);
    expect(ul).toMatch(/scrollbar-width:\s*thin/);
    expect(body(".case-detail__source")).toMatch(/flex:\s*1 0 100%/);
    expect(body(".case-detail__source-muted")).toMatch(/color:\s*var\(--color-text-muted\)/);
  });
  it("tokens.css 既有 :focus-visible 外框可供鍵盤聚焦清單沿用", () => {
    expect(readStyle("tokens.css")).toMatch(/:focus-visible\s*\{[^}]*outline/);
  });
});
