import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { AllowlistItem, ListedEntry } from "../review/types";

vi.mock("../auth", () => ({
  useAuth: () => ({ user: { username: "admin1", role: "platform_admin" } }),
}));

vi.mock("../review/reviewSource", () => ({
  reviewSource: {
    isDemo: vi.fn(() => false),
    isUnreachable: vi.fn(() => false),
    listPending: vi.fn(),
    listActive: vi.fn(),
    listWhitelist: vi.fn(),
    getThresholds: vi.fn(),
    getAutoList: vi.fn(),
    putAutoList: vi.fn(),
  },
}));

import { reviewSource } from "../review/reviewSource";
import { BlacklistListedPage } from "./BlacklistListedPage";
import { DashboardPage } from "./DashboardPage";
import { WhitelistPage } from "./WhitelistPage";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const listed: ListedEntry = {
  entry_id: UUID_A,
  ip: "198.51.100.7",
  source: "manual",
  confidence: 0.8,
  case_id: UUID_B,
  created_at: "2026-12-01T00:00:00Z",
  expires_at: "2026-12-30T00:00:00Z",
  approved_by: "admin1",
  approved_at: "2026-12-01T00:00:00Z",
  revoked_at: null,
};
const allow: AllowlistItem = {
  entry_id: UUID_B,
  cidr: "203.0.113.0/24",
  reason: "reason-fixture",
  created_by: "admin1",
  created_at: "2026-12-01T00:00:00Z",
  expires_at: null,
};

beforeEach(() => {
  vi.mocked(reviewSource.listPending).mockResolvedValue({ ok: true, value: [] });
  vi.mocked(reviewSource.listActive).mockResolvedValue({ ok: true, value: [listed] });
  vi.mocked(reviewSource.listWhitelist).mockResolvedValue({ ok: true, value: [allow] });
  vi.mocked(reviewSource.getThresholds).mockResolvedValue({ ok: true, value: { case: 0.5, auto: 0.9 } });
  vi.mocked(reviewSource.getAutoList).mockResolvedValue({ ok: true, value: { enabled: false } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("L1 版面結構（總召 12/14 13:32；UI/UX 規格 layout-fix-spec 第 2、6 項）", () => {
  it("儀表板：4 張卡（待審、生效封鎖、尚未接線、AI）都在同一個 .dashboard-grid 內", async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(screen.queryByText("載入中…")).toBeNull());
    const grid = screen.getByTestId("dashboard").querySelector(".dashboard-grid") as HTMLElement | null;
    expect(grid).not.toBeNull();
    const ids = ["dashboard-pending", "dashboard-listed", "dashboard-unwired", "dashboard-ai"];
    for (const id of ids) expect(within(grid as HTMLElement).getByTestId(id)).toBeTruthy();
    expect([...(grid as HTMLElement).children].map((c) => c.getAttribute("data-testid"))).toEqual(ids);
  });

  it("黑名單撤回清單：用無項目符號的橫列清單（row-list），每筆一個 row-list__item", async () => {
    render(<BlacklistListedPage />);
    const list = await screen.findByTestId("blacklist-listed");
    expect(list.tagName).toBe("UL");
    expect(list.classList.contains("row-list")).toBe(true);
    const rows = [...list.children];
    expect(rows).toHaveLength(1);
    expect(rows.every((li) => li.classList.contains("row-list__item"))).toBe(true);
  });

  it("白名單清單：同樣用 row-list／row-list__item；判定設定與新增表單有寬度上限 class", async () => {
    render(<WhitelistPage />);
    const list = await screen.findByTestId("whitelist-list");
    expect(list.classList.contains("row-list")).toBe(true);
    expect([...list.children].every((li) => li.classList.contains("row-list__item"))).toBe(true);
    expect(screen.getByTestId("judgment-settings").classList.contains("form-narrow")).toBe(true);
    expect(screen.getByTestId("whitelist-add").closest("form")?.classList.contains("form-narrow")).toBe(true);
  });
});
