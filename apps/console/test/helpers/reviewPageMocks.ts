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
