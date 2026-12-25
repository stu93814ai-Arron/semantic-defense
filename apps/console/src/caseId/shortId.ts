const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_LEN = 8;
const MAX_LEN = 12;

export interface ShortIdParts {
  readonly head: string;
  readonly truncated: boolean;
}

export function isUuid(id: string): boolean {
  return UUID_RE.test(id);
}

/** 單一案件編號：UUID 固定取前 8 碼並標記 truncated；非 UUID 原樣保留。 */
export function shortIdParts(id: string, len = MIN_LEN): ShortIdParts {
  if (!isUuid(id) || len >= id.length) return { head: id, truncated: false };
  return { head: id.slice(0, len), truncated: true };
}

export function formatShortId(id: string, parts?: ShortIdParts): string {
  const p = parts ?? shortIdParts(id);
  return p.truncated ? `${p.head}…` : p.head;
}

function resolveUuidParts(id: string, peers: readonly string[]): ShortIdParts {
  const lower = id.toLowerCase();
  for (let len = MIN_LEN; len <= MAX_LEN; len++) {
    const prefix = lower.slice(0, len);
    const collides = peers.some((other) => other !== lower && other.startsWith(prefix));
    if (!collides) return { head: id.slice(0, len), truncated: true };
  }
  return { head: id, truncated: false };
}

/** 以同一清單為範圍：UUID 前 8 碼相撞時加長至能區分為止（最多 12 碼），再撞則顯示完整值；非 UUID 原樣保留。 */
export function resolveListShortIds(ids: readonly string[]): Map<string, ShortIdParts> {
  const out = new Map<string, ShortIdParts>();
  const uniqueLower = [...new Set(ids.filter(isUuid).map((id) => id.toLowerCase()))];
  for (const id of ids) {
    if (out.has(id)) continue;
    out.set(id, isUuid(id) ? resolveUuidParts(id, uniqueLower) : { head: id, truncated: false });
  }
  return out;
}
