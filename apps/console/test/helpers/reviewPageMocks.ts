import { vi } from "vitest";

/** L3：待審頁測試共用的 auth／reviewSource mock（vi.mock 會提升，工廠內以動態 import 取得）。 */
export const authMock = () => ({
  useAuth: () => ({ user: { username: "operator1", role: "operator" } }),
});

export const reviewSourceMock = (): { reviewSource: Record<"isDemo" | "isUnreachable" | "listPending", ReturnType<typeof vi.fn>> } => ({
  reviewSource: {
    isDemo: vi.fn(() => false),
    isUnreachable: vi.fn(() => false),
    listPending: vi.fn(),
  },
});

/** L3 r2：平台管理員身分的 auth mock（ReviewDemoMarker／l2bPolish／layoutStructure 共用）。 */
export const adminAuthMock = () => ({
  useAuth: () => ({ user: { username: "admin1", role: "platform_admin" } }),
});

/** L3 r2：完整 reviewSource mock（含已列入、白名單、門檻與自動列入）。 */
export const reviewSourceFullMock = (): {
  reviewSource: Record<
    "isDemo" | "isUnreachable" | "listPending" | "listActive" | "listWhitelist" | "getThresholds" | "getAutoList" | "putAutoList",
    ReturnType<typeof vi.fn>
  >;
} => ({
  reviewSource: {
    isDemo: vi.fn(() => false),
    isUnreachable: vi.fn(() => false),
    listPending: vi.fn(),
    listActive: vi.fn(),
    listWhitelist: vi.fn(),
    getThresholds: vi.fn(),
    getAutoList: vi.fn(),
    putAutoList: vi.fn(),
  },
});
