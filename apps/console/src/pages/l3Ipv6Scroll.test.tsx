import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../auth", async () => (await import("../../test/helpers/reviewPageMocks")).authMock());

vi.mock("../review/reviewSource", async () => (await import("../../test/helpers/reviewPageMocks")).reviewSourceMock());

import { markReachable, pendingItem, renderPending, resetReviewMocks } from "../../test/helpers/pendingFixture";

const base = pendingItem();

beforeEach(markReachable);
afterEach(resetReviewMocks);

describe("L3 L6 設計師 23:10 條件 2、4", () => {
  it("來源欄 IP span 有 tabindex=0，鍵盤可聚焦後捲動；IPv4 與 IPv6 一致", async () => {
    const table = await renderPending([
      base,
      pendingItem({ case_id: "22222222-2222-4222-8222-222222222222", ip: "2001:0db8:85a3:0000:0000:8a2e:0370:7334" }),
    ]);
    const spans = [...table.querySelectorAll("span.ip-nowrap")];
    expect(spans.map((s) => s.textContent)).toEqual(["203.0.113.18", "2001:0db8:85a3:0000:0000:8a2e:0370:7334"]);
    for (const s of spans) expect(s.getAttribute("tabindex")).toBe("0");
  });

  it("目的端欄目前是固定文字「尚未接線」，沒有 IP，不需要捲動容器", async () => {
    const table = await renderPending([base]);
    const dest = table.querySelectorAll("tbody td")[3];
    expect(dest?.textContent).toBe("尚未接線");
    expect(dest?.querySelector("[tabindex]")).toBeNull();
  });
});
