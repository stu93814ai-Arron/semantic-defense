import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";

vi.mock("../auth", async () => (await import("../../test/helpers/reviewPageMocks")).authMock());

vi.mock("../review/reviewSource", async () => (await import("../../test/helpers/reviewPageMocks")).reviewSourceMock());

import { isPendingExpired } from "../review/pending";
import {
  FIXTURE_NOW as NOW,
  markReachable,
  pendingItem as item,
  renderPending as renderList,
  resetReviewMocks,
} from "../../test/helpers/pendingFixture";

const CASE = "11111111-1111-4111-8111-111111111111";
const CASE2 = "22222222-2222-4222-8222-222222222222";

beforeEach(markReachable);
afterEach(resetReviewMocks);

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

  it("L4：created_at 無法解析時 isPendingExpired 不丟 RangeError，且保守視為已到期（領航員 12/15 23:34）", () => {
    expect(() => isPendingExpired(item({ created_at: "not-a-time" }), NOW)).not.toThrow();
    expect(isPendingExpired(item({ created_at: "not-a-time" }), NOW)).toBe(true);
  });

  it("L4：created_at 無法解析時頁面不崩潰，該列視為已到期，「核准」與「駁回」停用，時間欄仍顯示原值", async () => {
    const table = await renderList([item({ created_at: "not-a-time" })]);
    expect(await screen.findByTestId(`expired-${CASE}`)).toBeTruthy();
    expect((screen.getByTestId(`approve-${CASE}`) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId(`reject-${CASE}`) as HTMLButtonElement).disabled).toBe(true);
    expect(table.querySelectorAll("tbody td")[1]?.textContent).toBe("not-a-time");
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
