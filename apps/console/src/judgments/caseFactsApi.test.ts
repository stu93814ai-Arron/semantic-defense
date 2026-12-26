import { afterEach, describe, expect, it, vi } from "vitest";
import { CASE_FACTS_ID, fullCaseFacts, noWindowCaseFacts } from "../../test/helpers/caseFactsFixtures";

vi.mock("../api", () => ({ apiGet: vi.fn() }));

import { apiGet } from "../api";
import { caseFactsPath, classifyCaseFacts, loadCaseFacts } from "./caseFactsApi";

const mockedGet = vi.mocked(apiGet);

afterEach(() => {
  vi.clearAllMocks();
});

describe("caseFactsPath", () => {
  it("合法 caseId 組出 /api/cases/:caseId/facts 並 encodeURIComponent", () => {
    expect(caseFactsPath(CASE_FACTS_ID)).toBe(`/api/cases/${CASE_FACTS_ID}/facts`);
    expect(caseFactsPath("case-1")).toBe("/api/cases/case-1/facts");
  });

  it.each(["", "..", "a/b", "a?b=1", "a#b"])("不合法 caseId（%s）回傳 null", (bad) => {
    expect(caseFactsPath(bad)).toBeNull();
  });
});

describe("classifyCaseFacts", () => {
  it("200 完整窗內資料回傳 ok 且 hasWindow=true", () => {
    const data = fullCaseFacts();
    expect(classifyCaseFacts(CASE_FACTS_ID, 200, data)).toEqual({ kind: "ok", data, hasWindow: true });
  });

  it("200 僅含 { case_id, src_ip } 回傳 ok 且 hasWindow=false", () => {
    const data = noWindowCaseFacts();
    expect(classifyCaseFacts(CASE_FACTS_ID, 200, data)).toEqual({ kind: "ok", data, hasWindow: false });
  });

  it("404 回傳 missing", () => {
    expect(classifyCaseFacts(CASE_FACTS_ID, 404, null)).toEqual({ kind: "missing" });
  });

  it.each([401, 403, 500, 502, 503, 0])("非 2xx 非 404（%s）一律 fail-closed 為 unavailable", (status) => {
    expect(classifyCaseFacts(CASE_FACTS_ID, status, { error: "secret" })).toEqual({ kind: "unavailable" });
  });

  it("2xx 但不符契約（含多餘未定義欄位如 tls_sni）fail-closed 為 contract", () => {
    expect(classifyCaseFacts(CASE_FACTS_ID, 200, { ...fullCaseFacts(), tls_sni: ["x.example"] })).toEqual({
      kind: "contract",
    });
    expect(classifyCaseFacts(CASE_FACTS_ID, 200, { case_id: CASE_FACTS_ID })).toEqual({ kind: "contract" });
    expect(classifyCaseFacts(CASE_FACTS_ID, 200, null)).toEqual({ kind: "contract" });
  });

  it("2xx 但 case_id 與請求不符 fail-closed 為 contract", () => {
    const other = fullCaseFacts({ case_id: "22222222-2222-4222-8222-222222222222" });
    expect(classifyCaseFacts(CASE_FACTS_ID, 200, other)).toEqual({ kind: "contract" });
  });
});

describe("loadCaseFacts", () => {
  it("不合法 caseId 不發網路請求並回傳 missing", async () => {
    expect(await loadCaseFacts("../bad")).toEqual({ kind: "missing" });
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it("合法 caseId 呼叫 /api/cases/:caseId/facts 並分類回應", async () => {
    const data = fullCaseFacts();
    mockedGet.mockResolvedValue({ status: 200, data });
    expect(await loadCaseFacts(CASE_FACTS_ID)).toEqual({ kind: "ok", data, hasWindow: true });
    expect(mockedGet).toHaveBeenCalledWith(`/api/cases/${CASE_FACTS_ID}/facts`);
  });

  it("網路例外 fail-closed 為 unavailable", async () => {
    mockedGet.mockRejectedValue(new Error("network down"));
    expect(await loadCaseFacts(CASE_FACTS_ID)).toEqual({ kind: "unavailable" });
  });
});
