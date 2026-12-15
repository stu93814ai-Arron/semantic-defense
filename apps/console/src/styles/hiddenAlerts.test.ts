import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const stylesDir = dirname(fileURLToPath(import.meta.url));

type Rule = { selectors: string[]; body: string; file: string };

/** 解析所有規則（含 @media／@supports 內）。 */
function parseRules(src: string, file: string): Rule[] {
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
        out.push({ selectors: top.split(",").map((s) => s.trim().replace(/\s+/g, " ")), body: buf, file });
      }
      buf = "";
    } else {
      buf += ch;
    }
  }
  return out;
}

/** 選擇器（或其最後一段）指向 alert 或錯誤訊息。 */
function targetsAlert(selector: string): boolean {
  const subject = selector.split(/\s*[>+~]\s*|\s+/).filter(Boolean).pop() ?? selector;
  if (/\[role\s*[~|^$*]?=\s*["']?(alert|status)["']?\s*\]/i.test(selector)) return true;
  if (/\[(aria-live|data-testid|class|id)\s*[~|^$*]?=\s*["']?[^"'\]]*error/i.test(selector)) return true;
  if (/\.(error|alert)[\w-]*\b|[\w-]+__(error|alert)\b|#(error|alert)\b/i.test(selector)) return true;
  // 白名單／黑名單列內表單的錯誤段落：.row-list__item > form > p
  return /^\.row-list__item\s*>\s*form\s*(>\s*p|\s+p)$/.test(selector) || /^p$/.test(subject) && /\.row-list__item/.test(selector);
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

const zero = (v: string | undefined) => v !== undefined && /^0([a-z%]*)$/.test(v);

/** 回傳把元素藏起來的宣告說明；沒有則回 null。 */
type Check = [string, (d: Map<string, string>) => boolean];

const CHECKS: Check[] = [
  ["display:none", (d) => d.get("display") === "none"],
  ["visibility:hidden", (d) => ["hidden", "collapse"].includes(d.get("visibility") ?? "")],
  ["content-visibility:hidden", (d) => d.get("content-visibility") === "hidden"],
  ["opacity:0", (d) => d.has("opacity") && Number(d.get("opacity")) === 0],
  ["font-size:0", (d) => zero(d.get("font-size"))],
  ["scale(0)", (d) => /\bscale(x|y)?\(\s*0/.test(d.get("transform") ?? "") || d.get("scale") === "0"],
  ["clip:rect(0…)", (d) => (d.get("clip") ?? "").replace(/\s/g, "").includes("rect(0")],
  ["clip-path", (d) => /inset\(\s*(50|100)%/.test(d.get("clip-path") ?? "")],
  ["max-height:0", (d) => zero(d.get("max-height")) && d.get("overflow") === "hidden"],
  ["height:0", (d) => zero(d.get("height")) && d.get("overflow") === "hidden"],
  ["max-width:0", (d) => zero(d.get("max-width")) && d.get("overflow") === "hidden"],
  ["text-indent 負值", (d) => (d.get("text-indent") ?? "").startsWith("-") && !zero(d.get("text-indent"))],
  ["color:transparent", (d) => d.get("color") === "transparent"],
  ["移出畫面", (d) => d.get("position") === "absolute" && ["left", "top", "right", "bottom"].some((k) => (d.get(k) ?? "").startsWith("-") && /[1-9]/.test(d.get(k) ?? ""))],
];

/** 回傳把元素藏起來的宣告說明；沒有則回 null。 */
function hidingReason(body: string): string | null {
  const d = decls(body);
  const hit = CHECKS.find(([, test]) => test(d));
  return hit ? hit[0] : null;
}

function allRules(): Rule[] {
  return readdirSync(stylesDir)
    .filter((f) => f.endsWith(".css"))
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 固定的 styles 目錄
    .flatMap((f) => parseRules(readFileSync(join(stylesDir, f), "utf8"), f));
}

describe("L2b 資安 Low：CSS 不得藏起 [role=alert] 或錯誤訊息", () => {
  it("掃描所有 styles/*.css：指向 alert／錯誤訊息的規則沒有任何隱藏寫法", () => {
    const offenders = allRules()
      .filter((r) => r.selectors.some(targetsAlert))
      .map((r) => ({ r, why: hidingReason(r.body) }))
      .filter((x) => x.why !== null)
      .map((x) => `${x.r.file}: ${x.r.selectors.join(", ")} → ${x.why}`);
    expect(offenders).toEqual([]);
  });

  it("掃描器本身能辨識 alert／錯誤選擇器與隱藏寫法（防止掃描空轉）", () => {
    expect(allRules().length).toBeGreaterThan(50);
    for (const s of ['[role="alert"]', "[role=alert]", ".row-list__item > form > p", '[data-testid="login-error"]', ".case-decision__error"]) {
      expect(targetsAlert(s), s).toBe(true);
    }
    for (const s of [".app-sidebar", '[data-testid="theme-slot-topbar"]']) expect(targetsAlert(s), s).toBe(false);
    for (const b of ["display: none", "visibility:hidden", "opacity: 0", "font-size:0", "height:0; overflow:hidden", "color: transparent"]) {
      expect(hidingReason(b), b).not.toBeNull();
    }
    expect(hidingReason("color: var(--color-danger)")).toBeNull();
  });
});
