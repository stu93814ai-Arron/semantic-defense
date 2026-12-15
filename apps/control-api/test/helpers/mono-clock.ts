/**
 * ci-lock-race 的耗時與等待期限（毫秒）。
 * 目前仍用牆鐘。牆鐘一跳，短耗時會被判成超過 9000。
 */
export function monoNow(): number {
  return Date.now();
}
