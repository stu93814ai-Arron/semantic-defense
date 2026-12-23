/**
 * TEST/DEV ONLY — 測試種子密碼的行程內 argon2 雜湊重用。
 * 生產入口不得呼叫。快取鍵綁明文與完整 hash 選項；只收 $argon2 真雜湊。
 * 驗證每次雜湊鹽不同時改走 hashSeedPasswordFresh，不得走快取。
 */
import argon2, { type HashOptions } from "argon2";

const cache = new Map<string, string>();

function plainKey(plain: string | Buffer): string {
  return typeof plain === "string" ? `s:${plain}` : `b:${plain.toString("hex")}`;
}

function optionValue(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return { $buf: value.toString("hex") };
  return value ?? null;
}

function optionsKey(options?: HashOptions): string {
  if (options === undefined) return "default";
  const entries = Object.entries(options).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(entries.map(([k, v]) => [k, optionValue(v)]));
}

function cacheKey(plain: string | Buffer, options?: HashOptions): string {
  return `${plainKey(plain)}\0${optionsKey(options)}`;
}

/** vitest spy／mock 會掛 mock 欄位；此時不快取，既有 hash 呼叫次數斷言維持原樣。 */
function argon2HashMocked(): boolean {
  const mocked = (argon2.hash as { mock?: unknown }).mock;
  return mocked !== undefined && mocked !== null;
}

/** 種子用：相同明文與相同選項在同一行程內重用第一次的真雜湊。 */
export async function hashSeedPassword(
  plain: string | Buffer,
  options?: HashOptions,
): Promise<string> {
  if (argon2HashMocked()) return argon2.hash(plain, options);
  const key = cacheKey(plain, options);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const hashed = await argon2.hash(plain, options);
  if (hashed.startsWith("$argon2")) cache.set(key, hashed);
  return hashed;
}

/** 不快取。給需要每次新鹽的測試用。 */
export async function hashSeedPasswordFresh(
  plain: string | Buffer,
  options?: HashOptions,
): Promise<string> {
  return argon2.hash(plain, options);
}

export function clearSeedPasswordHashCache(): void {
  cache.clear();
}
