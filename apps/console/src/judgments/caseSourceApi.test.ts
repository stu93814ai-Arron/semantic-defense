import { afterEach, describe, expect, it, vi } from "vitest";
import { CASE_SOURCE_PATH } from "@semantic-defense/contracts/browser";

vi.mock("../api", () => ({ apiGet: vi.fn() }));

import { apiGet } from "../api";
import { caseSourcePath, loadCaseSource } from "./caseSourceApi";

const mockedGet = vi.mocked(apiGet);
const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SNI = ["a.example.com", "very-long-subdomain.services.example.co.uk"];
const FP = ["a".repeat(64), "0123456789abcdef".repeat(4)];

afterEach(() => vi.clearAllMocks());

describe("caseSourceApi 路徑與守門", () => {
  it("以 CASE_SOURCE_PATH 組出路徑並 encodeURIComponent", () => {
    expect(CASE_SOURCE_PATH).toBe("/api/cases/:caseId/source");
    expect(caseSourcePath(ID)).toBe(`/api/cases/${ID}/source`);
    expect(caseSourcePath("case-fixture-1")).toBe("/api/cases/case-fixture-1/source");
  });

  it("不合法 caseId 不發請求", async () => {
    for (const bad of ["", ".", "..", "a/b", "a b", "a".repeat(65)]) {
      expect(caseSourcePath(bad)).toBeNull();
      expect(await loadCaseSource(bad)).toEqual({ kind: "missing" });
    }
    expect(mockedGet).not.toHaveBeenCalled();
  });
});

describe("caseSourceApi 回應分類", () => {
  const cases: [string, { status: number; data: unknown }, unknown][] = [
    ["兩欄皆有", { status: 200, data: { case_id: ID, tls_sni: SNI, tls_server_cert_sha256: FP } }, { kind: "ok", data: { case_id: ID, tls_sni: SNI, tls_server_cert_sha256: FP } }],
    ["僅 SNI", { status: 200, data: { case_id: ID, tls_sni: SNI } }, { kind: "ok", data: { case_id: ID, tls_sni: SNI } }],
    ["兩欄皆省略", { status: 200, data: { case_id: ID } }, { kind: "empty" }],
    ["401", { status: 401, data: null }, { kind: "unauthenticated" }],
    ["403", { status: 403, data: null }, { kind: "forbidden" }],
    ["404", { status: 404, data: null }, { kind: "missing" }],
    ["400", { status: 400, data: null }, { kind: "unavailable" }],
    ["429", { status: 429, data: null }, { kind: "unavailable" }],
    ["500", { status: 500, data: null }, { kind: "unavailable" }],
    ["503", { status: 503, data: null }, { kind: "unavailable" }],
    ["非 JSON（data null）", { status: 200, data: null }, { kind: "contract" }],
    ["多出欄位", { status: 200, data: { case_id: ID, src_ip: "x" } }, { kind: "contract" }],
    ["大寫 hex", { status: 200, data: { case_id: ID, tls_server_cert_sha256: ["A".repeat(64)] } }, { kind: "contract" }],
    ["超過 50 筆", { status: 200, data: { case_id: ID, tls_sni: Array.from({ length: 51 }, (_, i) => `h${i}.example.com`) } }, { kind: "contract" }],
    ["case_id 不符", { status: 200, data: { case_id: OTHER, tls_sni: SNI } }, { kind: "contract" }],
  ];
  it.each(cases)("%s", async (_name, res, want) => {
    mockedGet.mockResolvedValue(res);
    expect(await loadCaseSource(ID)).toEqual(want);
    expect(mockedGet).toHaveBeenCalledWith(`/api/cases/${ID}/source`);
  });

  it("無法連線（fetch 拋錯）歸類為 unavailable，不外洩錯誤", async () => {
    mockedGet.mockRejectedValue(new TypeError("Failed to fetch secret-detail"));
    expect(await loadCaseSource(ID)).toEqual({ kind: "unavailable" });
  });
});
