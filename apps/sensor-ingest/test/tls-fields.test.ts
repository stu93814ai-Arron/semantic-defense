import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildIngest, openTestDb, seedToken } from "./helpers.js";

/**
 * O5a ingest（總召 12/2 15:02 裁示）。實作後 it.fails 已改回 it()。
 * 合法可省略欄位寫入；不合法整筆 400，且回應與 log 不回顯原文。
 * 客戶端憑證欄位不得寫成 tls_server_cert_sha256。
 */

let db: Awaited<ReturnType<typeof openTestDb>>;
beforeAll(async () => { db = await openTestDb(); });
afterAll(async () => { await db?.close(); });
beforeEach(async () => { await db.reset(); });

const IN = "10.1.2.3";
const T0 = 1_800_000_000_000;
const HASH = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SNI = "cdn.example.com";
const flow = (extra: Record<string, unknown> = {}) => ({
  flow_id: randomUUID(), app_id: "app-1", ts: "2027-01-15T07:00:00Z", src_ip: "64.0.113.5", dst_ip: "10.0.0.1",
  src_port: 51234, dst_port: 443, protocol: "tcp", bytes_in: 10, bytes_out: 20, packets: 3, duration_ms: 5, ...extra,
});

async function setup(lines: string[]) {
  const app = await buildIngest({
    db, requireHttps: false, now: () => T0,
    logger: { level: "info", stream: { write: (line: string) => { lines.push(line); } } },
  });
  const token = await seedToken(db, ["10.0.0.0/8"]);
  const post = (payload: unknown) => app.inject({
    method: "POST", url: "/v1/flows", remoteAddress: IN,
    headers: { authorization: `Bearer ${token}` }, payload: payload as object,
  });
  return { app, post };
}

const FIX = new URL("../../../packages/contracts/fixtures/flows/client-cert-negative.json", import.meta.url);

describe("O5a POST /v1/flows TLS 欄位（總召 12/2 15:02 裁示）", () => {
  it("省略為 NULL；合法值寫入；201、回應與 log 不含原文", async () => {
    const lines: string[] = [];
    const { app, post } = await setup(lines);
    expect((await post(flow())).statusCode).toBe(201);
    const empty = await db.query<{ tls_sni: string | null; tls_server_cert_sha256: string | null }>(
      "SELECT tls_sni, tls_server_cert_sha256 FROM flow_events");
    expect(empty.rows).toEqual([{ tls_sni: null, tls_server_cert_sha256: null }]);
    const r = await post(flow({ tls_sni: SNI, tls_server_cert_sha256: HASH }));
    expect(r.statusCode).toBe(201);
    expect(r.body).not.toContain(SNI);
    expect(r.body).not.toContain(HASH);
    const rows = await db.query<{ tls_sni: string | null; tls_server_cert_sha256: string | null }>(
      "SELECT tls_sni, tls_server_cert_sha256 FROM flow_events ORDER BY received_at");
    expect(rows.rows[1]).toEqual({ tls_sni: SNI, tls_server_cert_sha256: HASH });
    const logged = lines.join("\n");
    expect(logged).not.toContain(SNI);
    expect(logged).not.toContain(HASH);
    await app.close();
  });

  it("不合法整筆 400，不回顯、不入庫、不進 log、不寫 flow_rejections", async () => {
    const lines: string[] = [];
    const { app, post } = await setup(lines);
    const sni = "Bad_Host.example";
    const hash = `zz-not-hex-${"ab".repeat(20)}`;
    const r = await post(flow({ tls_sni: sni, tls_server_cert_sha256: hash }));
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain(sni);
    expect(r.body).not.toContain(hash);
    expect(r.body).not.toContain("unrecognized_keys");
    const n = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM flow_events");
    expect(n.rows[0]!.n).toBe("0");
    const rej = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM flow_rejections");
    expect(rej.rows[0]!.n).toBe("0");
    const logged = lines.join("\n");
    expect(logged).not.toContain(sni);
    expect(logged).not.toContain(hash);
    const mixed = await post(flow({ tls_sni: SNI, tls_server_cert_sha256: hash }));
    expect(mixed.statusCode).toBe(400);
    expect(mixed.body).not.toContain(SNI);
    expect(mixed.body).not.toContain(hash);
    await app.close();
  });

  it("負向 fixture：客戶端憑證不產生 tls_server_cert_sha256", async () => {
    const lines: string[] = [];
    const { app, post } = await setup(lines);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 固定 fixture 路徑
    const fx = JSON.parse(readFileSync(FIX, "utf8")) as { leafDerSha256: string; subject: string; pem: string };
    const r = await post(flow({
      tls_client_cert_sha256: fx.leafDerSha256, self_signed: true, expired: false, name_mismatch: true,
      subject: fx.subject, pem: fx.pem,
    }));
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain(fx.leafDerSha256);
    expect(r.body).not.toContain(fx.subject);
    expect(r.body).not.toContain("BEGIN CERTIFICATE");
    const rows = await db.query<{ tls_server_cert_sha256: string | null }>(
      "SELECT tls_server_cert_sha256 FROM flow_events");
    expect(rows.rows).toEqual([]);
    expect(lines.join("\n")).not.toContain(fx.leafDerSha256);
    expect(lines.join("\n")).not.toContain(fx.subject);
    await app.close();
  });
});
