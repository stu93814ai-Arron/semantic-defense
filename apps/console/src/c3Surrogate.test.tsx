import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { PendingCandidate } from "./review/types";

vi.mock("./auth", async () => (await import("../test/helpers/reviewPageMocks")).authMock());

import { apiGet } from "./api";
import { createAdminApi } from "./review/adminApi";
import { BlacklistReviewPage } from "./pages/BlacklistReviewPage";
import { JudgmentDetailPage } from "./pages/JudgmentDetailPage";
import { reviewSource } from "./review/reviewSource";

const EMOJI = "\u{1F600}"; // 😀：UTF-16 兩個 code unit（high + low surrogate）
const RARE = "\u{20BB7}"; // 𠮷：擴充 B 區漢字，同樣是 surrogate pair

/** 是否含孤立 surrogate（high 後未接 low，或 low 前未接 high）。 */
function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

// 第 200 個 code unit（index 199）是 high surrogate → 直接 slice(0, 200) 會留下孤立 high surrogate
const splitAt200 = "錯".repeat(199) + EMOJI + "尾".repeat(10);
// 第 201 個 code unit（index 200）是 low surrogate → slice(0, 200) 剛好在完整 pair 之後
const pairEndsAt200 = "錯".repeat(198) + RARE + "尾".repeat(10);

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("C3 項目 2：surrogate-pair 安全截斷（api.ts truncateBackendMessage）", () => {
  async function apiGetError(error: string): Promise<string> {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(429, { error })));
    const r = await apiGet("/api/session/me");
    return r.error ?? "";
  }

  it("第 200 個 code unit 落在 surrogate pair 前半：不留下孤立 high surrogate", async () => {
    const out = await apiGetError(splitAt200);
    expect(hasLoneSurrogate(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out).toBe("錯".repeat(199));
  });

  it("surrogate pair 剛好在第 200 個 code unit 結束：完整保留該字", async () => {
    const out = await apiGetError(pairEndsAt200);
    expect(hasLoneSurrogate(out)).toBe(false);
    expect(out).toBe("錯".repeat(198) + RARE);
    expect(out.length).toBe(200);
  });

  it("正常 BMP 字串維持 200 上限；未超過 200 原樣保留", async () => {
    expect(await apiGetError("錯".repeat(250))).toBe("錯".repeat(200));
    expect(await apiGetError("短訊息")).toBe("短訊息");
    expect(await apiGetError("a".repeat(200))).toBe("a".repeat(200));
  });
});

describe("C3 項目 2：其他 slice(0, 200) 截斷點", () => {
  it("adminApi client_error 截斷不留下孤立 high surrogate", async () => {
    const api = createAdminApi({ fetch: async () => jsonResponse(429, { error: splitAt200 }) });
    const r = await api.approvePending("11111111-1111-4111-8111-111111111111");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(hasLoneSurrogate(r.message)).toBe(false);
      expect(r.message.length).toBeLessThanOrEqual(200);
    }
  });

  it("BlacklistReviewPage 動作失敗訊息截斷不留下孤立 high surrogate", async () => {
    const CASE = "11111111-1111-4111-8111-111111111111";
    const item: PendingCandidate = {
      ip: "203.0.113.18",
      confidence: 0.87,
      case_id: CASE,
      created_at: "2026-11-16T06:51:02Z",
      hit_count: 3,
      last_hit_at: "2026-11-16T06:51:02Z",
    };
    vi.spyOn(reviewSource, "listPending").mockResolvedValue({ ok: true, value: [item] });
    vi.spyOn(reviewSource, "approve").mockResolvedValue({ ok: false, status: 422, code: "client_error", message: splitAt200 });
    render(<BlacklistReviewPage nowIso="2026-11-16T07:00:00Z" />);
    fireEvent.click(await screen.findByTestId(`approve-${CASE}`));
    const status = await screen.findByTestId("review-status");
    await waitFor(() => expect(status.textContent).toContain("："));
    const text = (status.textContent ?? "").split("：").slice(1).join("：");
    expect(hasLoneSurrogate(text)).toBe(false);
    expect(text.length).toBeLessThanOrEqual(200);
  });

  it("JudgmentDetailPage 4xx 訊息截斷不留下孤立 high surrogate", async () => {
    vi.spyOn(await import("./api"), "apiGet");
    const { apiGet: mocked } = await import("./api");
    vi.mocked(mocked).mockResolvedValue({ status: 409, data: null, error: splitAt200 });
    render(
      <MemoryRouter initialEntries={["/judgments/case-fixture-1"]}>
        <Routes>
          <Route path="/judgments/:caseId" element={<JudgmentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const alert = await screen.findByRole("alert");
    expect(hasLoneSurrogate(alert.textContent ?? "")).toBe(false);
  });
});
