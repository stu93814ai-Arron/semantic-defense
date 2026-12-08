import { ipVersion } from "./ip-literal.js";

const isDigit = (code: number): boolean => code >= 48 && code <= 57;
const isLower = (code: number): boolean => code >= 97 && code <= 122;

/** 小寫 LDH 標籤：1–63，頭尾不是連字號。 */
function isLdhLabel(label: string): boolean {
  const n = label.length;
  if (n < 1 || n > 63) return false;
  if (label.charCodeAt(0) === 45 || label.charCodeAt(n - 1) === 45) return false;
  for (let i = 0; i < n; i += 1) {
    const code = label.charCodeAt(i);
    if (code !== 45 && !isDigit(code) && !isLower(code)) return false;
  }
  return true;
}

/**
 * 小寫 ASCII LDH 主機名（總召 12/2 15:02 裁示）。
 * IDN 只收 punycode 形狀，不轉碼、不改大小寫、不去結尾點。IP 字面值拒絕。
 * 回 false 時呼叫端整份拒收。
 */
export function isLdhHostname(value: string): boolean {
  if (value.length < 1 || value.length > 253) return false;
  if (ipVersion(value) !== 0) return false;
  const labels = value.split(".");
  for (const label of labels) {
    if (!isLdhLabel(label)) return false;
  }
  return true;
}
