import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "base.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

type Rule = { selector: string; body: string; order: number };

/** 依出現順序解析所有頂層與 at-rule 內的規則，逗號並列的選擇器拆開。 */
function allRules(): Rule[] {
  const out: Rule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let order = 0;
  for (const m of css.matchAll(re)) {
    const head = (m[1] ?? "").trim();
    if (head.startsWith("@")) continue;
    for (const selector of head.split(",")) out.push({ selector: selector.trim().replace(/\s+/g, " "), body: m[2] ?? "", order: order++ });
  }
  return out;
}

function setsPaddingBottom(body: string): boolean {
  return /(^|;|\s)padding(-bottom)?\s*:/.test(body);
}

type Spec = { id: number; cls: number; type: number };

/** 特異度；本檔規則不含 :not() 等函式型偽類。 */
function specificity(sel: string): Spec {
  return {
    id: sel.match(/#[\w-]+/g)?.length ?? 0,
    cls: sel.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g)?.length ?? 0,
    type: sel.replace(/\[[^\]]+\]/g, "").match(/(^|[\s>+~])[a-z][\w-]*/gi)?.length ?? 0,
  };
}

function cmp(a: Spec, b: Spec): number {
  return a.id - b.id || a.cls - b.cls || a.type - b.type;
}

type Compound = { tag: string; classes: string[]; plain: boolean };

/** 複合選擇器的標籤；沒寫標籤視為 *。 */
function tagOf(c: string): string {
  const m = /^(\*|[a-z][\w-]*)/i.exec(c);
  return m ? m[0].toLowerCase() : "*";
}

/** 拆複合選擇器；plain 表示只由標籤與 .class 組成。 */
function splitCompound(c: string): Compound {
  const tag = tagOf(c);
  const rest = c.slice(tag === "*" && !c.startsWith("*") ? 0 : tag.length);
  const classes = [...rest.matchAll(/\.([\w-]+)/g)].map((x) => x[1] ?? "");
  return { tag, classes, plain: rest.replace(/\.[\w-]+/g, "") === "" };
}

/** 複合選擇器能否命中 <main class="review-page">。 */
function subjectHitsMain(c: string): boolean {
  const s = splitCompound(c);
  if (!s.plain) return true;
  if (s.tag !== "*" && s.tag !== "main") return false;
  return s.classes.every((x) => x === "review-page");
}

/** 祖先複合選擇器能否是 main.review-page 的祖先（.app-chrome__main 等容器）。 */
function ancestorOk(c: string): boolean {
  const s = splitCompound(c);
  return !s.plain || (s.tag !== "main" && !s.classes.includes("review-page"));
}

/** 選擇器可能命中 main.review-page：只處理複合選擇器與 > ／後代組合；其他組合子保守視為可能命中。 */
function canHitReviewMain(sel: string): boolean {
  if (/[+~]/.test(sel)) return true;
  const parts = sel.split(/\s*>\s*|\s+/).filter(Boolean);
  const subject = parts.pop() ?? "";
  return subjectHitsMain(subject) && parts.every(ancestorOk);
}

describe("L2b 領航員 L2a 終審殘留", () => {
  it("R1：console 測試固定在 UTC 時區（拿掉 Asia/Taipei 的突變才會變紅）", () => {
    expect(process.env.TZ).toBe("UTC");
    expect(new Date("2026-11-16T06:51:02Z").getHours()).toBe(6);
  });

  it("R2：main.review-page 底部 padding 80px，且排在所有特異度相同或更低、會設定 main 底部 padding 的規則之後", () => {
    const rules = allRules();
    const target = rules.filter((r) => r.selector === "main.review-page");
    expect(target).toHaveLength(1);
    const t = target[0]!;
    expect(t.body).toMatch(/padding-bottom:\s*80px/);
    const competitors = rules.filter(
      (r) => r.selector !== "main.review-page" && canHitReviewMain(r.selector) && setsPaddingBottom(r.body),
    );
    expect(competitors.map((r) => r.selector)).toEqual(expect.arrayContaining(["main", ".app-chrome__main > main"]));
    const stronger = competitors.filter((r) => cmp(specificity(r.selector), specificity("main.review-page")) > 0);
    expect(stronger.map((r) => r.selector)).toEqual([]);
    const laterOrEqual = competitors.filter((r) => cmp(specificity(r.selector), specificity("main.review-page")) === 0 && r.order > t.order);
    expect(laterOrEqual.map((r) => r.selector)).toEqual([]);
  });
});
