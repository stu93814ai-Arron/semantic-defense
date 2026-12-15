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

const base: PendingCandidate = {
  ip: "203.0.113.18",
  confidence: 0.87,
  case_id: "11111111-1111-4111-8111-111111111111",
  created_at: "2026-12-10T03:29:57.182Z",
  hit_count: 3,
  last_hit_at: "2026-12-10T02:05:00Z",
};

beforeEach(() => {
  vi.mocked(reviewSource.isUnreachable).mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("L3 L6 設計師 23:10 條件 2、4", () => {
  it("來源欄 IP span 有 tabindex=0，鍵盤可聚焦後捲動；IPv4 與 IPv6 一致", async () => {
    vi.mocked(reviewSource.listPending).mockResolvedValue({
      ok: true,
      value: [base, { ...base, case_id: "22222222-2222-4222-8222-222222222222", ip: "2001:0db8:85a3:0000:0000:8a2e:0370:7334" }],
    });
    const table = await (render(<BlacklistReviewPage nowIso="2026-12-10T04:00:00Z" />), screen.findByTestId("blacklist-pending-list"));
    const spans = [...table.querySelectorAll("span.ip-nowrap")];
    expect(spans.map((s) => s.textContent)).toEqual(["203.0.113.18", "2001:0db8:85a3:0000:0000:8a2e:0370:7334"]);
    for (const s of spans) expect(s.getAttribute("tabindex")).toBe("0");
  });

  it("目的端欄目前是固定文字「尚未接線」，沒有 IP，不需要捲動容器", async () => {
    vi.mocked(reviewSource.listPending).mockResolvedValue({ ok: true, value: [base] });
    render(<BlacklistReviewPage nowIso="2026-12-10T04:00:00Z" />);
    const table = await screen.findByTestId("blacklist-pending-list");
    const dest = table.querySelectorAll("tbody td")[3];
    expect(dest?.textContent).toBe("尚未接線");
    expect(dest?.querySelector("[tabindex]")).toBeNull();
  });
});
