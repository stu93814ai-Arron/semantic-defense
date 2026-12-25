import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { PendingCandidate } from "../review/types";

vi.mock("../auth", async () => (await import("../../test/helpers/reviewPageMocks")).authMock());

vi.mock("../review/reviewSource", async () => (await import("../../test/helpers/reviewPageMocks")).reviewSourceMock());

import { reviewSource } from "../review/reviewSource";
import { BlacklistReviewPage } from "./BlacklistReviewPage";

const CASE = "11111111-1111-4111-8111-111111111111";
const ISO_UTC = /\d{4}-\d{2}-\d{2}T[\d:.]+Z/;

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

async function renderWith(p: PendingCandidate): Promise<HTMLElement> {
  vi.mocked(reviewSource.listPending).mockResolvedValue({ ok: true, value: [p] });
  render(<BlacklistReviewPage nowIso="2026-12-10T04:00:00Z" />);
  return screen.findByTestId("blacklist-pending-list");
}

function times(table: HTMLElement): HTMLTimeElement[] {
  return [...table.querySelectorAll("time")] as HTMLTimeElement[];
}

beforeEach(() => {
  vi.mocked(reviewSource.isUnreachable).mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("L2a 第 5 項：待審表格台北時間（layout-fix-spec 5；固定 ISO 輸入，不用牆鐘）", () => {
  it("成案欄與最後命中顯示台北時間 YYYY-MM-DD HH:mm（2026-12-10T03:29:57.182Z → 2026-12-10 11:29）", async () => {
    const table = await renderWith(item());
    const cells = [...table.querySelectorAll("tbody td")];
    expect(cells[1]?.textContent).toBe("2026-12-10 11:29");
    expect(screen.getByTestId(`hits-${CASE}`).textContent).toBe("命中 3 次；最後 2026-12-10 10:05");
  });

  it("成案與最後命中都包在 <time>，dateTime 與 title 都是原始 UTC ISO", async () => {
    const table = await renderWith(item());
    const attrs = times(table).map((t) => [t.getAttribute("datetime"), t.getAttribute("title"), t.textContent]);
    expect(attrs).toEqual([
      ["2026-12-10T03:29:57.182Z", "2026-12-10T03:29:57.182Z", "2026-12-10 11:29"],
      ["2026-12-10T02:05:00Z", "2026-12-10T02:05:00Z", "2026-12-10 10:05"],
    ]);
  });

  it("整列文字不再出現 T…Z 形式的 UTC 時間", async () => {
    const table = await renderWith(item());
    expect(table.querySelector("tbody tr")?.textContent ?? "").not.toMatch(ISO_UTC);
  });

  it("換日：2026-11-16T16:30:00Z → 台北 2026-11-17 00:30", async () => {
    const table = await renderWith(item({ created_at: "2026-11-16T16:30:00Z", last_hit_at: "2026-11-16T16:30:00Z" }));
    const cells = [...table.querySelectorAll("tbody td")];
    expect(cells[1]?.textContent).toBe("2026-11-17 00:30");
    expect(screen.getByTestId(`hits-${CASE}`).textContent).toBe("命中 3 次；最後 2026-11-17 00:30");
  });

});

describe("L3c 項目 1：TaipeiTime 非字串輸入守門", () => {
  it.each([null, undefined, 20261210, { iso: "2026-12-10T03:29:57Z" }])("非字串 %j 不拋錯，顯示安全 fallback", async (bad) => {
    const table = await renderWith(item({ created_at: bad, last_hit_at: bad } as unknown as Partial<PendingCandidate>));
    const attrs = times(table).map((t) => [t.hasAttribute("datetime"), t.hasAttribute("title"), t.textContent]);
    expect(attrs).toEqual([[false, false, "—"], [false, false, "—"]]);
  });

  it("無法解析的字串仍原樣顯示（既有行為不變）", async () => {
    const table = await renderWith(item({ created_at: "not-a-date" }));
    expect(times(table)[0]?.textContent).toBe("not-a-date");
  });
});
