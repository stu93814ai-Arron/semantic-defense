import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router-dom";
import {
  fetchMe,
  loginRequestSync,
  logoutRequest,
  setUnauthorizedHandler,
} from "./api";
import {
  loginOutcomeFrom,
  resolveIdleTimeoutMs,
  startIdleTimer,
  type LoginOutcome,
} from "./auth/session";
import type { SessionUser } from "./roles";

type AuthState = {
  user: SessionUser | null;
  ready: boolean;
  login: (username: string, password: string) => LoginOutcome;
  logout: () => Promise<void>;
  refresh: () => Promise<SessionUser | null>;
};

const AuthContext = createContext<AuthState | null>(null);

function viteIdleEnv(): Record<string, string | undefined> {
  const meta = import.meta as ImportMeta & {
    env?: Record<string, string | undefined>;
  };
  return meta.env ?? {};
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const navigate = useNavigate();

  const clearToLogin = useCallback(() => {
    setUser(null);
    navigate("/login", { replace: true });
  }, [navigate]);

  const clearToLoginExpired = useCallback(() => {
    setUser(null);
    navigate("/login", { replace: true, state: { expired: true } });
  }, [navigate]);

  useEffect(() => {
    setUnauthorizedHandler(clearToLogin);
    return () => setUnauthorizedHandler(null);
  }, [clearToLogin]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const me = await fetchMe({ quiet: true });
      if (cancelled) return;
      setUser(me);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    const timer = startIdleTimer({
      timeoutMs: resolveIdleTimeoutMs(viteIdleEnv()),
      onIdle: () => {
        void logoutRequest().finally(() => clearToLoginExpired());
      },
    });
    const onActivity = () => timer.touch();
    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    return () => {
      timer.stop();
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
    };
  }, [user, clearToLoginExpired]);

  const login = useCallback((username: string, password: string): LoginOutcome => {
    const result = loginRequestSync(username, password);
    const outcome = loginOutcomeFrom(result);
    if (result.ok) {
      setUser(result.user);
      setReady(true);
    }
    return outcome;
  }, []);

  const logout = useCallback(async () => {
    await logoutRequest();
    clearToLogin();
  }, [clearToLogin]);

  const refresh = useCallback(async () => {
    const me = await fetchMe();
    setUser(me);
    return me;
  }, []);

  const value = useMemo(
    () => ({ user, ready, login, logout, refresh }),
    [user, ready, login, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth 須在 AuthProvider 內");
  return ctx;
}

/** F5-1：不拋錯的身分讀取；沒有 AuthProvider（例如面板單元測試）或尚未登入時回 null。 */
export function useOptionalAuthUser(): SessionUser | null {
  return useContext(AuthContext)?.user ?? null;
}
