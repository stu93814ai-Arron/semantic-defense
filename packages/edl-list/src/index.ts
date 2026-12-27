import { BlockList, isIP } from "node:net";
import { assertAllowlistCidr, parseCidr } from "@semantic-defense/contracts";

/** Phase 5 S1：由黑名單、白名單、現在時間與上限組出 EDL 純文字本文。無 I/O、無自有時鐘。 */

export type EdlListEntry = {
  ip: string;
  source: string;
  expires_at: string;
  revoked_at: string | null;
};

export type EdlWhitelistRow = {
  cidr: string;
  expires_at: string | null;
};

export type EdlListInput = {
  entries: readonly EdlListEntry[];
  whitelist: readonly EdlWhitelistRow[];
  now: string | number | Date;
  limit: number;
};

export type EdlListResult = {
  body: string;
  lines: readonly string[];
  overLimit: boolean;
};

type Cidr = { version: 4 | 6; address: string; prefix: number };

const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;

function nowMs(now: string | number | Date): number {
  if (now instanceof Date) return now.getTime();
  if (typeof now === "number") return now;
  return Date.parse(now);
}

/** expires_at <= now 視為到期；無法解析的時間同樣排除。null 表示不到期。 */
function expired(expiresAt: string | null, now: number): boolean {
  if (expiresAt === null) return false;
  const t = Date.parse(expiresAt);
  return !Number.isFinite(t) || t <= now;
}

function parseAllowCidr(raw: string): Cidr | null {
  if (CONTROL.test(raw) || !assertAllowlistCidr(raw)) return null;
  const slash = raw.indexOf("/");
  const address = slash === -1 ? raw : raw.slice(0, slash);
  const version = isIP(address);
  if (version !== 4 && version !== 6) return null;
  const prefix = slash === -1 ? (version === 4 ? 32 : 128) : Number(raw.slice(slash + 1));
  return { version, address, prefix };
}

/** inner 是否被 outer 完全包含（同族、inner 前綴不寬於 outer、網路位址落在 outer 內）。 */
function containedIn(inner: Cidr, outer: Cidr): boolean {
  if (inner.version !== outer.version || inner.prefix < outer.prefix) return false;
  const list = new BlockList();
  const family = inner.version === 4 ? "ipv4" : "ipv6";
  list.addSubnet(outer.address, outer.prefix, family);
  return list.check(inner.address, family);
}

function coveredByWhitelist(ip: string, allows: readonly Cidr[]): boolean {
  const inner = parseCidr(ip);
  if (!inner) return false;
  return allows.some((outer) => containedIn(inner, outer));
}

function publishable(entry: EdlListEntry, now: number): boolean {
  if (entry.source !== "manual" && entry.source !== "auto") return false;
  if (entry.revoked_at !== null) return false;
  if (expired(entry.expires_at, now)) return false;
  return !CONTROL.test(entry.ip) && parseCidr(entry.ip) !== null;
}

function liveWhitelist(rows: readonly EdlWhitelistRow[], now: number): Cidr[] {
  const out: Cidr[] = [];
  for (const row of rows) {
    if (expired(row.expires_at, now)) continue;
    const parsed = parseAllowCidr(row.cidr);
    if (parsed) out.push(parsed);
  }
  return out;
}

function collectLines(input: EdlListInput, now: number): string[] {
  const allows = liveWhitelist(input.whitelist, now);
  const seen = new Set<string>();
  for (const entry of input.entries) {
    if (!publishable(entry, now) || coveredByWhitelist(entry.ip, allows)) continue;
    seen.add(entry.ip);
  }
  // 發出列依 UTF-16 字典序排序，供後續切片雜湊同一序列。
  return [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function buildEdlList(input: EdlListInput): EdlListResult {
  const lines = collectLines(input, nowMs(input.now));
  const body = lines.length === 0 ? "" : `${lines.join("\n")}\n`;
  return { body, lines, overLimit: lines.length > input.limit };
}
