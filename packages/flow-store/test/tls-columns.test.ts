import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { FlowMetadataEvent } from "@semantic-defense/contracts";
import { RETENTION_MS, ensureFlowSchema, insertFlow, purgeExpired, type FlowDb } from "../src/write.js";
import { useSchemaDb, type SchemaDb } from "./helpers.js";

/**
 * O5a flow_events 兩欄（總召 12/2 15:02 裁示）。實作後 it.fails 已改回 it()。
 * 遷移補 nullable 欄；寫入後隨 7 天清除一起刪；指紋 CHECK 拒非 64 小寫 hex。
 */

const RESET = ["DROP TABLE IF EXISTS flow_events", "DROP TABLE IF EXISTS flow_rejections", "DROP FUNCTION IF EXISTS flow_ts_ms(TEXT)"];
const ref = useSchemaDb("sd_flow_store_tls", RESET);
let h: SchemaDb;
let db: FlowDb;
beforeEach(() => { h = ref.h; db = h.db; });

const T0 = 1_800_000_000_000;
const HASH = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SNI = "keep.example.com";
const flow = (extra: Record<string, unknown> = {}): FlowMetadataEvent => ({
  flow_id: randomUUID(), app_id: "app-1", ts: "2026-11-05T12:00:00Z", src_ip: "203.0.113.5", dst_ip: "10.0.0.1",
  src_port: 51234, dst_port: 443, protocol: "tcp", bytes_in: 10, bytes_out: 20, packets: 3, duration_ms: 5,
  ...extra,
} as FlowMetadataEvent);

describe("O5a tls 欄遷移與 7 天保留（總召 12/2 15:02 裁示）", () => {
  it("舊表補上兩欄，既有列為 NULL；重跑不改值", async () => {
    await ensureFlowSchema(db);
    await h.exec("ALTER TABLE flow_events DROP COLUMN IF EXISTS tls_sni");
    await h.exec("ALTER TABLE flow_events DROP COLUMN IF EXISTS tls_server_cert_sha256");
    await db.query(
      `INSERT INTO flow_events (flow_id, app_id, ts, src_ip, dst_ip, src_port, dst_port, protocol, bytes_in, bytes_out,
         packets, duration_ms, sensor_id, received_at) VALUES ($1,'app-1','2026-11-05T12:00:00Z','64.0.113.5','64.0.113.9',
         1,2,'tcp',0,0,1,0,'s-old',$2)`,
      [randomUUID(), T0],
    );
    await ensureFlowSchema(db);
    await ensureFlowSchema(db);
    const cols = await db.query<{ column_name: string; data_type: string; is_nullable: string }>(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'flow_events'
         AND column_name IN ('tls_sni', 'tls_server_cert_sha256') ORDER BY column_name`);
    expect(cols.rows).toEqual([
      { column_name: "tls_server_cert_sha256", data_type: "text", is_nullable: "YES" },
      { column_name: "tls_sni", data_type: "text", is_nullable: "YES" },
    ]);
    const vals = await db.query<{ tls_sni: string | null; tls_server_cert_sha256: string | null }>(
      "SELECT tls_sni, tls_server_cert_sha256 FROM flow_events");
    expect(vals.rows).toEqual([{ tls_sni: null, tls_server_cert_sha256: null }]);
  });

  it("寫入兩欄；滿 7 天連同原文刪除，未滿的留下", async () => {
    await ensureFlowSchema(db);
    const old = flow({ tls_sni: SNI, tls_server_cert_sha256: HASH });
    const young = flow({ tls_sni: "young.example.com", tls_server_cert_sha256: HASH });
    expect(await insertFlow(db, old, "s-1", T0)).toBe(true);
    expect(await insertFlow(db, young, "s-1", T0 + 1)).toBe(true);
    expect(await purgeExpired(db, T0 + RETENTION_MS)).toBeGreaterThanOrEqual(1);
    const left = await db.query<{ tls_sni: string | null }>("SELECT tls_sni FROM flow_events ORDER BY received_at");
    expect(left.rows.map((r) => r.tls_sni)).toEqual(["young.example.com"]);
    expect(JSON.stringify(left.rows)).not.toContain(SNI);
  });

  it("指紋 CHECK 拒大寫與非 hex；SNI CHECK 拒大寫；合法值可改寫", async () => {
    await ensureFlowSchema(db);
    expect(await insertFlow(db, flow({ tls_sni: "ok.example", tls_server_cert_sha256: HASH }), "s-1", T0)).toBe(true);
    const read = await db.query<{ tls_sni: string; tls_server_cert_sha256: string }>(
      "SELECT tls_sni, tls_server_cert_sha256 FROM flow_events");
    expect(read.rows).toEqual([{ tls_sni: "ok.example", tls_server_cert_sha256: HASH }]);
    await expect(db.query("UPDATE flow_events SET tls_server_cert_sha256 = $1", ["A".repeat(64)])).rejects.toThrow();
    await expect(db.query("UPDATE flow_events SET tls_server_cert_sha256 = $1", ["zz"])).rejects.toThrow();
    await expect(db.query("UPDATE flow_events SET tls_sni = $1", ["Bad_Host.example"])).rejects.toThrow();
    await db.query("UPDATE flow_events SET tls_sni = $1", ["still-ok.example"]);
    const after = await db.query<{ tls_sni: string; tls_server_cert_sha256: string }>(
      "SELECT tls_sni, tls_server_cert_sha256 FROM flow_events");
    expect(after.rows).toEqual([{ tls_sni: "still-ok.example", tls_server_cert_sha256: HASH }]);
  });
});
