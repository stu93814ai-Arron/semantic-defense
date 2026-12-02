import { describe, expect, it } from "vitest";
import * as browser from "../src/browser.js";
import * as main from "../src/index.js";

/**
 * GET /api/audit 筆數常數（A 組領航員：預設 200、上限 1000）。
 * 總召 12/2 14:02 裁示：S1b 前只加筆數上限，完整分頁留到第 9 階段。
 * 實作前 it.fails 釘住。browser 入口不轉出，免得改既有匯出清單。不使用 TEST_ONLY_RED_OK。
 */
describe("稽核列表筆數常數", () => {
  // 實作前 it.fails：主入口還沒有 AUDIT_LIST_DEFAULT_LIMIT／AUDIT_LIST_MAX_LIMIT。
  it.fails("主入口轉出預設 200 與上限 1000，browser 入口不轉出這兩個常數", () => {
    const bag = main as Record<string, unknown>;
    expect(bag.AUDIT_LIST_DEFAULT_LIMIT).toBe(200);
    expect(bag.AUDIT_LIST_MAX_LIMIT).toBe(1000);
    expect(Object.keys(browser)).not.toContain("AUDIT_LIST_DEFAULT_LIMIT");
    expect(Object.keys(browser)).not.toContain("AUDIT_LIST_MAX_LIMIT");
  });
});
