import { beforeEach, describe, expect, it } from "vitest";
import { ensureFlowSchema, type FlowDb } from "../src/write.js";
import { useSchemaDb, type SchemaDb } from "./helpers.js";

/**
 * TLS CHECK 與 reason CHECK 同一種遷移：短交易內 ADD NOT VALID，交易外 VALIDATE。
 * 實作前 it.fails；修正後改回 it()。
 */

const RESET = ["DROP TABLE IF EXISTS flow_events", "DROP TABLE IF EXISTS flow_rejections", "DROP FUNCTION IF EXISTS flow_ts_ms(TEXT)"];
const ref = useSchemaDb("sd_flow_store_tls_chk", RESET);
let h: SchemaDb;
let db: FlowDb;
beforeEach(() => { h = ref.h; db = h.db; });

const CHECKS = ["flow_events_tls_sni_check", "flow_events_tls_cert_sha_check", "flow_rejections_reason_check"] as const;
const pos = (sqls: string[], pred: (s: string) => boolean): number => sqls.findIndex(pred);

describe("TLS CHECK 遷移對齊 reason CHECK", () => {
  it.fails("NOT VALID 在短交易內、VALIDATE 在交易外，最後已驗證，重跑不重建", async () => {
    await ensureFlowSchema(db);
    await h.exec("ALTER TABLE flow_events DROP CONSTRAINT IF EXISTS flow_events_tls_sni_check");
    await h.exec("ALTER TABLE flow_events DROP CONSTRAINT IF EXISTS flow_events_tls_cert_sha_check");
    await h.exec("ALTER TABLE flow_rejections DROP CONSTRAINT IF EXISTS flow_rejections_reason_check");
    const sqls: string[] = [];
    const wrap: FlowDb = {
      query: (sql, params) => db.query(sql, params),
      withSession: (fn) => db.withSession(async (q) => fn({
        query: async (sql, params) => { sqls.push(sql); return q.query(sql, params); },
      })),
    };
    await ensureFlowSchema(wrap);
    const commitAt = pos(sqls, (s) => s === "COMMIT");
    for (const name of CHECKS) {
      const addAt = pos(sqls, (s) => s.includes(`ADD CONSTRAINT ${name}`) && s.includes("NOT VALID"));
      const valAt = pos(sqls, (s) => s.includes(`VALIDATE CONSTRAINT ${name}`));
      expect(addAt, name).toBeGreaterThanOrEqual(0);
      expect(addAt, name).toBeLessThan(commitAt);
      expect(valAt, name).toBeGreaterThan(commitAt);
    }
    const chk = await db.query<{ conname: string; convalidated: boolean }>(
      `SELECT c.conname, c.convalidated FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = current_schema() AND t.relname = 'flow_events'
         AND c.conname IN ('flow_events_tls_sni_check', 'flow_events_tls_cert_sha_check')
       ORDER BY c.conname`);
    expect(chk.rows).toEqual([
      { conname: "flow_events_tls_cert_sha_check", convalidated: true },
      { conname: "flow_events_tls_sni_check", convalidated: true },
    ]);
    sqls.length = 0;
    await ensureFlowSchema(wrap);
    const again = sqls.filter((s) => /ADD CONSTRAINT flow_events_tls_|VALIDATE CONSTRAINT flow_events_tls_/.test(s));
    expect(again).toEqual([]);
  });
});
