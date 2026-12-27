import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ADMIN_API_PATHS } from "@semantic-defense/contracts/browser";
import { titleFor } from "../roles";
import { AdminUsersPage } from "./AdminUsersPage";

vi.mock("../api", () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

import { apiGet, apiPost } from "../api";

const mockedGet = vi.mocked(apiGet);
const mockedPost = vi.mocked(apiPost);

const USERS = {
  items: [
    { id: 1, username: "operator1", role: "operator" },
    { id: 2, username: "owner1", role: "app_owner" },
    { id: 4, username: "admin1", role: "platform_admin" },
  ],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function ok(data: unknown) {
  mockedGet.mockResolvedValue({ status: 200, data } as Awaited<ReturnType<typeof apiGet>>);
}

describe("AdminUsersPage 載入與清單（W1d-2；總召 2026-12-14 13:31 Q4）", () => {
  it("尚未回應時顯示「載入中…」，並打 GET /api/admin/users", async () => {
    mockedGet.mockReturnValue(new Promise(() => {}));
    render(<AdminUsersPage />);
    expect(screen.getByText("載入中…")).toBeTruthy();
    expect(mockedGet).toHaveBeenCalledWith(ADMIN_API_PATHS.adminUsers);
  });

  it("成功且有資料：語意表格呈現 id、username 與中文角色，不含 hash", async () => {
    ok(USERS);
    render(<AdminUsersPage />);
    const table = await screen.findByTestId("admin-users-list");
    expect(table.tagName).toBe("TABLE");
    expect([...table.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual([
      "編號", "帳號", "角色",
    ]);
    const rows = [...table.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toMatch(/1/);
    expect(rows[0]?.textContent).toMatch(/operator1/);
    expect(rows[0]?.textContent).toMatch(/值班/);
    expect(rows[1]?.textContent).toMatch(/應用負責人/);
    expect(rows[2]?.textContent).toMatch(/平台管理員/);
    expect(document.body.textContent).not.toMatch(/password_hash|argon2|pass-admin-1/i);
    expect(screen.getByRole("heading", { level: 1, name: titleFor("/admin/users") })).toBeTruthy();
  });

  it("表頭 th 都標 scope=col", async () => {
    ok(USERS);
    render(<AdminUsersPage />);
    const table = await screen.findByTestId("admin-users-list");
    expect([...table.querySelectorAll("thead th")].map((th) => th.getAttribute("scope"))).toEqual([
      "col", "col", "col",
    ]);
  });

  it("username 以文字呈現，不當 HTML 插入", async () => {
    const username = "<img src=x onerror=alert(1)>";
    ok({ items: [{ id: 1, username, role: "operator" }] });
    render(<AdminUsersPage />);
    const table = await screen.findByTestId("admin-users-list");
    const cell = table.querySelector("tbody tr td:nth-child(2)");
    expect(cell?.textContent).toBe(username);
    expect(table.querySelector("img")).toBeNull();
    expect(table.innerHTML).toContain("&lt;img");
  });

  it("成功但 items 為空：顯示「尚無人員資料」空態", async () => {
    ok({ items: [] });
    render(<AdminUsersPage />);
    await waitFor(() => expect(screen.getByTestId("empty-state")).toBeTruthy());
    expect(screen.getByTestId("empty-state").textContent).toMatch(/尚無人員資料/);
    expect(screen.queryByTestId("admin-users-list")).toBeNull();
  });
});

describe("AdminUsersPage 權限與 fail-closed", () => {
  it("401 顯示「未登入」，不提供重試、不顯示空態", async () => {
    mockedGet.mockResolvedValue({ status: 401, data: null });
    render(<AdminUsersPage />);
    await waitFor(() => expect(screen.getByText("未登入")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });

  it("403 顯示「權限不足」，不提供重試、不顯示空態", async () => {
    mockedGet.mockResolvedValue({ status: 403, data: null });
    render(<AdminUsersPage />);
    await waitFor(() => expect(screen.getByText("權限不足")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });

  it("500 顯示錯誤與「重試」，不洩漏細節；重試可恢復清單", async () => {
    mockedGet.mockResolvedValueOnce({ status: 500, data: null, error: "伺服器錯誤 stack-secret" });
    render(<AdminUsersPage />);
    expect(await screen.findByRole("button", { name: "重試" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/無法載入|錯誤|無法連線/);
    expect(document.body.textContent).not.toMatch(/stack-secret|伺服器錯誤/);
    ok(USERS);
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await screen.findByTestId("admin-users-list");
    expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
  });

  it("按重試後回到載入中，第二次回應前不留重試鈕", async () => {
    mockedGet.mockResolvedValueOnce({ status: 500, data: null });
    render(<AdminUsersPage />);
    expect(await screen.findByRole("button", { name: "重試" })).toBeTruthy();
    let resolveGet: (v: Awaited<ReturnType<typeof apiGet>>) => void = () => {};
    mockedGet.mockReturnValue(new Promise((resolve) => { resolveGet = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    expect(screen.getByText("載入中…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
    resolveGet({ status: 200, data: USERS } as Awaited<ReturnType<typeof apiGet>>);
    await screen.findByTestId("admin-users-list");
  });

  it("4xx、網路中斷與畸形回應皆 fail-closed 並可重試", async () => {
    mockedGet.mockResolvedValueOnce({ status: 400, data: null, error: "bad-request-secret" });
    render(<AdminUsersPage />);
    expect(await screen.findByRole("button", { name: "重試" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/bad-request-secret/);
    cleanup();

    mockedGet.mockRejectedValueOnce(new Error("network-secret"));
    render(<AdminUsersPage />);
    expect(await screen.findByRole("button", { name: "重試" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/network-secret/);
    cleanup();

    ok({ items: [{ id: 1, username: "operator1", role: "operator", password_hash: "h" }] });
    render(<AdminUsersPage />);
    expect(await screen.findByRole("button", { name: "重試" })).toBeTruthy();
    expect(screen.queryByTestId("admin-users-list")).toBeNull();
    expect(document.body.textContent).not.toMatch(/password_hash/);
  });
});

describe("AdminUsersPage 新建帳號", () => {
  it("清單載入後顯示帳號、密碼與角色欄，角色含值班、應用負責人、平台管理員", async () => {
    ok(USERS);
    render(<AdminUsersPage />);
    const form = await screen.findByTestId("admin-user-create");
    expect(form.querySelector("[data-testid=admin-user-password]")?.getAttribute("type")).toBe("password");
    expect([...form.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "請選擇角色", "值班", "應用負責人", "平台管理員",
    ]);
  });

  it("送出後 POST 帳號、密碼與角色，成功則重載清單且畫面不含密碼", async () => {
    ok(USERS);
    mockedPost.mockResolvedValue({
      status: 201,
      data: { id: 9, username: "ops2", role: "operator" },
    } as Awaited<ReturnType<typeof apiPost>>);
    render(<AdminUsersPage />);
    await screen.findByTestId("admin-users-list");
    fireEvent.change(screen.getByTestId("admin-user-username"), { target: { value: "ops2" } });
    fireEvent.change(screen.getByTestId("admin-user-password"), { target: { value: "secret-pass" } });
    fireEvent.change(screen.getByTestId("admin-user-role"), { target: { value: "operator" } });
    mockedGet.mockResolvedValue({
      status: 200,
      data: { items: [...USERS.items, { id: 9, username: "ops2", role: "operator" }] },
    } as Awaited<ReturnType<typeof apiGet>>);
    fireEvent.click(screen.getByTestId("admin-user-submit"));
    await screen.findByText("ops2");
    expect(mockedPost).toHaveBeenCalledWith(ADMIN_API_PATHS.adminUsers, {
      username: "ops2", password: "secret-pass", role: "operator",
    });
    expect(document.body.textContent).not.toContain("secret-pass");
  });

  it("重複帳號顯示後端錯誤，不把密碼留在錯誤訊息", async () => {
    ok(USERS);
    mockedPost.mockResolvedValue({ status: 409, data: null, error: "帳號已存在" });
    render(<AdminUsersPage />);
    await screen.findByTestId("admin-user-create");
    fireEvent.change(screen.getByTestId("admin-user-username"), { target: { value: "operator1" } });
    fireEvent.change(screen.getByTestId("admin-user-password"), { target: { value: "secret-pass" } });
    fireEvent.change(screen.getByTestId("admin-user-role"), { target: { value: "operator" } });
    fireEvent.click(screen.getByTestId("admin-user-submit"));
    expect(await screen.findByTestId("admin-user-create-error")).toHaveProperty("textContent", "帳號已存在");
    expect(screen.getByTestId("admin-user-create-error").textContent).not.toContain("secret-pass");
  });
});

describe("AdminUsersPage 競態", () => {
  it("卸載後晚到的回應不得寫入畫面", async () => {
    let resolveGet: (v: Awaited<ReturnType<typeof apiGet>>) => void = () => {};
    mockedGet.mockReturnValue(new Promise((resolve) => { resolveGet = resolve; }));
    const { unmount } = render(<AdminUsersPage />);
    expect(mockedGet).toHaveBeenCalledWith(ADMIN_API_PATHS.adminUsers);
    unmount();
    mockedGet.mockResolvedValueOnce({
      status: 200,
      data: { items: [{ id: 9, username: "late-user", role: "operator" }] },
    } as Awaited<ReturnType<typeof apiGet>>);
    render(<AdminUsersPage />);
    resolveGet({ status: 200, data: USERS });
    await screen.findByText("late-user");
    expect(screen.queryByText("operator1")).toBeNull();
  });

  it("重試後只採用最新一次回應", async () => {
    // 正式進入點以 StrictMode 雙重觸發 useEffect；重試鈕在載入中會卸下，無法靠連點製造重疊請求。
    let resolveStale: (v: Awaited<ReturnType<typeof apiGet>>) => void = () => {};
    const stale = new Promise<Awaited<ReturnType<typeof apiGet>>>((resolve) => {
      resolveStale = resolve;
    });
    mockedGet
      .mockReturnValueOnce(stale)
      .mockResolvedValueOnce({
        status: 200,
        data: { items: [{ id: 9, username: "late-user", role: "operator" }] },
      } as Awaited<ReturnType<typeof apiGet>>);
    render(
      <StrictMode>
        <AdminUsersPage />
      </StrictMode>,
    );
    await screen.findByText("late-user");
    expect(mockedGet.mock.calls.length).toBeGreaterThanOrEqual(2);
    resolveStale({
      status: 200,
      data: { items: [{ id: 1, username: "stale-user", role: "operator" }] },
    } as Awaited<ReturnType<typeof apiGet>>);
    await stale;
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByText("late-user")).toBeTruthy();
    expect(screen.queryByText("stale-user")).toBeNull();
  });

  it("晚到的拒絕不得蓋掉較新的成功", async () => {
    let rejectStale: (reason: Error) => void = () => {};
    const stale = new Promise<Awaited<ReturnType<typeof apiGet>>>((_resolve, reject) => {
      rejectStale = reject;
    });
    mockedGet
      .mockReturnValueOnce(stale)
      .mockResolvedValueOnce({
        status: 200,
        data: { items: [{ id: 9, username: "late-user", role: "operator" }] },
      } as Awaited<ReturnType<typeof apiGet>>);
    render(
      <StrictMode>
        <AdminUsersPage />
      </StrictMode>,
    );
    await screen.findByText("late-user");
    expect(mockedGet.mock.calls.length).toBeGreaterThanOrEqual(2);
    rejectStale(new Error("stale-fail"));
    await stale.catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByText("late-user")).toBeTruthy();
    expect(screen.queryByTestId("admin-users-error")).toBeNull();
    expect(screen.queryByText("無法載入人員資料")).toBeNull();
  });
});
