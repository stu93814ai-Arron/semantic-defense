import { afterEach, describe, expect, it } from "vitest";
import { createAdminApi, type FetchLike } from "./adminApi";
import { resetReviewSource, reviewSource } from "./reviewSource";

const VALID_BASE = {
  ip: "203.0.113.10/32",
  confidence: 0.72,
  case_id: "11111111-1111-4111-8111-111111111111",
  created_at: "2026-12-25T08:00:00Z",
  hit_count: 3,
  last_hit_at: "2026-12-25T08:05:00Z",
};

function mockJson(body: unknown): FetchLike {
  return async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
}

afterEach(() => {
  resetReviewSource();
});

describe("B2：adminApi 與 reviewSource 透傳與嚴格驗證待審 AI 欄位", () => {
  it("完整與部分選填 AI 欄位皆可正確解析並經 reviewSource 透傳", async () => {
    const items = [
      {
        ...VALID_BASE,
        intent_class: "port_scan",
        model_score: 0.89,
        explanation: ["短時間掃描多埠", "來源重複探測異常"],
      },
      {
        ...VALID_BASE,
        case_id: "22222222-2222-4222-8222-222222222222",
        intent_class: "periodic_beacon",
      },
      {
        ...VALID_BASE,
        case_id: "33333333-3333-4333-8333-333333333333",
      },
    ];
    const api = createAdminApi({ baseUrl: "", fetch: mockJson({ items }) });
    resetReviewSource(api, { VITE_DEMO_FALLBACK: "0" });

    const r = await reviewSource.listPending();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toHaveLength(3);
    expect(r.value[0]?.intent_class).toBe("port_scan");
    expect(r.value[0]?.model_score).toBe(0.89);
    expect(r.value[0]?.explanation).toEqual(["短時間掃描多埠", "來源重複探測異常"]);
    expect(r.value[1]?.intent_class).toBe("periodic_beacon");
    expect(r.value[1]?.model_score).toBeUndefined();
    expect(r.value[2]?.intent_class).toBeUndefined();
  });

  it.each([
    ["intent_class 為 null", { intent_class: null }],
    ["intent_class 非白名單值", { intent_class: "sql_injection" }],
    ["model_score 為 null", { model_score: null }],
    ["model_score 小於 0", { model_score: -0.01 }],
    ["model_score 大於 1", { model_score: 1.01 }],
    ["model_score 為字串", { model_score: "0.8" }],
    ["explanation 為 null", { explanation: null }],
    ["explanation 為空陣列", { explanation: [] }],
    ["explanation 為字串而非陣列", { explanation: "短時間掃描多埠" }],
    ["explanation 超過 4 條", { explanation: ["甲", "乙", "丙", "丁", "戊"] }],
    ["explanation 含網址定位器", { explanation: ["請檢查 https://example.com 紀錄"] }],
  ])("選填 AI 欄位不合契約時 fail-closed 拒收（%s）", async (_label, patch) => {
    const api = createAdminApi({
      baseUrl: "",
      fetch: mockJson({ items: [{ ...VALID_BASE, ...patch }] }),
    });
    const r = await api.listPending();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe("invalid_response");
  });
});
