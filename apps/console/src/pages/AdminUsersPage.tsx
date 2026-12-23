import { useEffect, useState } from "react";
import {
  ADMIN_API_PATHS,
  AdminUserListSchema,
  type AdminUser,
} from "@semantic-defense/contracts/browser";
import { apiGet } from "../api";
import { titleFor } from "../roles";

const LOAD_ERROR = "無法載入人員資料";
const FORMAT_ERROR = "回應格式不符契約";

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

  return (
    <main>
      <p className="eyebrow">紀錄 / 人員</p>
      <h1>{titleFor("/admin/users")}</h1>
      <UsersBody view={view} onRetry={() => setTick((n) => n + 1)} />
    </main>
  );
}
