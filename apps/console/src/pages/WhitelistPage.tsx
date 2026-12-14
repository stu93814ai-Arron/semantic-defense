import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../auth";
import { reviewSource } from "../review/reviewSource";
import {
  createWhitelistEntry,
  loadWhitelist,
  removeWhitelistEntry,
  updateWhitelistReason,
} from "../review/whitelistActions";
import type { AllowlistItem } from "../review/types";
import { WhitelistThresholdSection } from "../review/WhitelistThresholdSection";
import { DemoDataMarker } from "../review/DemoDataMarker";

export function WhitelistPage() {
  const { user } = useAuth();
  const [cidr, setCidr] = useState("");
  const [reason, setReason] = useState("");
  const [tick, setTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<AllowlistItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    void loadWhitelist(reviewSource).then((r) => {
      if (cancelled) return;
      setItems(r.items);
      setError(r.error);
    });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  function refresh() {
    setTick((n) => n + 1);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const r = await createWhitelistEntry(reviewSource, user?.username, { cidr, reason }, refresh);
    if (r.status === "error") setError(r.message);
    if (r.status !== "ok") return;
    setError(null);
    setCidr("");
    setReason("");
  }

  return (
    <main>
      <h1>白名單</h1>
      <DemoDataMarker />
      <WhitelistThresholdSection
        role={user?.role}
        actorId={user?.username}
        onChanged={refresh}
      />
      <AllowlistForm
        cidr={cidr}
        reason={reason}
        error={error}
        onCidr={setCidr}
        onReason={setReason}
        onSubmit={(e) => void onSubmit(e)}
      />
      <AllowlistList
        items={items}
        actorId={user?.username}
        onChanged={refresh}
      />
    </main>
  );
}

function AllowlistForm(props: {
  cidr: string;
  reason: string;
  error: string | null;
  onCidr: (v: string) => void;
  onReason: (v: string) => void;
  onSubmit: (e: FormEvent) => void;
}) {
  const { cidr, reason, error, onCidr, onReason, onSubmit } = props;
  return (
    <form className="card form-narrow" noValidate onSubmit={onSubmit}>
      <label>
        IP 或 CIDR
        <input
          data-testid="whitelist-cidr"
          value={cidr}
          onChange={(ev) => onCidr(ev.target.value)}
        />
      </label>
      <label>
        理由
        <input
          data-testid="whitelist-reason"
          value={reason}
          onChange={(ev) => onReason(ev.target.value)}
        />
      </label>
      <button className="btn btn-primary" type="submit" data-testid="whitelist-add">
        新增
      </button>
      {error ? <p data-testid="whitelist-error">{error}</p> : null}
    </form>
  );
}

function AllowlistList(props: {
  items: AllowlistItem[];
  actorId: string | undefined;
  onChanged: () => void;
}) {
  const { items, actorId, onChanged } = props;
  if (items.length === 0) {
    return (
      <div data-testid="empty-state" className="card">
        <p>尚無白名單項目</p>
      </div>
    );
  }
  return (
    <ul className="row-list" data-testid="whitelist-list">
      {items.map((item) => (
        <AllowlistRow
          key={item.entry_id}
          item={item}
          actorId={actorId}
          onChanged={onChanged}
        />
      ))}
    </ul>
  );
}

function AllowlistRow(props: {
  item: AllowlistItem;
  actorId: string | undefined;
  onChanged: () => void;
}) {
  const { item, actorId, onChanged } = props;
  const [reason, setReason] = useState(item.reason);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setReason(item.reason);
  }, [item.reason]);

  async function onUpdate(e: FormEvent) {
    e.preventDefault();
    const r = await updateWhitelistReason(reviewSource, actorId, item, reason, onChanged);
    if (r.status === "error") setError(r.message);
    if (r.status === "ok") setError(null);
  }

  async function onRemove() {
    await removeWhitelistEntry(reviewSource, actorId, item.entry_id, onChanged);
  }

  return (
    <li className="card row-list__item">
      <p>
        {item.cidr} — {item.reason}
      </p>
      <form noValidate onSubmit={onUpdate}>
        <label>
          理由
          <input
            data-testid={`whitelist-update-reason-${item.entry_id}`}
            value={reason}
            onChange={(ev) => setReason(ev.target.value)}
          />
        </label>{" "}
        <button
          className="btn btn-primary"
          type="submit"
          data-testid={`whitelist-update-${item.entry_id}`}
        >
          更新
        </button>{" "}
        <button
          type="button"
          className="btn"
          data-testid={`whitelist-remove-${item.entry_id}`}
          onClick={() => void onRemove()}
        >
          刪除
        </button>
        {error ? (
          <p data-testid={`whitelist-update-error-${item.entry_id}`}>{error}</p>
        ) : null}
      </form>
    </li>
  );
}
