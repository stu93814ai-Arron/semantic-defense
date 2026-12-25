import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { PendingCandidate } from "../review/types";
import { parseCssRules, readStyle } from "../../test/helpers/cssRules";

vi.mock("../auth", async () => (await import("../../test/helpers/reviewPageMocks")).authMock());
vi.mock("../review/reviewSource", async () => (await import("../../test/helpers/reviewPageMocks")).reviewSourceMock());

import { reviewSource } from "../review/reviewSource";
import { BlacklistReviewPage } from "./BlacklistReviewPage";

const CASE_1 = "11111111-1111-4111-8111-111111111111";
const CASE_2 = "22222222-2222-4222-8222-222222222222";
const CASE_3 = "33333333-3333-4333-8333-333333333333";

function makeCandidate(overrides: Partial<PendingCandidate> = {}): PendingCandidate {
  return {
    ip: "203.0.113.18/32",
    confidence: 0.87,
    case_id: CASE_1,
    created_at: "2026-12-25T06:51:02Z",
    hit_count: 3,
    last_hit_at: "2026-12-25T06:51:02Z",
    ...overrides,
  };
}

async function renderWith(items: PendingCandidate[]) {
  vi.mocked(reviewSource.listPending).mockResolvedValue({ ok: true, value: items });
  render(<BlacklistReviewPage nowIso="2026-12-25T07:00:00Z" />);
  if (items.length > 0) await screen.findByTestId("blacklist-pending-list");
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("B2：待審佇列 AI 手法標籤、理由正文、雙分數與橫幅狀態", () => {
  it("同表呈現完整 AI、部分 AI 與無 AI 三類列，橫幅顯示「AI 建議已接線（2／3 筆）」且第 4 欄維持「尚未接線」", async () => {
    await renderWith([
      makeCandidate({
        case_id: CASE_1,
        confidence: 0.87,
        intent_class: "port_scan",
        model_score: 0.92,
        explanation: ["短時間掃描多組敏感連接埠", "來源連線頻率顯著高於基準"],
      }),
      makeCandidate({
        case_id: CASE_2,
        confidence: 0.65,
        intent_class: "periodic_beacon",
      }),
      makeCandidate({
        case_id: CASE_3,
        confidence: 0.58,
      }),
    ]);

    expect(screen.getByTestId("review-ai-status").textContent).toBe("AI 建議已接線（2／3 筆）");

    const reason1 = screen.getByTestId(`ai-reason-${CASE_1}`);
    const tag1 = within(reason1).getByTestId(`ai-intent-${CASE_1}`);
    expect(tag1.textContent).toBe("連接埠掃描");
    const body1 = reason1.querySelector(".ai-reason-body") as HTMLElement;
    expect(body1).not.toBeNull();
    expect(body1.hasAttribute("tabindex")).toBe(false);
    expect(body1.hasAttribute("aria-label")).toBe(false);
    expect(body1.textContent).toContain("短時間掃描多組敏感連接埠");
    expect(body1.textContent).toContain("來源連線頻率顯著高於基準");
    expect(reason1.getAttribute("title")).toBeNull();
    expect(reason1.querySelector("[title]")).toBeNull();

    const rule1 = screen.getByTestId(`rule-score-${CASE_1}`);
    const model1 = screen.getByTestId(`model-score-${CASE_1}`);
    expect(rule1.textContent).toBe("規則0.87");
    expect(model1.textContent).toBe("模型0.92");
    expect(rule1.querySelector(".mono.nowrap")?.textContent).toBe("0.87");
    expect(model1.querySelector(".mono.nowrap")?.textContent).toBe("0.92");

    const reason2 = screen.getByTestId(`ai-reason-${CASE_2}`);
    expect(within(reason2).getByTestId(`ai-intent-${CASE_2}`).textContent).toBe("週期性信標");
    expect(reason2.querySelector(".ai-reason-body")).toBeNull();
    expect(reason2.textContent).not.toContain("AI 尚未啟用");

    const reason3 = screen.getByTestId(`ai-reason-${CASE_3}`);
    expect(reason3.textContent).toBe("AI 尚未啟用");
    expect(screen.queryByTestId(`model-score-${CASE_3}`)).toBeNull();
    const row3Tds = [...reason3.closest("tr")!.querySelectorAll("td")];
    expect(row3Tds[3]?.textContent).toBe("尚未接線");
    expect(row3Tds[5]?.textContent).toBe("0.58");
  });

});

describe("B2：待審佇列單欄缺席、防 XSS 與樣式規則", () => {
  it("僅 explanation 存在時只顯示理由正文，不補手法標籤或佔位符", async () => {
    await renderWith([
      makeCandidate({
        case_id: CASE_1,
        explanation: ["單一來源持續發送異常請求"],
      }),
    ]);

    expect(screen.getByTestId("review-ai-status").textContent).toBe("AI 建議已接線（1／1 筆）");
    const reason = screen.getByTestId(`ai-reason-${CASE_1}`);
    expect(reason.querySelector(".ai-intent-tag")).toBeNull();
    expect(reason.querySelector(".ai-reason-body")?.textContent).toContain("單一來源持續發送異常請求");
    expect(reason.textContent).not.toContain("AI 尚未啟用");
  });

  it("僅 model_score 存在時第 5 欄維持「AI 尚未啟用」，第 6 欄並列雙分數且橫幅計入已接線", async () => {
    await renderWith([
      makeCandidate({
        case_id: CASE_1,
        confidence: 0.71,
        model_score: 0.84,
      }),
    ]);

    expect(screen.getByTestId("review-ai-status").textContent).toBe("AI 建議已接線（1／1 筆）");
    expect(screen.getByTestId(`ai-reason-${CASE_1}`).textContent).toBe("AI 尚未啟用");
    expect(screen.getByTestId(`rule-score-${CASE_1}`).textContent).toBe("規則0.71");
    expect(screen.getByTestId(`model-score-${CASE_1}`).textContent).toBe("模型0.84");
  });

  it("未知 intent_class 純文字原樣顯示，且 explanation 含 HTML 標籤時以純文字渲染防 XSS", async () => {
    const xss = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    await renderWith([
      makeCandidate({
        case_id: CASE_1,
        intent_class: "custom_probe" as PendingCandidate["intent_class"],
        explanation: [xss],
      }),
    ]);

    const reason = screen.getByTestId(`ai-reason-${CASE_1}`);
    expect(within(reason).getByTestId(`ai-intent-${CASE_1}`).textContent).toBe("custom_probe");
    expect(reason.querySelector("img")).toBeNull();
    expect(reason.querySelector("script")).toBeNull();
    expect(reason.querySelector(".ai-reason-body")?.textContent).toBe(xss);
  });

  it("全無 AI 欄位或清單為空時橫幅維持「AI 尚未啟用」", async () => {
    await renderWith([makeCandidate({ case_id: CASE_1 })]);
    expect(screen.getByTestId("review-ai-status").textContent).toBe("AI 尚未啟用");
  });

});

describe("B2：樣式 tokens 與捲動規則", () => {
  it("base.css 套用設計師核定 tokens 與捲動／bidi 隔離規則", () => {
    const rules = parseCssRules(readStyle("base.css"), "base.css");
    const bodyOf = (sel: string) =>
      rules
        .filter((r) => r.selectors.includes(sel))
        .map((r) => r.body)
        .join("\n");

    const tag = bodyOf(".ai-intent-tag");
    expect(tag).toMatch(/display:\s*inline-block/);
    expect(tag).toMatch(/var\(--color-surface-2\)/);
    expect(tag).toMatch(/1px solid var\(--color-border\)/);
    expect(tag).toMatch(/border-radius:\s*var\(--radius-control\)/);
    expect(tag).toMatch(/color:\s*var\(--color-text\)/);
    expect(tag).toMatch(/font-size:\s*var\(--text-eyebrow\)/);

    const body = bodyOf(".ai-reason-body");
    expect(body).not.toMatch(/max-height\s*:/);
    expect(body).not.toMatch(/overflow(-y)?\s*:/);
    expect(body).not.toMatch(/scrollbar-width\s*:/);
    expect(body).toMatch(/unicode-bidi:\s*isolate/);
    expect(body).toMatch(/overflow-wrap:\s*anywhere/);

    const label = bodyOf(".confidence-label");
    expect(label).toMatch(/font-size:\s*var\(--text-eyebrow\)/);
    expect(label).toMatch(/color:\s*var\(--color-text-muted\)/);
  });
});
