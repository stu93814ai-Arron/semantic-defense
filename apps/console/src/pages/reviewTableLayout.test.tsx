import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { PendingCandidate } from "../review/types";

vi.mock("../auth", () => ({
  useAuth: () => ({ user: { username: "operator1", role: "operator" } }),
}));

vi.mock("../review/reviewSource", () => ({
  reviewSource: {
    isDemo: vi.fn(() => false),
    isUnreachable: vi.fn(() => false),
    listPending: vi.fn(),
  },
}));

import { reviewSource } from "../review/reviewSource";
import { BlacklistReviewPage } from "./BlacklistReviewPage";

const CASE = "11111111-1111-4111-8111-111111111111";
const item: PendingCandidate = {
  ip: "203.0.113.18",
  confidence: 0.87,
  case_id: CASE,
  created_at: "2026-11-16T06:51:02Z",
  hit_count: 3,
  last_hit_at: "2026-11-16T06:51:02Z",
};

beforeEach(() => {
  vi.mocked(reviewSource.listPending).mockResolvedValue({ ok: true, value: [item] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("L2a 第 3 項：待審表格欄寬（layout-fix-spec 3）", () => {
  it("review-table 內有 colgroup：案件 112px、成案 128px、來源 160px、信心 64px、期間 120px、動作 176px；目的端、手法不設寬度（設計師 cfead66 審查）", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    const cols = [...table.querySelectorAll(":scope > colgroup > col")];
    expect(cols.map((c) => (c as HTMLElement).style.width)).toEqual([
      "112px",
      "128px",
      "160px",
      "",
      "",
      "64px",
      "120px",
      "176px",
    ]);
    expect(table.querySelectorAll("thead th")).toHaveLength(cols.length);
    expect(table.firstElementChild?.tagName).toBe("COLGROUP");
  });

  it("表格外層仍是 .review-table-wrap（窄螢幕橫捲的容器）", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    expect(table.parentElement?.classList.contains("review-table-wrap")).toBe(true);
  });

  it("期間欄：同一個 td 內有 <wbr>，「24 小時」包在 span.nowrap 內且用一般空格（保住既有斷言 :110）", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    const tds = [...table.querySelectorAll("tbody tr:first-child td")];
    const period = tds[6] as HTMLElement;
    expect(period.querySelectorAll("wbr")).toHaveLength(1);
    const span = period.querySelector("span.nowrap");
    expect(span).not.toBeNull();
    expect(span?.textContent).toBe("24 小時");
    expect(period.innerHTML).toMatch(/核准後封鎖\s<wbr\s*\/?>\s*<span class="nowrap">24 小時<\/span>/);
    expect(period.textContent).toBe("核准後封鎖 24 小時");
  });

  it("動作欄 td 保留 review-actions，兩顆按鈕都在其中", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    const actions = table.querySelector("tbody td.review-actions") as HTMLElement;
    expect(actions).not.toBeNull();
    expect([...actions.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["核准", "駁回"]);
  });

  it("來源欄 IP 用 .mono.ip-nowrap；每個 <time> 內日期與時間各包一個 nowrap span，中間是可斷行的空格", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    const tds = [...table.querySelectorAll("tbody tr:first-child td")];
    const ip = tds[2]?.querySelector("span.mono");
    expect(ip?.classList.contains("ip-nowrap")).toBe(true);
    const ts = [...table.querySelectorAll("time")];
    expect(ts.length).toBe(2);
    for (const t of ts) {
      const spans = [...t.querySelectorAll(":scope > span.nowrap")];
      expect(spans).toHaveLength(2);
      expect(spans[0]?.textContent).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(spans[1]?.textContent).toMatch(/^\d{2}:\d{2}$/);
      expect(t.textContent).toBe(`${spans[0]?.textContent} ${spans[1]?.textContent}`);
    }
  });

  it("動作欄：按鈕包在 td.review-actions 內的 div.row-actions", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    const td = table.querySelector("tbody td.review-actions") as HTMLElement;
    const wrap = td.querySelector(":scope > div.row-actions") as HTMLElement;
    expect(wrap).not.toBeNull();
    expect([...wrap.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["核准", "駁回"]);
    expect([...td.querySelectorAll("button")].every((b) => b.parentElement === wrap)).toBe(true);
  });

  it("待審頁 main 有 review-page class（底部留白給「詢問 AI」浮動鈕）", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    expect(table.closest("main")?.classList.contains("review-page")).toBe(true);
  });
});
