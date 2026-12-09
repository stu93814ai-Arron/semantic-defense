/**
 * C2：補 reviewSource.ts 尚未被測到的方法（listActive、updateThresholds、updateWhitelist、deleteWhitelist、withdraw，
 * 以及 write／readList／getThresholds 的 demo 模式分支）。只新增測試，不改 reviewSource.ts 與既有斷言。
 * 時間相關：listActive 以 nowIso() 過濾到期項目，本檔一律用 vi.useFakeTimers + setSystemTime 固定時間，不依賴真實時鐘。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_API_PATHS } from "@semantic-defense/contracts/browser";
import { createAdminApi } from "./adminApi";
import { resetDemoStoreForTests, seedFixturesForTests } from "./demoStore";
import { resetReviewSource, reviewSource } from "./reviewSource";

const NOW = "2026-12-01T00:00:00.000Z";
const CODE = { 404: "not_found", 403: "forbidden", 503: "backend_unreachable" } as const;
const codeOf = (r: { ok: boolean; code?: string }) => (r.ok ? "ok" : r.code);

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function useApi(handler: Handler, flag?: "1") {
  const calls: { url: string; method: string }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return handler(String(input), init);
  });
  resetReviewSource(createAdminApi({ fetch }), flag ? { VITE_DEMO_FALLBACK: flag } : {});
  return calls;
}

const apiOk = (body: unknown): Handler => () => json(200, body);
const apiStatus = (status: number, body: unknown = { error: "fixture-error" }): Handler => () => json(status, body);

const entry = (id: string, n: number, over: Record<string, unknown> = {}) => ({
  entry_id: id,
  ip: `203.0.113.${n}`,
  source: "manual" as const,
  confidence: 0.5,
  case_id: "11111111-1111-4111-8111-111111111111",
  created_at: "2026-11-05T00:00:00Z",
  expires_at: "2099-01-01T00:00:00Z",
  approved_by: "operator1",
  approved_at: "2026-11-05T01:00:00Z",
  revoked_at: null,
  ...over,
});

const MANUAL_ACTIVE = entry("11111111-1111-4111-8111-111111111101", 1);
const AUTO_ACTIVE = entry("22222222-2222-4222-8222-222222222202", 2, { source: "auto", approved_by: "system:auto" });
const EXPIRED = entry("33333333-3333-4333-8333-333333333303", 3, { expires_at: "2026-11-20T00:00:00Z" });
const REVOKED = entry("44444444-4444-4444-8444-444444444404", 4, { revoked_at: "2026-11-06T00:00:00Z" });
const LIST = { items: [MANUAL_ACTIVE, AUTO_ACTIVE, EXPIRED, REVOKED] };

const ALLOW = {
  entry_id: "33333333-3333-4333-8333-333333333333",
  cidr: "203.0.113.0/24",
  reason: "reason-fixture",
  created_by: "admin1",
  created_at: "2026-11-05T00:00:00Z",
  expires_at: null,
};
const TH = { case: 0.6, auto: 0.95 };

beforeEach(() => {
  seedFixturesForTests();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  resetDemoStoreForTests();
  resetReviewSource();
});

async function enterDemoMode() {
  // 旗標開啟且讀取 404 → 進入 demo 模式
  await reviewSource.listWhitelist();
  expect(reviewSource.isDemo()).toBe(true);
}

describe("C2 reviewSource.listActive", () => {
  it("API 成功：依固定時間過濾已到期／已撤回，並依 filter 篩選來源", async () => {
    for (const [filter, ids] of [
      ["all", [MANUAL_ACTIVE.entry_id, AUTO_ACTIVE.entry_id]],
      ["auto", [AUTO_ACTIVE.entry_id]],
      ["manual", [MANUAL_ACTIVE.entry_id]],
    ] as const) {
      resetDemoStoreForTests();
      resetReviewSource();
      seedFixturesForTests();
      const calls = useApi(apiOk(LIST));
      const r = await reviewSource.listActive(filter);
      expect(r).toMatchObject({ ok: true });
      if (r.ok) expect(r.value.map((e) => e.entry_id)).toEqual(ids);
      expect(calls.map((c) => c.url)).toEqual([ADMIN_API_PATHS.blacklist]);
    }
  });

  it("未給 filter 時預設 all", async () => {
    useApi(apiOk(LIST));
    const r = await reviewSource.listActive();
    expect(r.ok && r.value.map((e) => e.entry_id)).toEqual([MANUAL_ACTIVE.entry_id, AUTO_ACTIVE.entry_id]);
  });

  it("把固定時間推到到期時間之後，該項目被排除（時鐘由測試注入）", async () => {
    useApi(apiOk({ items: [MANUAL_ACTIVE] }));
    vi.setSystemTime(new Date("2026-11-10T00:00:00Z"));
    const before = await reviewSource.listActive();
    expect(before.ok && before.value).toHaveLength(1);
    useApi(apiOk({ items: [MANUAL_ACTIVE] }));
    vi.setSystemTime(new Date("2099-06-01T00:00:00Z"));
    const after = await reviewSource.listActive();
    expect(after.ok && after.value).toHaveLength(0);
  });

  it("旗標開啟且 404：回退 demo 的已上榜資料並進入 demo 模式；之後不再打 API", async () => {
    const calls = useApi(apiStatus(404), "1");
    const r = await reviewSource.listActive();
    expect(r.ok && r.value.map((e) => e.entry_id)).toEqual(["list-auto-1"]);
    expect(reviewSource.isDemo()).toBe(true);
    const again = await reviewSource.listActive("auto");
    expect(again.ok && again.value.map((e) => e.entry_id)).toEqual(["list-auto-1"]);
    expect(calls).toHaveLength(1);
  });

  it("旗標關閉的 404、403、5xx 原樣回錯誤，不回退 demo", async () => {
    for (const status of [404, 403, 503]) {
      resetDemoStoreForTests();
      resetReviewSource();
      useApi(apiStatus(status));
      const r = await reviewSource.listActive();
      expect(r.ok).toBe(false);
      // R3（資安）：也斷言錯誤 code 與 status，不只 ok=false。
      expect(r).toMatchObject({ ok: false, status, code: CODE[status as keyof typeof CODE] });
      expect(reviewSource.isDemo()).toBe(false);
    }
    expect(reviewSource.isUnreachable()).toBe(true);
  });

  it("已在 api 模式後出現 404：不回退 demo（mode=api 不走回退）", async () => {
    let status = 200;
    useApi(() => (status === 200 ? json(200, LIST) : json(404, { error: "x" })), "1");
    expect((await reviewSource.listActive()).ok).toBe(true);
    status = 404;
    const r = await reviewSource.listActive();
    expect(r.ok).toBe(false);
    expect(reviewSource.isDemo()).toBe(false);
  });
});

describe("C2 reviewSource 寫入類方法（updateThresholds／updateWhitelist／deleteWhitelist／withdraw）", () => {
  it("API 成功：各自打對應端點並回傳結果", async () => {
    const calls = useApi((url) => (url.includes("blacklist") ? json(200, MANUAL_ACTIVE) : url.includes("thresholds") ? json(200, TH) : json(200, ALLOW)));
    const t = await reviewSource.updateThresholds(TH, "admin1");
    expect(t.ok && t.value).toEqual(TH);
    const u = await reviewSource.updateWhitelist(ALLOW.entry_id, { reason: "new-reason-fixture", expires_at: null }, "admin1");
    expect(u.ok && u.value).toEqual(ALLOW);
    const d = await reviewSource.deleteWhitelist(ALLOW.entry_id, "admin1");
    expect(d.ok).toBe(true);
    const w = await reviewSource.withdraw(MANUAL_ACTIVE.entry_id, "operator1");
    expect(w.ok && w.value).toEqual(MANUAL_ACTIVE);
    expect(calls.map((c) => c.method)).toEqual(["PUT", "PATCH", "DELETE", "POST"]);
    expect(calls[0]?.url).toBe(ADMIN_API_PATHS.thresholds);
  });

  it("API 失敗（403／503）：原樣回傳錯誤，不回退 demo", async () => {
    for (const status of [403, 503]) {
      resetDemoStoreForTests();
      resetReviewSource();
      useApi(apiStatus(status), "1");
      for (const call of [
        () => reviewSource.updateThresholds(TH, "admin1"),
        () => reviewSource.updateWhitelist(ALLOW.entry_id, { reason: "r", expires_at: null }, "admin1"),
        () => reviewSource.deleteWhitelist(ALLOW.entry_id, "admin1"),
        () => reviewSource.withdraw(MANUAL_ACTIVE.entry_id, "operator1"),
      ]) {
        const r = await call();
        expect(r.ok).toBe(false);
        // R3：寫入類錯誤也斷言 code／status。
        expect(codeOf(r)).toBe(status === 403 ? "forbidden" : "backend_unreachable");
        expect(r).toMatchObject({ ok: false, status });
      }
      expect(reviewSource.isDemo()).toBe(false);
    }
  });

  it("旗標開啟且寫入 404：回退 demoStore 的寫入", async () => {
    // R1（資安）：calls 必須接到 useApi 的 fetch 記錄器；進入 demo 的 createWhitelist 已打 1 次 API，之後以增量 n0 比對。
    const calls = useApi(apiStatus(404), "1");
    const added = await reviewSource.createWhitelist({ cidr: "198.51.100.0/24", reason: "added-fixture", expires_at: null }, "admin1");
    expect(added.ok).toBe(true);
    expect(reviewSource.isDemo()).toBe(true);
    const n0 = calls.length;
    expect(n0).toBe(1);
    const t = await reviewSource.updateThresholds(TH, "admin1");
    expect(t.ok).toBe(true);
    expect(calls).toHaveLength(n0);
    const listed = await reviewSource.listWhitelist();
    const id = listed.ok ? listed.value.find((i) => i.reason === "added-fixture")?.entry_id : undefined;
    expect(id).toBeDefined();
    const u = await reviewSource.updateWhitelist(id ?? "", { reason: "updated-fixture", expires_at: null }, "admin1");
    expect(u.ok).toBe(true);
    expect(await reviewSource.listWhitelist()).toMatchObject({ ok: true, value: [{ reason: "updated-fixture" }] });
    const d = await reviewSource.deleteWhitelist(id ?? "", "admin1");
    expect(d.ok).toBe(true);
    const w = await reviewSource.withdraw("list-auto-1", "operator1");
    expect(w.ok).toBe(true);
    const active = await reviewSource.listActive();
    expect(active.ok ? active.value : "error").toEqual([]);
    expect(calls).toHaveLength(n0);
  });
});

describe("C2 reviewSource 讀取類方法的 demo 模式分支", () => {
  it("demo 模式下 listPending／listWhitelist／getThresholds 直接讀 demoStore，不再打 API", async () => {
    const calls = useApi(apiStatus(404), "1");
    await enterDemoMode();
    const pending = await reviewSource.listPending();
    expect(pending.ok && pending.value.length).toBeGreaterThan(0);
    const white = await reviewSource.listWhitelist();
    expect(white).toEqual({ ok: true, value: [] });
    const th = await reviewSource.getThresholds();
    expect(th.ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("getThresholds：API 成功回 API 值；旗標開啟且 404 回 demo 值；5xx 原樣回錯", async () => {
    useApi(apiOk(TH));
    expect(await reviewSource.getThresholds()).toEqual({ ok: true, value: TH });
    resetReviewSource();
    useApi(apiStatus(404), "1");
    const demo = await reviewSource.getThresholds();
    expect(demo.ok).toBe(true);
    expect(reviewSource.isDemo()).toBe(true);
    resetReviewSource();
    useApi(apiStatus(503));
    expect((await reviewSource.getThresholds()).ok).toBe(false);
  });
});

describe("C2 reviewSource.putAutoList", () => {
  it("成功：回傳 API 值、打 PUT autoList，且不標示不可達（涵蓋 if (!r.ok) 的成功分支）", async () => {
    const calls = useApi(apiOk({ enabled: true }));
    const r = await reviewSource.putAutoList({ enabled: true });
    expect(r).toEqual({ ok: true, value: { enabled: true } });
    expect(calls.map((c) => [c.url, c.method])).toEqual([[ADMIN_API_PATHS.autoList, "PUT"]]);
    expect(reviewSource.isUnreachable()).toBe(false);
  });

  it("失敗：原樣回傳錯誤 code（403 → forbidden）", async () => {
    useApi(apiStatus(403));
    const r = await reviewSource.putAutoList({ enabled: false });
    expect(r).toMatchObject({ ok: false, status: 403, code: "forbidden" });
  });
});
