import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as browser from "../src/browser.js";
import * as main from "../src/index.js";

/**
 * 連線事實契約（軟體大總召 2026-12-26 12:35，ask-jntz3a）。
 * 實作後 it.fails 已改回 it()。不使用 TEST_ONLY_RED_OK。
 * 可省略欄沒有資料時鍵不出現（不回 null）。陣列 1–50 筆。
 * 不得出現 tls_sni／tls_server_cert_sha256／resolved_by。
 */
const bag = (mod: object): Record<string, unknown> => mod as Record<string, unknown>;
type Schema = { safeParse(value: unknown): { success: boolean; data?: unknown } };

const CASE = "11111111-1111-4111-8111-111111111111";
const SRC_IP = "203.0.113.10";
const START = "2026-11-09T00:00:00.000Z";
const END = "2026-11-09T00:05:00.000Z";
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

function schema(): Schema {
  const found = bag(main).CaseFactsResponseSchema as Schema | undefined;
  expect(found).toBeTypeOf("object");
  return found!;
}

function ips(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `9.9.9.${i + 1}`);
}

function ports(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i + 1);
}

const BASE = { case_id: CASE, src_ip: SRC_IP };
const ONE = {
  ...BASE, window_start: START, window_end: END, flow_count: 1, packet_count: 2,
  bytes_out: 10, bytes_in: 1, dst_ips: ["9.9.9.9"], dst_ports: [443],
  distinct_dst_ips: 1, distinct_dst_ports: 1, distinct_apps: 1,
};
const TWO = {
  ...ONE, flow_count: 2, packet_count: 4, bytes_out: 20, bytes_in: 2,
  interval_median_ms: 10, interval_min_ms: 10, interval_max_ms: 10,
};

describe("連線事實契約", () => {
  it("路徑、上限與 schema 由主入口和 browser 轉出同一個", () => {
    expect(bag(main).CASE_FACTS_PATH).toBe("/api/cases/:caseId/facts");
    expect(bag(main).CASE_FACTS_MAX_ITEMS).toBe(50);
    expect(bag(browser).CASE_FACTS_PATH).toBe(bag(main).CASE_FACTS_PATH);
    expect(bag(browser).CASE_FACTS_MAX_ITEMS).toBe(bag(main).CASE_FACTS_MAX_ITEMS);
    expect(bag(browser).CaseFactsResponseSchema).toBe(bag(main).CaseFactsResponseSchema);
  });

  it("合法本文：只有 case_id+src_ip、單一流省略間隔、兩流含間隔都收下", () => {
    const s = schema();
    expect(s.safeParse(BASE).success).toBe(true);
    expect(s.safeParse(ONE).success).toBe(true);
    expect(s.safeParse(TWO).success).toBe(true);
    expect(s.safeParse({ ...TWO, dst_ips: ips(50), dst_ports: ports(50), distinct_dst_ips: 51, distinct_dst_ports: 51 }).success).toBe(true);
  });

  it("拒絕 null、未知鍵、TLS 欄、resolved_by、超過 50、壞 IP、缺鍵、半套可省略欄", () => {
    const s = schema();
    const bad: unknown[] = [
      { ...TWO, window_start: null }, { ...TWO, dst_ips: null }, { ...TWO, interval_median_ms: null },
      { ...TWO, tls_sni: ["cdn.example.com"] }, { ...TWO, tls_server_cert_sha256: ["ab".repeat(32)] },
      { ...TWO, resolved_by: "operator1" }, { ...TWO, extra: 1 },
      { ...TWO, dst_ips: ips(51), distinct_dst_ips: 51 }, { ...TWO, dst_ports: ports(51), distinct_dst_ports: 51 },
      { ...TWO, dst_ips: [] }, { ...TWO, dst_ports: [] },
      { ...BASE, src_ip: "203.0.113.10/32" }, { ...BASE, src_ip: "" },
      { src_ip: SRC_IP }, { case_id: "not-a-uuid", src_ip: SRC_IP },
      { ...BASE, window_start: START }, { ...ONE, interval_median_ms: 10 },
      { ...ONE, flow_count: 2, interval_min_ms: 10, interval_max_ms: 10 }, { ...ONE, flow_count: 0 },
      { ...TWO, window_end: START }, { ...TWO, dst_ports: [70000] },
    ];
    for (const value of bad) expect(s.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });

  it("browser 入口與 case-facts 原始碼不含 node: 模組", () => {
    const browserSrc = readFileSync(resolve(SRC, "browser.ts"), "utf8");
    const factsSrc = readFileSync(resolve(SRC, "case-facts.ts"), "utf8");
    expect(browserSrc).not.toMatch(/from\s+['"]node:/);
    expect(factsSrc).not.toMatch(/from\s+['"]node:/);
    expect(factsSrc).not.toMatch(/import\s+['"]node:/);
    expect(factsSrc).not.toMatch(/tls_sni|tls_server_cert_sha256|resolved_by/);
  });
});
