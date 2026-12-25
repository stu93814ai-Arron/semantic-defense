import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "../App";
import { AuthProvider } from "../auth";
import * as api from "../api";
import type { SessionUser } from "../roles";

const admin: SessionUser = { username: "admin1", role: "platform_admin" };

beforeEach(() => {
  vi.spyOn(api, "fetchMe").mockResolvedValue(null);
  vi.spyOn(api, "setUnauthorizedHandler").mockImplementation(() => {});
  vi.spyOn(api, "apiGet").mockResolvedValue({ status: 200, data: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("App 路由 /admin/users", () => {
  it("platform_admin 進入後渲染人員清單，不是尚無資料占位", async () => {
    vi.mocked(api.fetchMe).mockResolvedValue(admin);
    vi.mocked(api.apiGet).mockResolvedValue({
      status: 200,
      data: { items: [{ id: 1, username: "operator1", role: "operator" }] },
    });
    render(
      <MemoryRouter initialEntries={["/admin/users"]}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(screen.getByRole("navigation", { name: "主要分區" })).toBeTruthy(),
    );
    await screen.findByText(admin.username);
    const table = await screen.findByTestId("admin-users-list");
    expect(table.textContent).toMatch(/operator1/);
    expect(screen.queryByText("尚無資料")).toBeNull();
  });
});
