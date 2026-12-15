import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "base.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const chat = readFileSync(join(dir, "../judgments/AiCaseChat.tsx"), "utf8");

function body(selector: string): string {
  for (const chunk of css.split("}")) {
    const i = chunk.indexOf("{");
    if (i < 0) continue;
    if (chunk.slice(0, i).trim() === selector) return chunk.slice(i + 1).replace(/\s+/g, " ").trim();
  }
  return "";
}

describe("F5-3a 設計師修正 1：「你」泡泡右側留出「詢問 AI」浮動鈕的位置", () => {
  it("右靠的使用者泡泡 margin-inline-end 用 --space-10（96px ≥ 浮動鈕寬約 76px＋右側 20px＋間距 16px − 泡泡右緣到視窗右緣約 57px）", () => {
    expect(body(".case-chat__msg--user")).toMatch(/margin-inline-end:\s*var\(--space-10\)/);
  });

  it("不改浮動鈕本身的位置", () => {
    expect(body(".ai-launch-wrap")).toMatch(/position:\s*fixed/);
    expect(body(".ai-launch-wrap")).toMatch(/right:\s*20px/);
  });
});

describe("F5-3a 設計師修正 2：「重送稽核」用中性色外框按鈕", () => {
  it("重送鈕帶 btn btn-neutral-outline", () => {
    expect(chat).toMatch(/className="btn btn-neutral-outline"[\s\S]*?>\s*重送稽核/);
  });

  it(".btn-neutral-outline：1px 外框用 --color-neutral（--color-border 對泡泡底色不到 3:1），背景透明，文字用主要文字色", () => {
    const b = body(".btn-neutral-outline");
    expect(b).toMatch(/border:\s*1px solid var\(--color-neutral\)/);
    expect(b).toMatch(/background:\s*transparent/);
    expect(b).toMatch(/color:\s*var\(--color-text\)/);
  });
});
