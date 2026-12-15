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
  return out.join("\n");
}

/** 取出包含指定選擇器的 @media 區塊內容（以大括號配對）。 */
function mediaBlock(query: string): string {
  const start = css.indexOf(`@media ${query}`);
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

  it("表頭單行：.review-table th white-space: nowrap", () => {
    expect(rule(".review-table th")).toMatch(/white-space:\s*nowrap/);
  });

  it("儲存格可在任意處斷行：.review-table td overflow-wrap: anywhere", () => {
    expect(rule(".review-table td")).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("低於 1100px：.review-table-wrap 橫向捲動，表格 min-width 960px", () => {
    const m = mediaBlock("(max-width: 1099px)");
    expect(m).toMatch(/\.review-table-wrap\s*\{[^}]*overflow-x:\s*auto/);
    expect(m).toMatch(/\.review-table\s*\{[^}]*min-width:\s*960px/);
  });

  it("沒有新增寫死的顏色或圓角", () => {
    for (const sel of [".review-table", ".review-table th", ".review-table td"]) {
      expect(rule(sel)).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|border-radius:\s*\d/);
    }
  });
});
