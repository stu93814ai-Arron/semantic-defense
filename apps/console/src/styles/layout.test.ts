import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "base.css"), "utf8");

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`base.css 找不到選擇器：${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

describe("L1 版面 CSS（layout-fix-spec 第 1、2、6、7 項；只用既有 token）", () => {
  it("1. 內容欄撐滿：.app-chrome__main > main 寬 100%、不設上限、無自動邊距、align-self: stretch；登入頁 main 不受影響", () => {
    const r = rule(".app-chrome__main > main");
    expect(r).toMatch(/width:\s*100%/);
    expect(r).toMatch(/max-width:\s*none/);
    expect(r).toMatch(/margin:\s*0;/);
    expect(r).toMatch(/align-self:\s*stretch/);
    expect(r).toMatch(/padding:\s*var\(--space-5\) var\(--space-5\) var\(--space-6\)/);
    expect(rule("main.login-page")).toMatch(/padding:\s*0;/);
  });

  it("2. .dashboard-grid 為 auto-fit minmax(220px, 1fr) 的格線", () => {
    expect(rule(".dashboard-grid")).toMatch(/grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(220px,\s*1fr\)\)/);
  });

  it("6. .row-list 無項目符號；.row-list__item 為橫列；.form-narrow 上限 720px", () => {
    expect(rule(".row-list")).toMatch(/list-style:\s*none/);
    expect(rule(".row-list__item")).toMatch(/display:\s*flex/);
    expect(rule(".row-list__item")).toMatch(/justify-content:\s*space-between/);
    expect(rule(".form-narrow")).toMatch(/max-width:\s*720px/);
  });

  it("6. 白名單每筆內的表單排成一列（flex、標籤與輸入框並排、輸入框不撐滿）", () => {
    expect(rule(".row-list__item > form")).toMatch(/display:\s*flex/);
    expect(rule(".row-list__item > form label")).toMatch(/flex-direction:\s*row/);
    expect(rule(".row-list__item > form input")).toMatch(/width:\s*auto/);
  });

  it("7. .health-status-grid 最小欄寬 200px", () => {
    expect(rule(".health-status-grid")).toMatch(/minmax\(200px,\s*1fr\)/);
  });

  it("沒有新增寫死的顏色或圓角（只用 var(--…)）", () => {
    for (const sel of [".app-chrome__main > main", ".dashboard-grid", ".row-list", ".row-list__item", ".row-list__item > form", ".form-narrow"]) {
      expect(rule(sel)).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|border-radius:\s*\d/);
    }
  });
});

describe("L1-6 每列高度（規格驗收 56–72px）", () => {
  it(".row-list__item 上下內距用 --space-2：48px 按鈕＋上下 8px＋邊框 ≈66px，落在 56–72px", () => {
    expect(rule(".row-list__item")).toMatch(/padding:\s*var\(--space-2\) var\(--space-4\)/);
  });
});
