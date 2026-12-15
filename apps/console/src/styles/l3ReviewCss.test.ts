import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "base.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

type Rule = { selectors: string[]; body: string };
function rules(): Rule[] {
  const out: Rule[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (m[1] ?? "").split(",").map((x) => x.trim().replace(/\s+/g, " "));
    out.push({ selectors, body: m[2] ?? "" });
  }
  return out;
}

/** 會讓儲存格內容被截斷或裁掉的寫法。 */
const TRUNCATE =
  /text-overflow\s*:\s*(ellipsis|['"])|-webkit-line-clamp\s*:|line-clamp\s*:\s*[1-9]|\boverflow(-x|-y)?\s*:\s*(hidden|clip)|white-space\s*:\s*nowrap|\b(max-)?height\s*:\s*0/;

describe("L3 資安 #174 Low：待審表格儲存格不得截斷", () => {
  it("x5／L5：任何指向 .review-table 儲存格（td、tbody、tr、td 內元素）的規則都沒有截斷寫法；允許的例外只有時間片段與期間欄的 .nowrap、來源欄 .ip-nowrap、動作按鈕 .row-actions .btn（按鈕文字不換行）", () => {
    const allowed = [".nowrap", ".review-table .ip-nowrap", ".review-table .row-actions .btn"];
    const hits: string[] = [];
    for (const r of rules()) {
      for (const sel of r.selectors) {
        if (!/\.review-table\b/.test(sel) || /\bth\b/.test(sel)) continue;
        if (allowed.includes(sel)) continue;
        if (TRUNCATE.test(r.body)) hits.push(sel);
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("L3 資安 #174 Low L6：過長 IPv6 不得溢出到鄰欄", () => {
  it("來源欄 .review-table .ip-nowrap 限制在儲存格寬度內，過長時在儲存格內橫向捲動，不蓋到鄰欄（保留設計師要求的 IP 不換行）", () => {
    const body = rules()
      .filter((r) => r.selectors.includes(".review-table .ip-nowrap"))
      .map((r) => r.body)
      .join("\n");
    expect(body).toMatch(/display:\s*inline-block/);
    expect(body).toMatch(/max-width:\s*100%/);
    expect(body).toMatch(/overflow-x:\s*auto/);
  });
});
