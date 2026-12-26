import type { CaseFactsResponse } from "@semantic-defense/contracts/browser";
import { formatTaipei } from "../review/judgmentCells";

const INT_FMT = new Intl.NumberFormat("en-US");
function byteUnit(index: number): string {
  if (index <= 0) return "B";
  if (index === 1) return "KB";
  if (index === 2) return "MB";
  return "GB";
}

export function formatInt(n: number): string {
  return INT_FMT.format(Math.round(n));
}

/** 台北時間窗：同日 YYYY-MM-DD HH:mm ～ HH:mm；跨日 YYYY-MM-DD HH:mm ～ YYYY-MM-DD HH:mm。 */
export function formatTimeWindow(startIso: string, endIso: string): string {
  const start = formatTaipei(startIso);
  const end = formatTaipei(endIso);
  if (start.length >= 16 && end.length >= 16 && start.slice(0, 10) === end.slice(0, 10)) {
    return `${start} ～ ${end.slice(11)}`;
  }
  return `${start} ～ ${end}`;
}

export function formatFlowCounts(flowCount: number, packetCount: number): string {
  return `${formatInt(flowCount)} 筆連線 · ${formatInt(packetCount)} 封包`;
}

/** 間隔毫秒格式化：< 1000ms 顯示 X ms；>= 1000ms 顯示 X.X s。 */
export function formatIntervalMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** flow_count >= 2 且三項間隔皆有值時回傳文案；單筆連線缺值時回傳 null。 */
export function formatIntervals(data: CaseFactsResponse): string | null {
  if (
    data.flow_count === undefined ||
    data.flow_count < 2 ||
    data.interval_median_ms === undefined ||
    data.interval_min_ms === undefined ||
    data.interval_max_ms === undefined
  ) {
    return null;
  }
  return `中位 ${formatIntervalMs(data.interval_median_ms)} · 最短 ${formatIntervalMs(data.interval_min_ms)} · 最長 ${formatIntervalMs(data.interval_max_ms)}`;
}

/** 1024 進位：B 取整數，KB／MB／GB 至多 1 位小數。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < 3) {
    value /= 1024;
    unit += 1;
  }
  const rounded = Math.round(value * 10) / 10;
  if (rounded >= 1024 && unit < 3) {
    return `1 ${byteUnit(unit + 1)}`;
  }
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} ${byteUnit(unit)}`;
}

export function formatTraffic(bytesOut: number, bytesIn: number): string {
  return `上傳 ${formatBytes(bytesOut)} · 下載 ${formatBytes(bytesIn)}`;
}

export function formatDstVariety(ips: number, ports: number, apps: number): string {
  return `${formatInt(ips)} 個 IP · ${formatInt(ports)} 個埠 · ${formatInt(apps)} 個應用`;
}
