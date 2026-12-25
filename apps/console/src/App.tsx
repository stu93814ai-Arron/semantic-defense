import { useEffect, useState, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./auth";
import { accessFor, titleFor } from "./roles";
import { BlacklistListedPage } from "./pages/BlacklistListedPage";
import { BlacklistReviewPage } from "./pages/BlacklistReviewPage";
import { EmptyDataPage } from "./pages/EmptyDataPage";
import { LoginPage } from "./pages/LoginPage";
import { NoPermissionPage } from "./pages/NoPermissionPage";
import { WhitelistPage } from "./pages/WhitelistPage";
import { DashboardPage } from "./pages/DashboardPage";
import { HealthPage } from "./pages/HealthPage";
import { AdminUsersPage } from "./pages/AdminUsersPage";
import { JudgmentDetailPage } from "./pages/JudgmentDetailPage";
import { JudgmentHistoryPage } from "./pages/JudgmentHistoryPage";
import { AppChrome } from "./routing/AppChrome";
import { ThemeSwitch } from "./theme/ThemeSwitch";
import { apiGet } from "./api";
import {
  decideApiGate,
  probeUrl,
  resolveProtectedView,
  type ApiGate,
} from "./routing/guards";

function ProtectedRoute({
  hint,
  children,
}: {
  hint?: string;
  children?: ReactNode;
}) {
  const { user, ready, refresh } = useAuth();
  const location = useLocation();
  const roleGate = ready ? accessFor(location.pathname, user) : "loading";
  const [apiGate, setApiGate] = useState<ApiGate>("pending");

  useEffect(() => {
    void refresh();
  }, [location.pathname, refresh]);

  useEffect(() => {
    if (roleGate !== "ok") {
      setApiGate("pending");
      return;
    }
    const url = probeUrl(location.pathname);
    if (!url) {
      setApiGate("ok");
      return;
    }
    let cancelled = false;
    setApiGate("pending");
    void apiGet(url).then((r) => {
      if (cancelled) return;
      const next = decideApiGate(r.status, location.pathname);
      if (next !== "ignore") setApiGate(next);
    });
    return () => {
      cancelled = true;
    };
  }, [roleGate, location.pathname]);

  const view = resolveProtectedView(roleGate, apiGate);
  if (view === "loading") return <main>載入中…</main>;
  if (view === "login") {
    return (
      <>
        <main>請先登入</main>
        <Navigate to="/login" replace />
      </>
    );
  }
  if (view === "deny") return <NoPermissionPage />;
  if (children) return <>{children}</>;
  return <EmptyDataPage title={titleFor(location.pathname)} hint={hint ?? "尚無資料"} />;
}

function LoginRoute() {
  return (
    <>
      <div className="theme-slot-login" data-testid="theme-slot-login">
        <ThemeSwitch />
      </div>
      <LoginPage />
    </>
  );
}

export function App() {
  return (
    <div data-testid="app-shell">
      <Routes>
        <Route path="/login" element={<LoginRoute />} />
        <Route element={<AppChrome />}>
          <Route
            path="/admin/users"
            element={
              <ProtectedRoute>
                <AdminUsersPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/blacklist/review"
            element={
              <ProtectedRoute>
                <BlacklistReviewPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/blacklist"
            element={
              <ProtectedRoute>
                <BlacklistListedPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/whitelist"
            element={
              <ProtectedRoute>
                <WhitelistPage />
              </ProtectedRoute>
            }
          />
          <Route path="/apps/new" element={<ProtectedRoute hint="尚無已接入應用" />} />
          <Route path="/apps/:appId/map" element={<ProtectedRoute hint="尚無地圖資料" />} />
          <Route path="/judgments" element={<ProtectedRoute hint="尚無待判斷案件" />} />
          <Route path="/judgments/history" element={<ProtectedRoute><JudgmentHistoryPage /></ProtectedRoute>} />
          <Route path="/judgments/:caseId" element={<ProtectedRoute><JudgmentDetailPage /></ProtectedRoute>} />
          <Route path="/constraints" element={<ProtectedRoute hint="尚無生效限制" />} />
          <Route path="/audit" element={<ProtectedRoute hint="尚無稽核紀錄" />} />
          <Route path="/versions" element={<ProtectedRoute hint="尚無版本資料" />} />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <DashboardPage />
              </ProtectedRoute>
            }
          />
          <Route path="/health" element={<ProtectedRoute><HealthPage /></ProtectedRoute>} />
          <Route path="*" element={<NoPermissionPage />} />
        </Route>
      </Routes>
    </div>
  );
}
