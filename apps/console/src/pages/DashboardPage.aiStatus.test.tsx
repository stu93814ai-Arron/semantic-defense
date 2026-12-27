// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { SessionUser } from "../roles";
import { useOptionalAuthUser } from "../auth";
import { fetchIntentStatus, type IntentStatusResult } from "../judgments/intentStatusApi";
import {
  makeDisabledIntentStatus,
  makeEnabledFakeIntentStatus,
  makeEnabledRealIntentStatus,
} from "../../test/helpers/b4Fixtures";
import { DashboardPage } from "./DashboardPage";

vi.mock("../auth", () => ({
  useOptionalAuthUser: vi.fn(),
}));

vi.mock("../api", () => ({
  apiGet: vi.fn(async () => ({ status: 200, data: { received: 0, last_received_at: null } })),
}));

import { apiGet } from "../api";

vi.mock("../review/reviewSource", () => ({
  reviewSource: {
    isDemo: () => false,
    listPending: vi.fn(() => Promise.resolve({ ok: true, value: [] })),
    listActive: vi.fn(() => Promise.resolve({ ok: true, value: [] })),
  },
}));

vi.mock("../judgments/intentStatusApi", async () => {
  const actual = await vi.importActual<typeof import("../judgments/intentStatusApi")>(
    "../judgments/intentStatusApi",
  );
  return {
    ...actual,
    fetchIntentStatus: vi.fn(),
  };
});

const OPERATOR: SessionUser = { username: "op1", role: "operator" };
const ADMIN: SessionUser = { username: "adm1", role: "platform_admin" };
const OWNER: SessionUser = { username: "own1", role: "app_owner" };
const NOW = "2026-12-26T00:00:00Z";

function renderDashAs(user: SessionUser | null) {
  vi.mocked(useOptionalAuthUser).mockReturnValue(user);
  return render(<DashboardPage nowIso={NOW} />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(apiGet).mockResolvedValue({
    status: 200,
    data: { received: 0, last_received_at: null },
  });
});

describe("DashboardPage dashboard-ai 角色守門", () => {
  it.each([
    ["未登入", null],
    ["app_owner", OWNER],
  ])("非值勤角色（%s）不呼叫 fetchIntentStatus，維持原「AI 尚未啟用」標題", async (_label, user) => {
    renderDashAs(user);
    await waitFor(() => expect(screen.getByTestId("dashboard-pending").textContent).toMatch(/\b0\b/));
    expect(fetchIntentStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId("dashboard-ai").textContent).toBe("AI 尚未啟用");
  });

  it("platform_admin 會讀取 AI 引擎狀態", async () => {
    vi.mocked(fetchIntentStatus).mockResolvedValue({
      status: "ok",
      value: makeDisabledIntentStatus(),
    });
    renderDashAs(ADMIN);
    await screen.findByTestId("dashboard-ai-tag");
    expect(fetchIntentStatus).toHaveBeenCalledTimes(1);
  });
});

describe("DashboardPage dashboard-ai（operator）", () => {
  it("enabled: true 且 kind=fake 時顯示「AI 引擎狀態」、已啟用標籤、.badge-fake、模型名稱與版本（無 title）", async () => {
    vi.mocked(fetchIntentStatus).mockResolvedValue({
      status: "ok",
      value: makeEnabledFakeIntentStatus(),
    });
    renderDashAs(OPERATOR);

    const tag = await screen.findByTestId("dashboard-ai-tag");
    expect(fetchIntentStatus).toHaveBeenCalledTimes(1);
    const card = screen.getByTestId("dashboard-ai");
    expect(card.querySelector("h2")?.textContent).toBe("AI 引擎狀態");
    expect(tag.textContent).toBe("已啟用");
    expect(tag.getAttribute("data-tone")).toBe("success");
    expect(screen.getByTestId("fake-model-badge").className).toContain("badge-fake");

    const idEl = screen.getByTestId("dashboard-ai-model-id");
    const verEl = screen.getByTestId("dashboard-ai-model-version");
    expect(idEl.textContent).toBe("fake-intent-local-v1");
    expect(verEl.textContent).toBe("1.0.0-test");
    expect(idEl.className).toContain("mono");
    expect(verEl.className).toContain("mono");
    expect(idEl.getAttribute("title")).toBeNull();
    expect(verEl.getAttribute("title")).toBeNull();
  });

  it("enabled: true 且 kind=grok 時不顯示假模型徽章", async () => {
    vi.mocked(fetchIntentStatus).mockResolvedValue({
      status: "ok",
      value: makeEnabledRealIntentStatus(),
    });
    renderDashAs(OPERATOR);
    await screen.findByTestId("dashboard-ai-tag");
    expect(screen.queryByTestId("fake-model-badge")).toBeNull();
    expect(screen.getByTestId("dashboard-ai-model-id").textContent).toBe("grok-intent-classifier");
  });

  it("enabled: false 時顯示「未啟用」neutral 標籤與說明，不捏造計數", async () => {
    vi.mocked(fetchIntentStatus).mockResolvedValue({
      status: "ok",
      value: makeDisabledIntentStatus(),
    });
    renderDashAs(OPERATOR);
    const tag = await screen.findByTestId("dashboard-ai-tag");
    expect(tag.textContent).toBe("未啟用");
    expect(tag.getAttribute("data-tone")).toBe("neutral");
    expect(screen.getByTestId("dashboard-ai").textContent).toContain("AI 意圖引擎尚未啟用");
    expect(screen.queryByTestId("fake-model-badge")).toBeNull();
  });

});

describe("DashboardPage dashboard-ai 載入、錯誤與卸載防護", () => {
  it("載入中顯示「載入中…」，失敗時 fail-closed 顯示 role=alert 且不阻擋其餘卡片", async () => {
    let resolveReq!: (v: IntentStatusResult) => void;
    vi.mocked(fetchIntentStatus).mockReturnValueOnce(
      new Promise<IntentStatusResult>((r) => {
        resolveReq = r;
      }),
    );
    renderDashAs(OPERATOR);
    expect(screen.getByTestId("dashboard-ai").textContent).toContain("載入中…");
    await waitFor(() => expect(screen.getByTestId("dashboard-pending").textContent).toMatch(/\b0\b/));

    resolveReq({ status: "err", message: "AI 引擎狀態無法取得" });
    await waitFor(() =>
      expect(screen.getByTestId("dashboard-ai").querySelector("[role=alert]")?.textContent).toBe(
        "AI 引擎狀態無法取得",
      ),
    );
    expect(screen.getByTestId("dashboard-listed").textContent).toMatch(/\b0\b/);
  });

  it("fetchIntentStatus reject 時 fail-closed，且卸載後 resolve 不寫入狀態", async () => {
    vi.mocked(fetchIntentStatus).mockRejectedValueOnce(new Error("boom"));
    renderDashAs(OPERATOR);
    await waitFor(() =>
      expect(screen.getByTestId("dashboard-ai").querySelector("[role=alert]")?.textContent).toBe(
        "AI 引擎狀態無法取得",
      ),
    );
    cleanup();

    let resolveReq!: (v: IntentStatusResult) => void;
    vi.mocked(fetchIntentStatus).mockReturnValueOnce(
      new Promise<IntentStatusResult>((r) => {
        resolveReq = r;
      }),
    );
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { unmount } = renderDashAs(OPERATOR);
    unmount();
    resolveReq({ status: "ok", value: makeDisabledIntentStatus() });
    await Promise.resolve();
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });
});

describe("DashboardPage 鏡像流量時間", () => {
  it("最近一筆改顯示台北時間 YYYY-MM-DD HH:mm，並保留已收到筆數", async () => {
    vi.mocked(fetchIntentStatus).mockResolvedValue({
      status: "ok",
      value: makeDisabledIntentStatus(),
    });
    vi.mocked(apiGet).mockResolvedValue({
      status: 200,
      data: { received: 44, last_received_at: "2026-12-27T07:16:41.130Z" },
    });
    renderDashAs(OPERATOR);
    expect(await screen.findByTestId("dashboard-flows-text")).toHaveProperty(
      "textContent",
      "已收到 44 筆鏡像流量，最近一筆 2026-12-27 15:16",
    );
    expect(screen.getByTestId("dashboard-flows-text").textContent).not.toContain("T07:16:41");
  });
});
