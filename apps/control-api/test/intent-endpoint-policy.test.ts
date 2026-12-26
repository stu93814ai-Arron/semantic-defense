import { describe, expect, it } from "vitest";

/**
 * 4b 本地端點政策與 SSRF。實作後 it.fails 已改回 it()。
 * 預設只允許 loopback；錯誤只點名 INTENT_MODEL_URL。
 */

type Endpoint = { protocol: "http:" | "https:"; hostname: string; port: number; tls: boolean };
type Pin = { address: string; family: 4 | 6 };
type Lookup = (host: string) => Promise<Array<{ address: string; family: number }>>;
type Policy = {
  parseLocalEndpoint(raw: string | undefined): Endpoint;
  isLoopbackAddress(ip: string): boolean;
  pinLoopback(host: string, lookup: Lookup): Promise<Pin>;
};

async function loadPolicy(): Promise<Policy> {
  const href = new URL("../src/intent-adapters/endpoint-policy.js", import.meta.url).href;
  return await import(href) as Policy;
}

function thrown(fn: () => unknown): Error {
  try { fn(); } catch (err) {
    if (err instanceof Error) return err;
    throw new Error("non-error");
  }
  throw new Error("no-throw");
}

function refuseUrl(parse: Policy["parseLocalEndpoint"], raw: string | undefined): void {
  const err = thrown(() => parse(raw));
  expect(err.message).toBe("INTENT_MODEL_URL is invalid");
  if (raw) expect(err.message.includes(raw)).toBe(false);
}

const BAD = [
  "http://user:pass@127.0.0.1:11434",
  "http://127.0.0.1:11434/?x=1",
  "http://127.0.0.1:11434/#frag",
  "http://8.8.8.8:11434",
  "http://10.0.0.1:11434",
  "http://192.168.1.1:11434",
  "http://172.16.0.1:11434",
  "http://169.254.1.1:11434",
  "http://0.0.0.0:11434",
  "http://[::]:11434",
  "http://224.0.0.1:11434",
  "http://[::ffff:127.0.0.1]:11434",
  "http://[64:ff9b::7f00:1]:11434",
  "https://api.deepseek.com",
  "https://dashscope.aliyuncs.com",
  "https://open.bigmodel.cn",
  "https://api.moonshot.cn",
  "https://api.minimax.chat",
  "https://aip.baidubce.com",
  "https://ark.cn-beijing.volces.com",
  "https://spark-api.xf-yun.com",
  "ftp://127.0.0.1:11434",
  "http://example.test:11434",
];

describe("本地意圖模型端點政策", () => {
  it.fails("loopback 與 localhost 的 http／https 通過，預設埠依 scheme", async () => {
    const { parseLocalEndpoint } = await loadPolicy();
    expect(parseLocalEndpoint("http://127.0.0.1:11434")).toMatchObject({
      protocol: "http:", hostname: "127.0.0.1", port: 11434, tls: false,
    });
    expect(parseLocalEndpoint("https://[::1]")).toMatchObject({
      protocol: "https:", hostname: "::1", port: 443, tls: true,
    });
    expect(parseLocalEndpoint("http://localhost:8080")).toMatchObject({ hostname: "localhost", port: 8080 });
    expect(parseLocalEndpoint("http://127.0.0.2:9")).toMatchObject({ hostname: "127.0.0.2" });
  });

  it.fails("userinfo、query、fragment、非 loopback、映射位址與中國 API 主機皆拒絕", async () => {
    const { parseLocalEndpoint } = await loadPolicy();
    refuseUrl(parseLocalEndpoint, undefined);
    for (const raw of BAD) refuseUrl(parseLocalEndpoint, raw);
  });

  it.fails("isLoopbackAddress 只接受 127/8 與 ::1", async () => {
    const { isLoopbackAddress } = await loadPolicy();
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("127.1.2.3")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("10.0.0.1")).toBe(false);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(false);
    expect(isLoopbackAddress("8.8.8.8")).toBe(false);
  });

  it.fails("localhost 解析結果必須全部是 loopback，並釘住第一個位址", async () => {
    const { pinLoopback } = await loadPolicy();
    const ok = await pinLoopback("localhost", async () => [{ address: "127.0.0.1", family: 4 }]);
    expect(ok).toEqual({ address: "127.0.0.1", family: 4 });
    await expect(pinLoopback("localhost", async () => [
      { address: "127.0.0.1", family: 4 }, { address: "8.8.8.8", family: 4 },
    ])).rejects.toThrow(/loopback|INTENT_MODEL_URL|ssrf/i);
    await expect(pinLoopback("127.0.0.1", async () => [])).resolves.toEqual({ address: "127.0.0.1", family: 4 });
  });
});
