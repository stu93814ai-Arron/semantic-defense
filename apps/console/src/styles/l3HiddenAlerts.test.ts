import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

type Rule = { selectors: string[]; body: string; where: string };

function parseRules(src: string, where: string): Rule[] {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  const stack: string[] = [];
  let buf = "";
  for (const ch of text) {
    if (ch === "{") {
      stack.push(buf.trim());
      buf = "";
    } else if (ch === "}") {
      const top = stack.pop() ?? "";
      if (top && !top.startsWith("@")) {
        out.push({ selectors: top.split(",").map((s) => s.trim().replace(/\s+/g, " ")), body: buf, where });
      }
      buf = "";
    } else {
      buf += ch;
    }
  }
  return out;
}

/** 選擇器最後一段指向 alert／status／錯誤，或以 testid、段落選到待審頁的已到期提示。 */
function targetsAlert(selector: string): boolean {
  const subject = selector.split(/\s*[>+~]\s*|\s+/).filter(Boolean).pop() ?? selector;
  if (/\[role\s*[~|^$*]?=\s*["']?(alert|status)["']?\s*\]/i.test(selector)) return true;
  if (/\[(aria-live|data-testid|class|id)\s*[~|^$*]?=\s*["']?[^"'\]]*(error|expired)/i.test(selector)) return true;
  if (/\.(error|alert)[\w-]*\b|[\w-]+__(error|alert)\b|#(error|alert)\b/i.test(selector)) return true;
  if (/^\.row-list__item\s*>\s*form\s*(>\s*p|\s+p)$/.test(selector)) return true;
  if (/^p$/.test(subject) && /\.row-list__item/.test(selector)) return true;
  // 待審頁動作欄的提示段落：.review-actions p、.row-actions p
  return /^p$/.test(subject) && /\.(review-actions|row-actions)\b/.test(selector);
}

function decls(body: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const d of body.split(";")) {
    const i = d.indexOf(":");
    if (i < 0) continue;
    m.set(d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).replace(/!important/i, "").trim().toLowerCase());
  }
  return m;
}

/** 數值（px、em、%…）≤ 門檻且 ≥ 0。 */
function tiny(v: string | undefined, limit: number): boolean {
  if (v === undefined) return false;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) && n >= 0 && n <= limit;
}

function opacityOf(v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = Number.parseFloat(v);
  if (!Number.isFinite(n)) return null;
  return v.endsWith("%") ? n / 100 : n;
}

const clipped = (d: Map<string, string>) =>
  [d.get("overflow"), d.get("overflow-x"), d.get("overflow-y")].some((v) => v === "hidden" || v === "clip");

function farOff(v: string | undefined): boolean {
  if (v === undefined || !v.startsWith("-")) return false;
  return Math.abs(Number.parseFloat(v)) >= 100;
}

function translateOff(d: Map<string, string>): boolean {
  const t = `${d.get("transform") ?? ""} ${d.get("translate") ?? ""}`;
  if (/translate/.test(t)) {
    return [...t.matchAll(/-?\d*\.?\d+(px|vw|vh|%|em|rem)/g)].some((m) => farOff(m[0]) || (/%|vw|vh/.test(m[1] ?? "") && Number.parseFloat(m[0]) <= -100));
  }
  return false;
}

const BG_TOKENS = /var\(--color-(surface|bg|background)[\w-]*\)/;

const CHECKS: [string, (d: Map<string, string>) => boolean][] = [
  ["display:none", (d) => d.get("display") === "none"],
  ["visibility:hidden", (d) => ["hidden", "collapse"].includes(d.get("visibility") ?? "")],
  ["content-visibility:hidden", (d) => d.get("content-visibility") === "hidden"],
  ["opacity 近 0", (d) => (opacityOf(d.get("opacity")) ?? 1) <= 0.05],
  ["font-size:0", (d) => tiny(d.get("font-size"), 0)],
  ["scale(0)", (d) => /\bscale(x|y)?\(\s*0/.test(d.get("transform") ?? "") || tiny(d.get("scale"), 0.05)],
  ["clip:rect(0…)", (d) => (d.get("clip") ?? "").replace(/\s/g, "").includes("rect(0")],
  ["clip-path 裁掉", (d) => {
    const c = d.get("clip-path");
    return c !== undefined && c !== "none" && /inset\(\s*(50|100)%|circle\(\s*0|ellipse\(\s*0|polygon\(\s*0/.test(c);
  }],
  ["尺寸 0 並裁切", (d) => clipped(d) && ["max-height", "height", "max-width", "width", "block-size", "inline-size"].some((k) => tiny(d.get(k), 1))],
  ["text-indent 負值", (d) => (d.get("text-indent") ?? "").startsWith("-") && !tiny(d.get("text-indent"), 0)],
  ["color:transparent", (d) => ["transparent", "rgba(0, 0, 0, 0)", "#0000"].includes(d.get("color") ?? "")],
  ["字色等於背景色", (d) => {
    const c = d.get("color");
    if (c === undefined) return false;
    const bg = d.get("background-color") ?? d.get("background");
    return (bg !== undefined && bg === c) || BG_TOKENS.test(c);
  }],
  ["translate 移出畫面", translateOff],
  ["定位移出畫面", (d) => ["absolute", "fixed", "relative", "sticky"].includes(d.get("position") ?? "") && ["left", "top", "right", "bottom", "inset", "inset-inline-start", "inset-block-start"].some((k) => farOff(d.get(k)))],
];

function hidingReason(body: string): string | null {
  const d = decls(body);
  return CHECKS.find(([, test]) => test(d))?.[0] ?? null;
}

function readAll(dir: string, exts: string[]): { path: string; text: string }[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 固定的 src 目錄
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return readAll(p, exts);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 固定的 src 目錄
    return exts.some((x) => e.name.endsWith(x)) ? [{ path: p.slice(srcDir.length + 1), text: readFileSync(p, "utf8") }] : [];
  });
}

/** TSX 行內 style={{ ... }}：把 camelCase 轉成 CSS 屬性名。 */
function inlineStyles(text: string, where: string): (Rule & { tag: string })[] {
  const out: (Rule & { tag: string })[] = [];
  for (const m of text.matchAll(/<([a-zA-Z][\w.]*)\b([^>]*?)style=\{\{([^}]*)\}\}([^>]*)>/g)) {
    const attrs = `${m[2]} ${m[4]}`;
    const body = (m[3] ?? "")
      .split(",")
      .map((x) => x.replace(/["'`]/g, "").replace(/^\s*([a-zA-Z]+)\s*:/, (_, k: string) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:`))
      .join(";");
    out.push({ selectors: [attrs], body, where, tag: m[1] ?? "" });
  }
  return out;
}

function inlineTargetsAlert(tag: string, attrs: string): boolean {
  return /role=["'{]*\s*["']?(alert|status)/.test(attrs) || /data-testid=[^>]*(expired|error)/.test(attrs) || tag === "p" && /expired/.test(attrs);
}

describe("L3 資安 L2b L1：alert 掃描器假陰性 e1–e10", () => {
  it("所有 styles/*.css 中指向 alert／錯誤／已到期提示的規則沒有隱藏寫法", () => {
    const offenders = readAll(join(srcDir, "styles"), [".css"])
      .flatMap((f) => parseRules(f.text, f.path))
      .filter((r) => r.selectors.some(targetsAlert))
      .map((r) => ({ r, why: hidingReason(r.body) }))
      .filter((x) => x.why !== null)
      .map((x) => `${x.r.where}: ${x.r.selectors.join(", ")} → ${x.why}`);
    expect(offenders).toEqual([]);
  });

  it("所有 TSX 行內 style 不得藏起 role=alert／status 或已到期提示", () => {
    const offenders = readAll(srcDir, [".tsx"])
      .filter((f) => !f.path.endsWith(".test.tsx"))
      .flatMap((f) => inlineStyles(f.text, f.path))
      .filter((s) => inlineTargetsAlert(s.tag, s.selectors[0] ?? ""))
      .map((s) => ({ s, why: hidingReason(s.body) }))
      .filter((x) => x.why !== null)
      .map((x) => `${x.s.where}: <${x.s.tag}> → ${x.why}`);
    expect(offenders).toEqual([]);
  });

  it.each([
    ["e1", '[data-testid^="expired-"]', "display: none"],
    ["e2", ".review-actions p", "display: none"],
    ["e3", '[role="alert"]', "opacity: 0%"],
    ["e4", '[role="alert"]', "clip-path: circle(0)"],
    ["e5", '[role="alert"]', "transform: translateX(-9999px)"],
    ["e6", '[role="alert"]', "color: var(--color-surface)"],
    ["e7", '[role="alert"]', "position: fixed; left: -9999px"],
    ["e8", '[role="alert"]', "width: 0; overflow: hidden"],
    ["e10", '[role="alert"]', "opacity: 0.01"],
  ])("掃描器抓得到 %s：%s { %s }", (_id, sel, body) => {
    expect(targetsAlert(sel)).toBe(true);
    expect(hidingReason(body)).not.toBeNull();
  });

  it("e9：TSX 行內 style 藏起已到期提示會被抓到", () => {
    const s = inlineStyles('<p data-testid={`expired-${item.case_id}`} role="status" style={{ display: "none" }}>', "x.tsx");
    expect(s).toHaveLength(1);
    expect(inlineTargetsAlert(s[0]?.tag ?? "", s[0]?.selectors[0] ?? "")).toBe(true);
    expect(hidingReason(s[0]?.body ?? "")).toBe("display:none");
  });

  it("不誤判：一般樣式與一般選擇器", () => {
    for (const s of [".app-sidebar", '[data-testid="theme-slot-topbar"]']) expect(targetsAlert(s), s).toBe(false);
    for (const b of ["color: var(--color-danger)", "opacity: 0.8", "transform: translateY(-2px)", "width: 100%", "position: fixed; left: 0"]) {
      expect(hidingReason(b), b).toBeNull();
    }
  });
});
