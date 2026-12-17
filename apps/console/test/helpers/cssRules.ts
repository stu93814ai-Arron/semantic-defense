import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const stylesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "styles");

export type CssRule = { selectors: string[]; body: string; where: string };

/** L3：解析 CSS 規則（含 @media／@container 內），選擇器去掉註解並正規化空白。 */
export function parseCssRules(src: string, where = ""): CssRule[] {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: CssRule[] = [];
  const stack: string[] = [];
  let buf = "";
  for (const ch of text) {
    if (ch === "{") {
      stack.push(buf.trim().replace(/\s+/g, " "));
      buf = "";
      continue;
    }
    if (ch !== "}") {
      buf += ch;
      continue;
    }
    const top = stack.pop() ?? "";
    if (top && !top.startsWith("@")) {
      out.push({ selectors: top.split(",").map((s) => s.trim()), body: buf, where });
    }
    buf = "";
  }
  return out;
}

// eslint-disable-next-line security/detect-non-literal-fs-filename -- 固定的 styles 目錄
export const readStyle = (file: string): string => readFileSync(join(stylesDir, file), "utf8");
