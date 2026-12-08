import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { parseFlowMetadataEvent } from "../src/index.js";

/**
 * O5a 流量契約（總召 12/2 15:02 裁示）。實作後 it.fails 已改回 it()。
 * tls_sni、tls_server_cert_sha256 可省略；不合法整份拒收且錯誤不含原文。
 * 客戶端憑證、三個憑證布林、憑證文字不產生伺服端指紋。TLS 1.3 省略指紋。
 */

type Obj = Record<string, unknown>;
type LeafFn = (input: unknown) => unknown;
const HASH = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const ROOT = new URL("../fixtures/", import.meta.url);
// eslint-disable-next-line security/detect-non-literal-fs-filename -- 路徑僅來自本檔固定清單
const load = (p: string): Obj => JSON.parse(readFileSync(new URL(p, ROOT), "utf8")) as Obj;
const leafFn = (): LeafFn | undefined =>
  (contracts as { serverLeafCertSha256?: LeafFn }).serverLeafCertSha256;

const base = (): Obj => ({
  flow_id: "550e8400-e29b-41d4-a716-446655440000",
  app_id: "orders-app",
  ts: "2026-11-05T12:00:00.000Z",
  src_ip: "192.0.2.10",
  dst_ip: "198.51.100.20",
  src_port: 51234,
  dst_port: 443,
  protocol: "tcp",
  bytes_in: 0,
  bytes_out: 0,
  packets: 0,
  duration_ms: 0,
});
const patch = (p: Obj): Obj => ({ ...base(), ...p });
const tlsOf = (v: object) => v as { tls_sni?: string; tls_server_cert_sha256?: string };
const label = (n: number, ch: string) => ch.repeat(n);
const NAME_253 = `${label(63, "a")}.${label(63, "b")}.${label(63, "c")}.${label(61, "d")}`;

describe("O5a 可省略 TLS 欄位（總召 12/2 15:02 裁示）", () => {
  it("省略或合法 LDH／64 小寫 hex 收下，且不改寫（含 ECH outer SNI、punycode）", () => {
    expect(NAME_253.length).toBe(253);
    const absent = parseFlowMetadataEvent(base());
    expect(absent.ok).toBe(true);
    if (absent.ok) {
      expect(tlsOf(absent.value).tls_sni).toBeUndefined();
      expect(tlsOf(absent.value).tls_server_cert_sha256).toBeUndefined();
    }
    for (const sni of ["cdn.example.com", "public.example.com", "xn--fiqs8s.example", "a", "a-b.example",
      `${label(63, "a")}.example`, NAME_253, "10.0.0.1.example"]) {
      const r = parseFlowMetadataEvent(patch({ tls_sni: sni, tls_server_cert_sha256: HASH }));
      expect(r.ok, sni).toBe(true);
      if (r.ok) {
        expect(tlsOf(r.value).tls_sni).toBe(sni);
        expect(tlsOf(r.value).tls_server_cert_sha256).toBe(HASH);
      }
    }
  });

  it("不合法 SNI 或指紋整份拒收，錯誤不含原文、也不是未知鍵", () => {
    const badSni = ["Example.COM", "example.com.", ".example.com", "ex..ample.com", "a_b.example", "192.0.2.55",
      "2001:db8::1", "::1", "例子.example", "-bad.example", "bad-.example", "ok.example-", "",
      `${label(64, "a")}.example`, `${NAME_253}e`, " example.com", "example.com ", "XN--fiqs8s.example"];
    for (const sni of badSni) {
      const r = parseFlowMetadataEvent(patch({ tls_sni: sni }));
      expect(r.ok, sni).toBe(false);
      const body = JSON.stringify(r);
      if (sni.length > 2) expect(body, sni).not.toContain(sni);
      expect(body).not.toContain("unrecognized_keys");
    }
    const badHash = ["A".repeat(64), "g".repeat(64), HASH.slice(0, 63), `${HASH}a`, `${HASH} `, ` ${HASH}`, ""];
    for (const hash of badHash) {
      const r = parseFlowMetadataEvent(patch({ tls_server_cert_sha256: hash }));
      expect(r.ok, hash).toBe(false);
      const body = JSON.stringify(r);
      if (hash.length > 2) expect(body).not.toContain(hash);
      expect(body).not.toContain("unrecognized_keys");
    }
    for (const extra of [{ tls_sni: null }, { tls_sni: 1 }, { tls_server_cert_sha256: null }, { tls_server_cert_sha256: 1 }]) {
      const r = parseFlowMetadataEvent(patch(extra));
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain("unrecognized_keys");
    }
  });
});

describe("O5a 不收客戶端憑證與非伺服端 leaf（總召 12/2 15:02 裁示）", () => {
  it("不收三個憑證布林、客戶端欄位與憑證文字", () => {
    const marker = "CN=client-marker-do-not-store.example";
    const hash = "0123456789abcdef".repeat(4);
    for (const extra of [{ self_signed: true }, { expired: false }, { name_mismatch: true },
      { tls_client_cert_sha256: hash }, { subject: marker }, { san: marker },
      { pem: `-----BEGIN CERTIFICATE-----${marker}` }]) {
      const r = parseFlowMetadataEvent(patch(extra));
      expect(r.ok).toBe(false);
      const body = JSON.stringify(r);
      expect(body).not.toContain(marker);
      expect(body).not.toContain(hash);
    }
  });

  it("負向 fixture：客戶端憑證與 TLS 1.3 不產生指紋；伺服端 leaf 只回雜湊", () => {
    const fn = leafFn();
    expect(typeof fn).toBe("function");
    const client = load("flows/client-cert-negative.json");
    const tls13 = load("flows/tls13-omit.json");
    const server = load("flows/server-leaf.json");
    expect(fn!(client)).toBeUndefined();
    expect(fn!(tls13)).toBeUndefined();
    expect(fn!(server)).toBe(server.leafDerSha256);
    expect(fn!(server)).not.toBe(server.subject);
    expect(String(fn!(server))).not.toContain("BEGIN");
    expect(fn!({ ...server, tls: "1.0" })).toBe(server.leafDerSha256);
    expect(fn!({ ...server, tls: "1.1" })).toBe(server.leafDerSha256);
    expect(fn!({ ...server, direction: "client_to_server" })).toBeUndefined();
    expect(fn!({ ...server, tls: "1.4" })).toBeUndefined();
    expect(fn!({ ...server, tls: 13 })).toBeUndefined();
    expect(fn!({ ...server, leafDerSha256: "ABC" })).toBeUndefined();
    expect(fn!({ ...server, leafDerSha256: 1 })).toBeUndefined();
    expect(fn!({ ...client, self_signed: false, subject: client.subject })).toBeUndefined();
  });
});

describe("O5a 原文不進摘要與判定投影", () => {
  it("意圖程式與 toFlow 不含 tls_sni／tls_server_cert_sha256", () => {
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const intent = join(repo, "apps/control-api/src/intent");
    for (const name of readdirSync(intent)) {
      if (!name.endsWith(".ts")) continue;
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 檔名來自本倉庫 intent 目錄
      const src = readFileSync(join(intent, name), "utf8");
      expect(src, name).not.toContain("tls_sni");
      expect(src, name).not.toContain("tls_server_cert_sha256");
    }
    const judge = readFileSync(join(repo, "apps/control-api/src/judge.ts"), "utf8");
    const toFlow = judge.slice(judge.indexOf("const toFlow"), judge.indexOf("export const HIT_WHILE_LISTED"));
    expect(toFlow).not.toContain("tls_sni");
    expect(toFlow).not.toContain("tls_server_cert_sha256");
  });
});
