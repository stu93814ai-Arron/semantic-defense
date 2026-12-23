/**
 * ci-lock-race 的耗時與等待期限（毫秒）。
 * performance.now 是單調鐘，不受 NTP／hypervisor 牆鐘跳動影響。
 */
export const MONO_JUMP_WALL_MS = 90_000;
export const MONO_JUMP_ELAPSED_LIMIT_MS = 9_000;

export function monoNow(): number {
  return performance.now();
}
