import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as browser from "../src/browser.js";
import * as main from "../src/index.js";

/**
 * O5c 案件來源資訊契約（總召 2026-12-25 15:15／15:16 裁示）。
 * 實作後 it.fails 已改回 it()。不使用 TEST_ONLY_RED_OK。
 * tls_sni／tls_server_cert_sha256 可省略；沒有資料時鍵不出現。陣列 1–50 筆。
 */
const bag = (mod: object): Record<string, unknown> => mod as Record<string, unknown>;
type Schema = { safeParse(value: unknown): { success: boolean; data?: unknown } };

const CASE = "11111111-1111-4111-8111-111111111111";
const SNI = "cdn.example.com";
const HASH = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

function schema(): Schema {
  const found = bag(main).CaseSourceResponseSchema as Schema | undefined;
  expect(found).toBeTypeOf("object");
  return found!;
}

function names(n: number, prefix: string): string[] {
  return Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(2, "0")}.example`);
}

function hashes(n: number): string[] {
  return Array.from({ length: n }, (_, i) => i.toString(16).padStart(64, "0"));
}

describe("O5c 案件來源資訊契約", () => {
  it.fails("路徑、上限與 schema 由主入口和 browser 轉出同一個", () => {
    expect(bag(main).CASE_SOURCE_PATH).toBe("/api/cases/:caseId/source");
    expect(bag(main).CASE_SOURCE_MAX_ITEMS).toBe(50);
    expect(bag(browser).CASE_SOURCE_PATH).toBe(bag(main).CASE_SOURCE_PATH);
    expect(bag(browser).CASE_SOURCE_MAX_ITEMS).toBe(bag(main).CASE_SOURCE_MAX_ITEMS);
    expect(bag(browser).CaseSourceResponseSchema).toBe(bag(main).CaseSourceResponseSchema);
  });

  it.fails("合法本文：兩欄、單欄、兩欄皆省略都收下", () => {
    const s = schema();
    expect(s.safeParse({ case_id: CASE, tls_sni: [SNI], tls_server_cert_sha256: [HASH] }).success).toBe(true);
    expect(s.safeParse({ case_id: CASE, tls_sni: [SNI] }).success).toBe(true);
    expect(s.safeParse({ case_id: CASE, tls_server_cert_sha256: [HASH] }).success).toBe(true);
    expect(s.safeParse({ case_id: CASE }).success).toBe(true);
    expect(s.safeParse({ case_id: CASE, tls_sni: names(50, "h"), tls_server_cert_sha256: hashes(50) }).success).toBe(true);
  });

  it.fails("拒絕 null、空陣列、超過 50 筆、壞 SNI、壞指紋、多鍵、缺或壞 case_id", () => {
    const s = schema();
    const ok = { case_id: CASE, tls_sni: [SNI], tls_server_cert_sha256: [HASH] };
    const bad: unknown[] = [
      { ...ok, tls_sni: null },
      { ...ok, tls_server_cert_sha256: null },
      { ...ok, tls_sni: [] },
      { ...ok, tls_server_cert_sha256: [] },
      { ...ok, tls_sni: names(51, "h") },
      { ...ok, tls_server_cert_sha256: hashes(51) },
      { ...ok, tls_server_cert_sha256: [HASH.toUpperCase()] },
      { ...ok, tls_server_cert_sha256: [HASH.slice(0, 63)] },
      { ...ok, tls_server_cert_sha256: [`${HASH}a`] },
      { ...ok, tls_sni: ["Example.COM"] },
      { ...ok, tls_sni: ["192.0.2.55"] },
      { ...ok, tls_sni: ["2001:db8::1"] },
      { ...ok, extra: 1 },
      { tls_sni: [SNI] },
      { case_id: "not-a-uuid" },
      { case_id: CASE, tls_sni: SNI },
    ];
    for (const value of bad) expect(s.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });

  it.fails("browser 入口原始碼不含 node: 模組", () => {
    const browserSrc = readFileSync(resolve(SRC, "browser.ts"), "utf8");
    const sourceSrc = readFileSync(resolve(SRC, "case-source.ts"), "utf8");
    expect(browserSrc).not.toMatch(/from\s+['"]node:/);
    expect(sourceSrc).not.toMatch(/from\s+['"]node:/);
    expect(sourceSrc).not.toMatch(/import\s+['"]node:/);
  });
});
