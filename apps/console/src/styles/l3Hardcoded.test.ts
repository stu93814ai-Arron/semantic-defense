import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = dirname(fileURLToPath(import.meta.url));

type Rule = { selectors: string[]; body: string };

function parseRules(src: string): Rule[] {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  const stack: string[] = [];
  let buf = "";
  for (const ch of text) {
    if (ch === "{") {
      stack.push(buf.trim().replace(/\s+/g, " "));
      buf = "";
    } else if (ch === "}") {
      const top = stack.pop() ?? "";
      if (top && !top.startsWith("@")) out.push({ selectors: top.split(",").map((s) => s.trim()), body: buf });
      buf = "";
    } else {
      buf += ch;
    }
  }
  return out;
}

const NAMED =
  "aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgray|darkgreen|darkgrey|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|darkslateblue|darkslategray|darkslategrey|darkturquoise|darkviolet|deeppink|deepskyblue|dimgray|dimgrey|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gray|green|greenyellow|grey|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|lightgoldenrodyellow|lightgray|lightgreen|lightgrey|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategray|lightslategrey|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategray|slategrey|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen";

/** L3 範圍 3：L2b 的寫死值樣式，加上具名顏色與 oklch()／oklab()／lab()／lch()／hwb()／color()。 */
const HARDCODED_L3 = new RegExp(
  `#[0-9a-fA-F]{3,8}\\b|rgba?\\([^)]*\\)|hsla?\\([^)]*\\)|(?:oklch|oklab|lab|lch|hwb|color)\\([^)]*\\)|(?<![\\w-])(?:${NAMED})(?![\\w-])|border-radius:\\s*[\\d.][^;]*`,
  "gi",
);

function hardcodedIn(rules: Rule[]): Record<string, string[]> {
  const found = new Map<string, string[]>();
  for (const r of rules) {
    const hits = [...r.body.matchAll(HARDCODED_L3)].map((m) => m[0].trim());
    if (hits.length === 0) continue;
    const key = r.selectors.join(", ");
    found.set(key, [...(found.get(key) ?? []), ...hits]);
  }
  return Object.fromEntries(found);
}

/** 與 l2bPolish.test.ts 的 PRE_L1_HARDCODED 相同：L1 之前就存在的寫死值。 */
const PRE_L1_HARDCODED: Record<string, string[]> = {
  '[data-theme="nordic"] body': ["rgba(120, 95, 60, 0.05)", "rgba(150, 110, 60, 0.025)"],
  '[data-theme="italian"] body': ["rgba(160, 150, 140, 0.07)", "rgba(160, 150, 140, 0.05)"],
  ".dot": ["border-radius: 50%"],
  ".dot--nordic": ["#4f6b57"],
  ".dot--italian": ["#a4472c"],
  ".ai-launch": ["#ffffff", "rgba(46, 42, 36, 0.18)"],
  ".dialog-backdrop": ["rgb(0 0 0 / 45%)"],
};

describe("L3 範圍 3：寫死值掃描擴充", () => {
  it("整份 base.css：除了 L2b 白名單，沒有寫死顏色（含具名顏色、oklch()／lab() 等）或圓角", () => {
    const rules = parseRules(readFileSync(join(dir, "base.css"), "utf8"));
    expect(hardcodedIn(rules)).toEqual(PRE_L1_HARDCODED);
  });

  it.each([
    "color: white",
    "background: black;",
    "border-color: RED",
    "color: rebeccapurple",
    "background: oklch(0.7 0.1 200)",
    "color: lab(50% 40 59.5)",
    "color: oklab(0.5 0.1 0.1)",
    "color: lch(50% 40 30)",
    "color: hwb(0 0% 0%)",
    "color: color(display-p3 1 0 0)",
  ])("掃描器抓得到：%s", (body) => {
    expect([...body.matchAll(HARDCODED_L3)].length).toBeGreaterThan(0);
  });

  it.each(["color: var(--color-text)", "background: transparent", "white-space: nowrap", "color: inherit", "font: inherit"])(
    "不誤判：%s",
    (body) => {
      expect([...body.matchAll(HARDCODED_L3)]).toEqual([]);
    },
  );

  it("F5-3a R5：.btn-neutral-outline、.btn-neutral-outline:disabled、.case-chat__msg--user 存在，且沒有寫死顏色或圓角", () => {
    const rules = parseRules(readFileSync(join(dir, "base.css"), "utf8"));
    for (const sel of [".btn-neutral-outline", ".btn-neutral-outline:disabled", ".case-chat__msg--user"]) {
      const hits = rules.filter((r) => r.selectors.includes(sel));
      expect(hits.length, sel).toBeGreaterThan(0);
      for (const r of hits) expect([...r.body.matchAll(HARDCODED_L3)].map((m) => m[0]), sel).toEqual([]);
    }
  });
});
