import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Role } from "../roles";
import { CASE_FACTS_ID, fullCaseFacts } from "../../test/helpers/caseFactsFixtures";

const auth = vi.hoisted(() => ({ role: null as Role | null }));
vi.mock("../auth", async (orig) => ({
  ...(await orig<typeof import("../auth")>()),
  useOptionalAuthUser: () => (auth.role ? { username: "u", role: auth.role } : null),
}));
vi.mock("../api", () => ({ apiGet: vi.fn() }));
vi.mock("../review/reviewSource", () => ({ reviewSource: { approve: vi.fn(), reject: vi.fn() } }));

import { apiGet } from "../api";
import { JudgmentDetailPage } from "./JudgmentDetailPage";

const mockedGet = vi.mocked(apiGet);
const FACTS_URL = `/api/cases/${CASE_FACTS_ID}/facts`;
const factsCalls = () => mockedGet.mock.calls.filter(([url]) => String(url).endsWith("/facts"));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  auth.role = null;
});

function setup(role: Role | null, path = `/judgments/${CASE_FACTS_ID}`): void {
  auth.role = role;
  mockedGet.mockImplementation(async (url: string) => {
    if (url.endsWith("/facts")) return { status: 200, data: fullCaseFacts() };
    if (url.endsWith("/source")) return { status: 200, data: { case_id: CASE_FACTS_ID } };
    return { status: 404, data: null, error: "case_not_found" };
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/judgments/:caseId" element={<JudgmentDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("JudgmentDetailPage 連線事實卡接線與權限守門", () => {
  it("operator 且合法 caseId：請求 /facts 並呈現連線事實，無 title 屬性", async () => {
    setup("operator");
    const card = await screen.findByTestId("case-facts");
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("ok"));
    expect(factsCalls().map(([u]) => u)).toEqual([FACTS_URL]);
    expect(card.textContent).toContain("203.0.113.42");
    expect(card.textContent).toContain("1,234 筆連線 · 56,789 封包");
    expect(card.textContent).not.toContain("尚未接線");
    expect(card.querySelectorAll("[title]").length).toBe(0);
  });

  it("platform_admin 且合法 caseId：請求 /facts 並呈現連線事實", async () => {
    setup("platform_admin");
    const card = await screen.findByTestId("case-facts");
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("ok"));
    expect(factsCalls().map(([u]) => u)).toEqual([FACTS_URL]);
    expect(card.textContent).toContain("203.0.113.42");
  });

  it.each(["app_owner", null] as const)(
    "%s：不發 /facts 請求，維持既有 7 列「尚未接線」",
    async (role) => {
      setup(role);
      await waitFor(() => expect(mockedGet).toHaveBeenCalled());
      const card = screen.getByTestId("case-facts");
      expect(factsCalls()).toHaveLength(0);
      expect(card.querySelectorAll(".case-detail__fact").length).toBe(7);
      expect(card.textContent).toContain("尚未接線");
    },
  );

  it("operator 但 caseId 不合法：不發 /facts 請求，維持「尚未接線」", async () => {
    setup("operator", "/judgments/..");
    await screen.findByTestId("empty-state");
    expect(factsCalls()).toHaveLength(0);
    expect(mockedGet).not.toHaveBeenCalled();
    expect(screen.getByTestId("case-facts").textContent).toContain("尚未接線");
  });
});
