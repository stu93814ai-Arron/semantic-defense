type Kind = "analysis" | "chat";
type Lease = { release(): void };
type Pool = {
  acquire(kind: Kind): { ok: true; lease: Lease } | { ok: false; reason: "channel_busy" };
};

/** 量測通道剩餘名額：取到滿或失敗為止，再全部釋放。 */
export function freeCount(pool: Pool, kind: Kind, limit: number): number {
  const held: Lease[] = [];
  for (let i = 0; i < limit; i += 1) {
    const got = pool.acquire(kind);
    if (!got.ok) break;
    held.push(got.lease);
  }
  const n = held.length;
  for (const lease of held) lease.release();
  return n;
}
