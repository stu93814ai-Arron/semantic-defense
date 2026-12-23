import { isAppMapPath } from "../roles";
import { isJudgmentCaseId, isSafePathSegment } from "./safeSegment";

export function probeExact(path: string): string | null {
  if (path === "/judgments" || path === "/judgments/history") return "/api/judgments";
  if (path === "/constraints") return "/api/constraints";
  if (path === "/admin/users") return "/api/admin/users";
  if (path === "/audit") return "/api/audit";
  if (path === "/versions") return "/api/versions";
  if (path === "/health") return "/api/health";
  return null;
}

export function probeUrl(path: string): string | null {
  if (path === "/apps/new") return null;
  const exact = probeExact(path);
  if (exact) return exact;
  if (/^\/judgments\/[^/]+$/.test(path)) {
    const caseId = path.slice("/judgments/".length);
    if (!isJudgmentCaseId(caseId)) return null;
    return `/api/cases/${encodeURIComponent(caseId)}/advice`;
  }
  const m = /^\/apps\/([^/]+)\/map$/.exec(path);
  const appId = m?.[1];
  if (!appId || !isSafePathSegment(appId)) return null;
  return `/api/apps/${encodeURIComponent(appId)}/map`;
}

/**
 * API 狀態 → 頁面閘門。401 交由 unauthorized handler；
 * 應用地圖 404（查無應用）與 403 → 無權限。
 */
export function decideApiGate(
  status: number,
  path: string,
): "ok" | "deny" | "ignore" {
  if (status === 401) return "ignore";
  if (status === 403) return "deny";
  if (status === 404 && isAppMapPath(path)) return "deny";
  return "ok";
}

export type RoleGate = "ok" | "login" | "deny" | "loading";
export type ApiGate = "pending" | "ok" | "deny";

/** ProtectedEmpty 最終畫面決策（純函式，供測試）。 */
export function resolveProtectedView(
  roleGate: RoleGate,
  apiGate: ApiGate,
): "loading" | "login" | "deny" | "empty" {
  if (roleGate === "loading" || (roleGate === "ok" && apiGate === "pending")) {
    return "loading";
  }
  if (roleGate === "login") return "login";
  if (roleGate === "deny" || apiGate === "deny") return "deny";
  return "empty";
}
