import { useEffect, useState, type FormEvent } from "react";
import {
  ADMIN_API_PATHS,
  AdminUserListSchema,
  AdminUserSchema,
  type AdminUser,
  type AdminUserCreate,
} from "@semantic-defense/contracts/browser";
import { apiGet, apiPost } from "../api";
import { titleFor } from "../roles";

const LOAD_ERROR = "無法載入人員資料";
const FORMAT_ERROR = "回應格式不符契約";
const CREATE_ERROR = "無法新建帳號";

type UsersView =
  | { kind: "loading" }
  | { kind: "ready"; items: AdminUser[] }
  | { kind: "auth"; text: string }
  | { kind: "fail"; text: string };

function roleLabel(role: AdminUser["role"]): string {
  if (role === "operator") return "值班";
  if (role === "app_owner") return "應用負責人";
  return "平台管理員";
}

function viewFromUsers(status: number, data: unknown): UsersView {
  if (status === 401) return { kind: "auth", text: "未登入" };
  if (status === 403) return { kind: "auth", text: "權限不足" };
  if (status !== 200) return { kind: "fail", text: LOAD_ERROR };
  const parsed = AdminUserListSchema.safeParse(data);
  if (!parsed.success) return { kind: "fail", text: FORMAT_ERROR };
  return { kind: "ready", items: parsed.data.items };
}

function UsersTable({ items }: { items: AdminUser[] }) {
  return (
    <section className="card">
      <table className="review-table" data-testid="admin-users-list">
        <thead>
          <tr>
            <th scope="col">編號</th>
            <th scope="col">帳號</th>
            <th scope="col">角色</th>
          </tr>
        </thead>
        <tbody>
          {items.map((row) => (
            <tr key={row.id}>
              <td>{row.id}</td>
              <td>{row.username}</td>
              <td>{roleLabel(row.role)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function UsersBody(props: { view: UsersView; onRetry: () => void }) {
  const { view, onRetry } = props;
  if (view.kind === "loading") return <p>載入中…</p>;
  if (view.kind === "auth") {
    return (
      <div data-testid="auth-error" className="card" role="alert">
        <p>{view.text}</p>
      </div>
    );
  }
  if (view.kind === "fail") {
    return (
      <div data-testid="admin-users-error" className="card" role="alert">
        <p>{view.text}</p>
        <button type="button" className="btn" onClick={onRetry}>
          重試
        </button>
      </div>
    );
  }
  if (view.items.length === 0) {
    return (
      <div data-testid="empty-state" className="card">
        <p>尚無人員資料</p>
      </div>
    );
  }
  return <UsersTable items={view.items} />;
}

function createErrorText(status: number, error: string | undefined): string {
  if (status === 409) return error ?? "帳號已存在";
  if (status === 400) return error ?? "請求格式錯誤";
  if (status === 403) return "權限不足";
  return CREATE_ERROR;
}

function CreateUserForm(props: { onCreated: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<AdminUserCreate["role"] | "">("");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password || !role) {
      setError("請填帳號、密碼與角色");
      return;
    }
    try {
      const r = await apiPost<unknown>(ADMIN_API_PATHS.adminUsers, { username, password, role });
      if (r.status !== 201 || !AdminUserSchema.safeParse(r.data).success) {
        setError(createErrorText(r.status, r.error));
        return;
      }
    } catch {
      setError(CREATE_ERROR);
      return;
    }
    setUsername("");
    setPassword("");
    setRole("");
    setError(null);
    props.onCreated();
  }

  return (
    <form className="card form-narrow" noValidate data-testid="admin-user-create" onSubmit={(e) => void onSubmit(e)}>
      <h2>新建帳號</h2>
      <label>
        帳號
        <input data-testid="admin-user-username" value={username} onChange={(ev) => setUsername(ev.target.value)} autoComplete="off" />
      </label>
      <label>
        密碼
        <input data-testid="admin-user-password" type="password" value={password} onChange={(ev) => setPassword(ev.target.value)} autoComplete="new-password" />
      </label>
      <label>
        角色
        <select data-testid="admin-user-role" value={role} onChange={(ev) => setRole(ev.target.value as AdminUserCreate["role"] | "")}>
          <option value="">請選擇角色</option>
          <option value="operator">值班</option>
          <option value="app_owner">應用負責人</option>
          <option value="platform_admin">平台管理員</option>
        </select>
      </label>
      <button className="btn btn-primary" type="submit" data-testid="admin-user-submit" style={{ whiteSpace: "nowrap", width: "max-content" }}>
        新建
      </button>
      {error ? <p data-testid="admin-user-create-error">{error}</p> : null}
    </form>
  );
}

export function AdminUsersPage() {
  const [tick, setTick] = useState(0);
  const [view, setView] = useState<UsersView>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setView({ kind: "loading" });
    void apiGet(ADMIN_API_PATHS.adminUsers)
      .then((r) => {
        if (!cancelled) setView(viewFromUsers(r.status, r.data));
      })
      .catch(() => {
        if (!cancelled) setView({ kind: "fail", text: LOAD_ERROR });
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const canCreate = view.kind === "ready";

  return (
    <main>
      <p className="eyebrow">紀錄 / 人員</p>
      <h1>{titleFor("/admin/users")}</h1>
      {canCreate ? <CreateUserForm onCreated={() => setTick((n) => n + 1)} /> : null}
      <UsersBody view={view} onRetry={() => setTick((n) => n + 1)} />
    </main>
  );
}
