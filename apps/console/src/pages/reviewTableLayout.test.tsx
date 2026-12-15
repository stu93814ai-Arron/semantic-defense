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
  it("review-table 內有 colgroup，8 欄寬依序為 12/15/22/10/17/6/8/10%", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    const cols = [...table.querySelectorAll(":scope > colgroup > col")];
    expect(cols.map((c) => (c as HTMLElement).style.width)).toEqual([
      "12%",
      "15%",
      "22%",
      "10%",
      "17%",
      "6%",
      "8%",
      "10%",
    ]);
    expect(table.querySelectorAll("thead th")).toHaveLength(cols.length);
    expect(table.firstElementChild?.tagName).toBe("COLGROUP");
  });

  it("表格外層仍是 .review-table-wrap（窄螢幕橫捲的容器）", async () => {
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    expect(table.parentElement?.classList.contains("review-table-wrap")).toBe(true);
  });
});
