import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { AllowlistItem, PendingCandidate } from "../review/types";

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
import { BlacklistReviewPage } from "./BlacklistReviewPage";
import { DashboardPage } from "./DashboardPage";
import { WhitelistPage } from "./WhitelistPage";

const CASE = "11111111-1111-4111-8111-111111111111";
const pending: PendingCandidate = {
  ip: "203.0.113.18",
  confidence: 0.87,
  case_id: CASE,
  created_at: "2026-11-16T06:51:02Z",
  hit_count: 3,
  last_hit_at: "2026-11-16T06:51:02Z",
};
const allow: AllowlistItem = {
  entry_id: "22222222-2222-4222-8222-222222222222",
  cidr: "203.0.113.0/24",
  reason: "reason-fixture",
  created_by: "admin1",
  created_at: "2026-12-01T00:00:00Z",
  expires_at: null,
};

beforeEach(() => {
  vi.mocked(reviewSource.listPending).mockResolvedValue({ ok: true, value: [pending] });
  vi.mocked(reviewSource.listActive).mockResolvedValue({ ok: true, value: [] });
  vi.mocked(reviewSource.listWhitelist).mockResolvedValue({ ok: true, value: [allow] });
  vi.mocked(reviewSource.getThresholds).mockResolvedValue({ ok: true, value: { case: 0.5, auto: 0.9 } });
  vi.mocked(reviewSource.getAutoList).mockResolvedValue({ ok: true, value: { enabled: false } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("L2b 外觀修飾", () => {
  it("1. 待審表格「駁回」用外框按鈕 btn-danger-outline；「核准」仍是 btn-primary", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const reject = await screen.findByTestId(`reject-${CASE}`);
    expect(reject.classList.contains("btn")).toBe(true);
    expect(reject.classList.contains("btn-danger-outline")).toBe(true);
    expect(screen.getByTestId(`approve-${CASE}`).classList.contains("btn-primary")).toBe(true);
  });

  it("2. 儀表板「AI 尚未啟用」卡有和其他卡一致的 h2 標題", async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(screen.queryByText("載入中…")).toBeNull());
    const ai = screen.getByTestId("dashboard-ai");
    const h2 = ai.querySelector("h2");
    expect(h2).not.toBeNull();
    expect(h2?.textContent).toBe("AI 尚未啟用");
    expect(ai.textContent).toContain("AI 尚未啟用");
  });

  it("5. R4 跨層：白名單每筆 li.row-list__item 的直接子元素是 form，且 form 內有 label > input 與按鈕", async () => {
    render(<WhitelistPage />);
    const list = await screen.findByTestId("whitelist-list");
    const items = [...list.querySelectorAll(":scope > li.row-list__item")] as HTMLElement[];
    expect(items.length).toBeGreaterThan(0);
    for (const li of items) {
      const form = li.querySelector(":scope > form");
      expect(form).not.toBeNull();
      expect(form?.querySelector(":scope > label > input")).not.toBeNull();
      expect(form?.querySelectorAll("button").length).toBe(2);
      expect(li.querySelector(":scope > p")).not.toBeNull();
    }
  });
});
