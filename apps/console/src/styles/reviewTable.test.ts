import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "base.css"), "utf8");

/** 合併同一選擇器的所有規則（含逗號並列的選擇器群組），避免只讀到第一條而漏掉後面的宣告。 */
function rule(selector: string): string {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of css.matchAll(re)) {
    const sels = (m[1] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").split(",").map((x) => x.trim());
    if (sels.includes(selector)) out.push(m[2] ?? "");
  }
  if (out.length === 0) throw new Error(`base.css 找不到選擇器：${selector}`);
  return out.join("\n");
}

/** 取出 @container 區塊內容（以大括號配對）。 */
function containerBlock(query: string): string {
  const start = css.indexOf(`@container ${query}`);
  if (start < 0) return "";
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i += 1) {
    if (css.charAt(i) === "{") depth += 1;
    if (css.charAt(i) === "}") depth -= 1;
    if (depth === 0) return css.slice(start, i);
  }
  return "";
}

describe("L2a 第 3 項：待審表格 CSS（layout-fix-spec 3）", () => {
  it(".review-table 為 table-layout: fixed、width 100%", () => {
    expect(rule(".review-table")).toMatch(/table-layout:\s*fixed/);
    expect(rule(".review-table")).toMatch(/width:\s*100%/);
  });

  it("表頭單行：除了手法欄以外 .review-table th white-space: nowrap；手法欄（.review-table th.review-th-wrap）為 normal（L2b 設計師 12/15 14:58 裁示 (a)）", () => {
    expect(rule(".review-table th")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".review-table th.review-th-wrap")).toMatch(/white-space:\s*normal/);
  });

  it("儲存格可在任意處斷行：.review-table td overflow-wrap: anywhere", () => {
    expect(rule(".review-table td")).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("容器寬度小於 940px 才橫捲：@container (max-width: 939px) 內表格 min-width 940px；沒有 1100px 的 media 門檻，也沒有 1000px（設計師裁示 a）", () => {
    expect(rule(".review-table-wrap")).toMatch(/container-type:\s*inline-size/);
    const m = containerBlock("(max-width: 939px)");
    expect(m).toMatch(/\.review-table\s*\{[^}]*min-width:\s*940px/);
    expect(css).not.toMatch(/@container \(max-width: 999px\)/);
    expect(css).not.toMatch(/min-width:\s*1000px/);
    expect(css).not.toMatch(/@media \(max-width: 1099px\)/);
    expect(css).not.toMatch(/min-width:\s*960px/);
  });

  it("動作欄：td.review-actions 保持 table-cell、vertical-align: top、不是 flex；flex 移到 .row-actions（gap --space-2、不換行）；按鈕不換行且不縮小", () => {
    const td = rule(".review-table td.review-actions");
    expect(td).not.toMatch(/display:\s*flex/);
    expect(td).toMatch(/vertical-align:\s*top/);
    const a = rule(".review-table .row-actions");
    expect(a).toMatch(/display:\s*flex/);
    expect(a).toMatch(/gap:\s*var\(--space-2\)/);
    expect(a).toMatch(/flex-wrap:\s*nowrap/);
    const b = rule(".review-table .row-actions .btn");
    expect(b).toMatch(/white-space:\s*nowrap/);
    expect(b).toMatch(/flex-shrink:\s*0/);
  });


  it("沒有新增寫死的顏色或圓角", () => {
    for (const sel of [".review-table", ".review-table th", ".review-table td"]) {
      expect(rule(sel)).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|border-radius:\s*\d/);
    }
  });

  it("期間欄：.nowrap 為 white-space: nowrap，且沒有寫死顏色或圓角", () => {
    expect(rule(".nowrap")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".nowrap")).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|border-radius:\s*\d/);
  });

  it("動作欄 td 右側內距 padding-inline-end: var(--space-4)（設計師裁示 a）", () => {
    expect(rule(".review-table td.review-actions")).toMatch(/padding-inline-end:\s*var\(--space-4\)/);
  });

  it("IP 不換行：.review-table .ip-nowrap 為 white-space: nowrap", () => {
    expect(rule(".review-table .ip-nowrap")).toMatch(/white-space:\s*nowrap/);
  });

  it("待審頁捲到底時底部至少留 80px：main.review-page 的 padding-bottom ≥ 80px", () => {
    const m = rule("main.review-page").match(/padding-bottom:\s*(\d+)px/);
    expect(m).not.toBeNull();
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(80);
  });

  it("新增的 .ip-nowrap、.row-actions、main.review-page 沒有寫死顏色或圓角", () => {
    for (const sel of [".review-table .ip-nowrap", ".review-table .row-actions", ".review-table .row-actions .btn", "main.review-page"]) {
      expect(rule(sel)).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|border-radius:\s*\d/);
    }
  });
});
