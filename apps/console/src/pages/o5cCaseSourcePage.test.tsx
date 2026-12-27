import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Role } from "../roles";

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
const ID = "11111111-1111-4111-8111-111111111111";
const SRC = `/api/cases/${ID}/source`;
const sourceCalls = () => mockedGet.mock.calls.filter(([url]) => String(url).endsWith("/source"));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  auth.role = null;
});

function setup(role: Role | null, path = `/judgments/${ID}`): void {
  auth.role = role;
  mockedGet.mockImplementation(async (url: string) =>
    url.endsWith("/source")
      ? { status: 200, data: { case_id: ID, tls_sni: ["a.example.com"], tls_server_cert_sha256: ["b".repeat(64)] } }
      : { status: 404, data: null, error: "case_not_found" },
  );
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/judgments/:caseId" element={<JudgmentDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("JudgmentDetailPage O5c 來源資訊掛載與權限", () => {
  it("operator：掛載「來源資訊」卡片並請求 /source，位置在雙欄列內、AI 助理之前", async () => {
    setup("operator");
    const card = await screen.findByTestId("case-source");
    await waitFor(() => expect(card.textContent).toContain("a.example.com"));
    expect(sourceCalls().map(([u]) => u)).toEqual([SRC]);
    const row = document.querySelector(".case-detail__row")!;
    expect(row.contains(card)).toBe(true);
    const ai = screen.getByTestId("case-ai");
    expect(ai.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("case-facts").compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("platform_admin：掛載「來源資訊」卡片並請求 /source", async () => {
    setup("platform_admin");
    const card = await screen.findByTestId("case-source");
    await waitFor(() => expect(card.textContent).toContain("a.example.com"));
    expect(sourceCalls().map(([u]) => u)).toEqual([SRC]);
  });

  it.each(["app_owner", null] as const)("%s：不掛載卡片、不發任何 /source 請求", async (role) => {
    setup(role);
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("case-source")).toBeNull();
    expect(screen.queryByText("來源資訊")).toBeNull();
    expect(sourceCalls()).toHaveLength(0);
  });

  it("operator 但 caseId 不合法：不掛載卡片、不發 /source 請求", async () => {
    setup("operator", "/judgments/..");
    await screen.findByTestId("empty-state");
    expect(screen.queryByTestId("case-source")).toBeNull();
    expect(mockedGet).not.toHaveBeenCalled();
  });
});
