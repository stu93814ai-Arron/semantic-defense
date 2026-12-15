import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "base.css"), "utf8");
const page = readFileSync(join(dir, "..", "pages", "BlacklistReviewPage.tsx"), "utf8");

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

describe("L2b 設計師 12/15 14:58 裁示 (a)：手法欄表頭可換行、所有表頭底線對齊", () => {
  it("只有「手法與 AI 理由」這個 th 帶專屬 class review-th-wrap", () => {
    const ths = page
      .split("<th")
      .slice(1)
      .filter((chunk) => chunk.startsWith(">") || chunk.startsWith(" "))
      .map((chunk) => {
        const open = chunk.indexOf(">");
        const attrs = chunk.slice(0, open);
        const text = chunk.slice(open + 1, chunk.indexOf("</th>", open));
        const cls = /className="([^"]*)"/.exec(attrs)?.[1] ?? "";
        return { text, classes: cls.split(" ") };
      });
    expect(ths.map((t) => t.text)).toEqual(["案件", "成案", "來源", "目的端", "手法與 AI 理由", "信心", "期間", "動作"]);
    expect(ths.filter((t) => t.classes.includes("review-th-wrap")).map((t) => t.text)).toEqual(["手法與 AI 理由"]);
  });

  it("手法欄表頭 white-space: normal，其餘表頭維持 nowrap", () => {
    expect(rule(".review-table th.review-th-wrap")).toMatch(/white-space:\s*normal/);
    expect(rule(".review-table th")).toMatch(/white-space:\s*nowrap/);
  });

  it("所有 th vertical-align: bottom，且排在設定 vertical-align: top 的 th/td 共用規則之後", () => {
    const all = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const shared = all.indexOf(".review-table th,\n.review-table td {");
    const bottom = all.search(/\.review-table th\s*\{[^}]*vertical-align:\s*bottom/);
    expect(shared).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeGreaterThan(shared);
  });

  it("領航員終審 R3：row-actions 收尾的 </div> 前沒有多餘空行", () => {
    expect(page).not.toMatch(/<\/button>\n\s*\n\s*<\/div>/);
  });
});
