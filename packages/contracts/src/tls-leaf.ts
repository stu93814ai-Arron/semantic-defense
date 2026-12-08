const TLS_WITH_LEAF = new Set(["1.0", "1.1", "1.2"]);
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * 感測器觀察（總召 12/2 15:02 裁示）。只看方向、版本與已算好的雜湊。
 * 不收憑證文字、三個布林或 DER。本函式不解析 X.509。
 */
export type TlsLeafObserve = {
  direction?: unknown;
  tls?: unknown;
  leafDerSha256?: unknown;
};

/**
 * 伺服端→客戶端 Certificate 的 leaf 原始 DER SHA-256。
 * 客戶端方向不產生值。TLS 1.3 省略。其餘版本或非整段 64 小寫 hex 也不產生值。
 */
export function serverLeafCertSha256(input: TlsLeafObserve): string | undefined {
  if (input.direction !== "server_to_client") return undefined;
  if (input.tls === "1.3") return undefined;
  if (typeof input.tls !== "string" || !TLS_WITH_LEAF.has(input.tls)) return undefined;
  if (typeof input.leafDerSha256 !== "string" || !SHA256_HEX.test(input.leafDerSha256)) return undefined;
  return input.leafDerSha256;
}
