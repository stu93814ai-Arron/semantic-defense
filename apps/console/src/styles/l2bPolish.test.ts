import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "base.css"), "utf8");

type Rule = { selectors: string[]; body: string; context: string };

/** 解析所有規則（含 @media／@container 內的規則），記錄所在的 at-rule。 */
function parseRules(src: string): Rule[] {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  const stack: string[] = [];
  let buf = "";
  for (const ch of text) {
    if (ch === "{") {
      const head = buf.trim();
      buf = "";
      if (head.startsWith("@")) {
        stack.push(head);
      } else {
        stack.push(`rule:${head}`);
      }
    } else if (ch === "}") {
      const top = stack.pop() ?? "";
      if (top.startsWith("rule:")) {
        out.push({
          selectors: top.slice(5).split(",").map((s) => s.trim().replace(/\s+/g, " ")),
          body: buf,
          context: stack.filter((s) => s.startsWith("@")).join(" "),
        });
      }
      buf = "";
    } else {
      buf += ch;
    }
  }
  return out;
}

const rules = parseRules(css);

/** 合併同一選擇器的所有規則；找不到就丟錯，避免檢查空轉通過。 */
function rule(selector: string): string {
  const hits = rules.filter((r) => r.selectors.includes(selector));
  if (hits.length === 0) throw new Error(`base.css 找不到選擇器：${selector}`);
  return hits.map((r) => r.body).join("\n");
}

/** main.login-page 在 L1 之前（c3886ef）的整條規則，逐字固定。 */
const LOGIN_RULE = `main.login-page {
  max-width: none;
  width: 100%;
  margin: 0;
  padding: 0;
  min-height: 100vh;
  display: flex;
}`;

describe("L2b R2：L1 測試力道補強", () => {
  it("rule() 找不到選擇器時直接失敗", () => {
    expect(() => rule(".no-such-selector-l2b")).toThrow(/找不到選擇器/);
  });

  it("c08：.dashboard-grid 釘住 align-items: stretch", () => {
    expect(rule(".dashboard-grid")).toMatch(/align-items:\s*stretch/);
  });

  it("c06：登入頁 main.login-page 的頂層整條規則與 L1 之前逐字相同，且只允許既有的窄螢幕覆寫 flex-direction", () => {
    const hits = rules.filter((r) => r.selectors.includes("main.login-page"));
    expect(hits.map((r) => `${r.context}|${r.body.replace(/\s+/g, " ").trim()}`)).toEqual([
      "|max-width: none; width: 100%; margin: 0; padding: 0; min-height: 100vh; display: flex;",
      "@media (max-width: 800px)|flex-direction: column;",
    ]);
    expect(css).toContain(LOGIN_RULE);
  });
  it("c09、c19：L1、L2a 新增的所有 selector 都沒有寫死顏色或圓角", () => {
    const sels = [
      ".app-chrome__main > main",
      ".dashboard-grid",
      ".dashboard-grid > .card",
      ".row-list",
      ".row-list__item",
      ".row-list__item > p",
      ".row-list__item > form",
      ".row-list__item > form label",
      ".row-list__item > form input",
      ".row-list__item > form > p",
      ".form-narrow",
      ".health-status-grid",
      ".review-table",
      ".review-table th",
      ".review-table td",
      ".review-table-wrap",
      ".review-table td.review-actions",
      ".review-table .row-actions",
      ".review-table .row-actions .btn",
      ".review-table .ip-nowrap",
      ".nowrap",
      "main.review-page",
    ];
    for (const sel of sels) {
      expect(rule(sel), sel).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|border-radius:\s*[\d.]/);
    }
  });
});

/** L1 之前（c3886ef）就存在的寫死值：主題背景紋理、主題圓點、AI 浮動鈕、對話框遮罩。逐字列出，其他一律不准。 */
const PRE_L1_HARDCODED: Record<string, string[]> = {
  '[data-theme="nordic"] body': ["rgba(120, 95, 60, 0.05)", "rgba(150, 110, 60, 0.025)"],
  '[data-theme="italian"] body': ["rgba(160, 150, 140, 0.07)", "rgba(160, 150, 140, 0.05)"],
  ".dot": ["border-radius: 50%"],
  ".dot--nordic": ["#4f6b57"],
  ".dot--italian": ["#a4472c"],
  ".ai-launch": ["#ffffff", "rgba(46, 42, 36, 0.18)"],
  ".dialog-backdrop": ["rgb(0 0 0 / 45%)"],
};

const HARDCODED = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|border-radius:\s*[\d.][^;]*/g;

describe("L2b 領航員終審 R1：整份 base.css 掃寫死顏色／圓角", () => {
  it("除了 L1 之前就有的白名單，整份 base.css 沒有寫死顏色或圓角（含 L2b 新增 selector）", () => {
    const found: Record<string, string[]> = {};
    for (const r of rules) {
      const hits = [...r.body.matchAll(HARDCODED)].map((m) => m[0].trim());
      if (hits.length > 0) found[r.selectors.join(", ")] = [...(found[r.selectors.join(", ")] ?? []), ...hits];
    }
    expect(found).toEqual(PRE_L1_HARDCODED);
  });
});

describe("L2b R3、R4、設計師小項", () => {
  it("R3：白名單判定設定卡與新增表單卡之間有間距（.form-narrow + .form-narrow margin-top 用 space token）", () => {
    expect(rule(".form-narrow + .form-narrow")).toMatch(/margin-top:\s*var\(--space-[3-5]\)/);
  });

  it("R4 跨層：.row-list__item > form 系列規則存在，且白名單列的 form 確實是 li 的直接子元素（結構由 l2bPolish.test.tsx 驗證）", () => {
    expect(rule(".row-list__item > form")).toMatch(/display:\s*flex/);
    expect(rule(".row-list__item > form label")).toMatch(/flex-direction:\s*row/);
    expect(rule(".row-list__item > form input")).toMatch(/width:\s*auto/);
  });

  it("設計師小項：待審表頭 th 左右內距用 var(--space-3)", () => {
    expect(rule(".review-table th")).toMatch(/padding-inline:\s*var\(--space-3\)/);
  });
});
