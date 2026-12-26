import { promises as dns } from "node:dns";
import { isIP } from "node:net";

/** 本地推論端點：預設只允許 loopback。錯誤只點名 INTENT_MODEL_URL，不含 URL。 */

export type LookupFn = (host: string) => Promise<Array<{ address: string; family: number }>>;
export type LocalEndpoint = {
  protocol: "http:" | "https:";
  hostname: string;
  port: number;
  tls: boolean;
};
export type PinnedAddr = { address: string; family: 4 | 6 };

const CHINA_EXACT = new Set([
  "dashscope.aliyuncs.com", "api.moonshot.cn", "api.minimax.chat",
]);
const CHINA_SUFFIX = [
  ".deepseek.com", ".bigmodel.cn", ".baidubce.com", ".volces.com", ".xf-yun.com",
  ".moonshot.cn", ".minimax.chat",
];

function invalid(): never {
  throw new Error("INTENT_MODEL_URL is invalid");
}

function chinaHost(host: string): boolean {
  if (CHINA_EXACT.has(host) || host === "deepseek.com" || host === "bigmodel.cn") return true;
  for (const suffix of CHINA_SUFFIX) if (host.endsWith(suffix)) return true;
  return host.endsWith(".aliyuncs.com") || host === "baidubce.com" || host === "volces.com";
}

function loopbackV4(ip: string): boolean {
  const parts = ip.split(".");
  return parts.length === 4 && parts[0] === "127";
}

function mappedOrNat64(ip: string): boolean {
  const n = ip.toLowerCase();
  return n.startsWith("::ffff:") || n.startsWith("64:ff9b:");
}

/** 只接受 127.0.0.0/8 與 ::1。映射、NAT64、未指定與其他位址皆否。 */
export function isLoopbackAddress(ip: string): boolean {
  const addr = ip.split("%")[0] ?? ip;
  if (mappedOrNat64(addr)) return false;
  const v = isIP(addr);
  if (v === 4) return loopbackV4(addr);
  if (v === 6) return addr === "::1";
  return false;
}

function parseUrl(raw: string): URL {
  if (raw.includes("@") || raw.includes("?") || raw.includes("#")) invalid();
  try { return new URL(raw); } catch { invalid(); }
}

function hostOf(u: URL): string {
  const host = u.hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
  if (!host || chinaHost(host)) invalid();
  if (host !== "localhost" && !isLoopbackAddress(host)) invalid();
  return host;
}

function portOf(u: URL): number {
  const port = u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) invalid();
  return port;
}

function schemeOf(u: URL): "http:" | "https:" {
  if (u.protocol === "http:" || u.protocol === "https:") return u.protocol;
  invalid();
}

function assertPlainUrl(u: URL): void {
  if (u.username || u.password || u.search || u.hash) invalid();
  if (u.pathname !== "/" && u.pathname !== "") invalid();
}

/** 缺值、非 http(s)、userinfo、query、fragment、非根路徑或非 loopback 皆拒絕。 */
export function parseLocalEndpoint(raw: string | undefined): LocalEndpoint {
  const text = raw?.trim() ?? "";
  if (!text) invalid();
  const u = parseUrl(text);
  const protocol = schemeOf(u);
  assertPlainUrl(u);
  return { protocol, hostname: hostOf(u), port: portOf(u), tls: protocol === "https:" };
}

export async function defaultLookup(host: string): Promise<Array<{ address: string; family: number }>> {
  return dns.lookup(host, { all: true });
}

function familyOf(n: number): 4 | 6 {
  return n === 6 ? 6 : 4;
}

/** IP 字面值直接檢查；localhost 解析後每一筆都必須是 loopback，再釘住第一筆。 */
export async function pinLoopback(host: string, lookup: LookupFn): Promise<PinnedAddr> {
  const v = isIP(host);
  if (v !== 0) {
    if (!isLoopbackAddress(host)) invalid();
    return { address: host, family: familyOf(v) };
  }
  if (host !== "localhost") invalid();
  let all: Array<{ address: string; family: number }>;
  try { all = await lookup(host); } catch { throw new Error("intent model dns failed"); }
  if (all.length === 0) throw new Error("intent model dns failed");
  for (const row of all) if (!isLoopbackAddress(row.address)) invalid();
  const first = all[0]!;
  return { address: first.address, family: familyOf(first.family) };
}
