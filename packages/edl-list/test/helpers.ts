import {
  buildEdlList,
  type EdlListEntry,
  type EdlListResult,
  type EdlWhitelistRow,
} from "../src/index.js";

export const NOW = "2026-12-27T12:00:00.000Z";
export const FUTURE = "2026-12-28T12:00:00.000Z";
export const PAST = "2026-12-26T12:00:00.000Z";

export const row = (ip: string, extra: Partial<EdlListEntry> = {}): EdlListEntry => ({
  ip, source: "manual", expires_at: FUTURE, revoked_at: null, ...extra,
});

export const allow = (cidr: string, expires_at: string | null = null): EdlWhitelistRow => ({
  cidr, expires_at,
});

export const run = (
  entries: readonly EdlListEntry[],
  whitelist: readonly EdlWhitelistRow[] = [],
  limit = 50,
): EdlListResult => buildEdlList({ entries, whitelist, now: NOW, limit });
