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
import { isPendingExpired } from "../review/pending";
import { BlacklistReviewPage } from "./BlacklistReviewPage";

const CASE = "11111111-1111-4111-8111-111111111111";
const CASE2 = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-12-10T04:00:00Z";

function item(partial: Partial<PendingCandidate> = {}): PendingCandidate {
  return {
    ip: "203.0.113.18",
    confidence: 0.87,
    case_id: CASE,
    created_at: "2026-12-10T03:29:57.182Z",
    hit_count: 3,
    last_hit_at: "2026-12-10T02:05:00Z",
    ...partial,
  };
}

async function renderList(items: PendingCandidate[]): Promise<HTMLElement> {
  vi.mocked(reviewSource.listPending).mockResolvedValue({ ok: true, value: items });
  render(<BlacklistReviewPage nowIso={NOW} />);
  return screen.findByTestId("blacklist-pending-list");
}

beforeEach(() => {
  vi.mocked(reviewSource.isUnreachable).mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("L3 資安 #174 Low", () => {
  it("x4：已到期列的「核准」與「駁回」在頁面層都是 disabled，未到期列仍可操作", async () => {
    await renderList([
      item({ created_at: "2026-12-08T00:00:00Z" }),
      item({ case_id: CASE2 }),
    ]);
    await screen.findByTestId(`expired-${CASE}`);
    expect((screen.getByTestId(`approve-${CASE}`) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId(`reject-${CASE}`) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId(`approve-${CASE2}`) as HTMLButtonElement).disabled).toBe(false);
  });

  it("x1：無法解析的成案時間原樣顯示（不留白），dateTime 與 title 仍是原字串", async () => {
    const table = await renderList([item({ created_at: "not-a-time" })]);
    const cell = table.querySelectorAll("tbody td")[1];
    expect(cell?.textContent).toBe("not-a-time");
    const t = cell?.querySelector("time");
    expect(t?.getAttribute("datetime")).toBe("not-a-time");
    expect(t?.getAttribute("title")).toBe("not-a-time");
  });

  it("L4：created_at 無法解析時 isPendingExpired 不丟 RangeError，且視為未到期（暫定行為，待領航員決定）", () => {
    expect(() => isPendingExpired(item({ created_at: "not-a-time" }), NOW)).not.toThrow();
    expect(isPendingExpired(item({ created_at: "not-a-time" }), NOW)).toBe(false);
  });

  it("L4：created_at 無法解析時頁面不崩潰，該列照常渲染並可操作（暫定視為未到期，待領航員決定）", async () => {
    await renderList([item({ created_at: "not-a-time" })]);
    expect((screen.getByTestId(`approve-${CASE}`) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId(`expired-${CASE}`)).toBeNull();
  });

  it("x6：列內只有 <time> 可以有 title，且 title 只放該時間的原始 ISO，不洩漏整列資料", async () => {
    const table = await renderList([item(), item({ case_id: CASE2 })]);
    const titled = [...table.querySelectorAll("tbody [title]")];
    expect(titled.length).toBeGreaterThan(0);
    for (const el of titled) {
      expect(el.tagName).toBe("TIME");
      expect(el.getAttribute("title")).toBe(el.getAttribute("datetime"));
    }
    for (const el of table.querySelectorAll("tbody tr, tbody td")) {
      expect(el.hasAttribute("title")).toBe(false);
    }
  });
});
