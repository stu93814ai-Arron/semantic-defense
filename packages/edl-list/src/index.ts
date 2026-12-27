/** Phase 5 S1：EDL 純文字清單。實作前先以 throw 讓 it.fails 成立。 */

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

export function buildEdlList(input: EdlListInput): EdlListResult {
  void input;
  throw new Error("buildEdlList is not implemented");
}
