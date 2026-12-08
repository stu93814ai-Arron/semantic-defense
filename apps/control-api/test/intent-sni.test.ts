/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀意圖原始碼，確認沒有 SNI 原文 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseMonitorCaseSummary, type MonitorCaseSummary } from "@semantic-defense/contracts";
import { createFlowTables } from "@semantic-defense/flow-store/testing";
import { IntentChannelPool } from "../src/intent/channels.js";
import { FakeIntentModel } from "../src/intent/fake.js";
import { buildApp, type ControlApi } from "./helpers/app.js";
import { openFlow, resetAdviceRows } from "./helpers/advice-seed.js";
import { T0 } from "./helpers/judge.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * SNI 只加不減。SNI 加分不能單獨讓分數跨過 0.90 自動列入，最多只能推進到人工審核區。
 * 實作後 it.fails 已改回 it()。總召 12/9 04:19：相異數至少 6 才加 0.05。
 */

const PHRASE = "SNI 加分不能單獨讓分數跨過 0.90 自動列入，最多只能推進到人工審核區";
const CANARY = "canary-host.example";
const BASE = {
  case_id: "intent-case-1",
  window_start: "2026-12-03T01:00:00.000Z", window_end: "2026-12-03T01:05:00.000Z",
  n: 20, u: 20, s: 0.3, h: true, confidence: 0.6, reasons: ["n"],
  top_dst_ports: [
    { port: 1, count: 4 }, { port: 2, count: 4 }, { port: 3, count: 4 },
    { port: 4, count: 4 }, { port: 5, count: 4 },
  ],
  port_ranges: { well_known: 0, registered: 0, dynamic: 20 },
  app_count: 1, sensor_count: 1, src_scope: "public" as const,
  bytes_out: { min: 0, median: 10, max: 20 }, packets: { min: 1, median: 2, max: 3 },
};

type Advice = {
  model_score: number; intent_class: string; recommend_list: boolean;
  suggested_ttl_hours: number | null; explanation: string[];
};

function summary(over: Record<string, unknown> = {}): MonitorCaseSummary {
  const parsed = parseMonitorCaseSummary({ ...BASE, ...over });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.value;
}

async function advise(input: MonitorCaseSummary): Promise<Advice> {
  return await new FakeIntentModel().advise(input, new AbortController().signal) as Advice;
}

describe("SNI 加分", () => {
  it("省略三欄與只有憑證數都不改分數，分類與說明也不看 SNI", async () => {
    const plain = await advise(summary());
    const certs = await advise(summary({ cert_fp_distinct_count: 40 }));
    const few = await advise(summary({ sni_missing_ratio: 0, sni_distinct_count: 5 }));
    expect(plain.model_score).toBe(0.86);
    expect(certs).toEqual(plain);
    expect(few.intent_class).toBe(plain.intent_class);
    expect(few.recommend_list).toBe(plain.recommend_list);
    expect(few.suggested_ttl_hours).toBe(plain.suggested_ttl_hours);
    expect(few.explanation).toEqual(plain.explanation);
    expect(few.model_score).toBe(plain.model_score);
  });

  it("相異數至少 6 才加 0.05，加完仍不超過 1", async () => {
    const plain = await advise(summary({ s: 0.1, h: false }));
    const six = await advise(summary({ s: 0.1, h: false, sni_missing_ratio: 0, sni_distinct_count: 6 }));
    const many = await advise(summary({ s: 0.1, h: false, sni_missing_ratio: 0, sni_distinct_count: 10000 }));
    expect(plain.model_score).toBe(0.67);
    expect(six.model_score).toBe(0.72);
    expect(many.model_score).toBe(six.model_score);
    const full = await advise(summary({ s: 1, sni_missing_ratio: 0, sni_distinct_count: 6 }));
    expect(full.model_score).toBeLessThanOrEqual(1);
    expect(full.model_score).toBe(1);
  });

  it("0.86 與 0.89 加分後仍低於 0.90，停在人工審核區", async () => {
    const low = await advise(summary({ sni_missing_ratio: 0, sni_distinct_count: 6 }));
    const near = await advise(summary({ s: 0.45, sni_missing_ratio: 0, sni_distinct_count: 6 }));
    expect(low.model_score).toBe(0.899);
    expect(near.model_score).toBe(0.899);
    expect(low.model_score).toBeLessThan(0.9);
    expect(near.model_score).toBeLessThan(0.9);
  });

  it("比例不是有限數字或欄位形狀不對時加分是 0，也不丟例外", async () => {
    const plain = await advise(summary());
    const nan = { ...summary(), sni_missing_ratio: Number.NaN, sni_distinct_count: 6 };
    const forged = { ...summary(), sni_missing_ratio: { bad: true }, sni_distinct_count: 10000 };
    await expect(advise(nan)).resolves.toMatchObject({ model_score: plain.model_score });
    await expect(advise(forged as unknown as MonitorCaseSummary)).resolves.toMatchObject({ model_score: plain.model_score });
  });
});

describe("SNI 原文不進建議", () => {
  it("程式註解寫明 SNI 加分停在人工審核區，且意圖路徑沒有原文欄名", () => {
    const repo = fileURLToPath(new URL("..", import.meta.url));
    const fake = readFileSync(join(repo, "src/intent/fake.ts"), "utf8");
    expect(fake).toContain(PHRASE);
    const intent = join(repo, "src/intent");
    for (const name of readdirSync(intent)) {
      if (!name.endsWith(".ts")) continue;
      const src = readFileSync(join(intent, name), "utf8");
      expect(src, name).not.toContain("tls_sni");
      expect(src, name).not.toContain("tls_server_cert_sha256");
      expect(src, name).not.toContain("sni_status");
    }
    const advice = readFileSync(join(repo, "src/case-advice.ts"), "utf8");
    expect(advice).not.toContain("tls_sni");
    expect(advice).not.toContain("sni_status");
  });
});

describe("窗內原文不進稽核", () => {
  let app: ControlApi;
  beforeAll(async () => {
    app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => T0 });
    await createFlowTables(app.db);
  });
  afterAll(async () => { if (app) await app.close(); });
  beforeEach(async () => { await resetAdviceRows(app); });

  it("流量裡的 SNI 原文不會出現在稽核或日誌", async () => {
    await openFlow(app, "64.0.113.20");
    await app.db.query("UPDATE flow_events SET tls_sni = $1", [CANARY]);
    const lines: string[] = [];
    const href = new URL("../src/case-advice.js", import.meta.url).href;
    const mod = await import(href) as { runCaseAdviceStep: (db: ControlApi["db"], opts: object) => Promise<void> };
    await mod.runCaseAdviceStep(app.db, {
      model: new FakeIntentModel(),
      pool: new IntentChannelPool({ total: 8, chat: 2, analysis: 6 }),
      now: () => T0,
      log: {
        warn: (obj: object, msg?: string) => { lines.push(JSON.stringify(obj), msg ?? ""); },
        error: (obj: object, msg?: string) => { lines.push(JSON.stringify(obj), msg ?? ""); },
      },
    });
    const audits = JSON.stringify((await app.db.query("SELECT detail FROM audit_events")).rows);
    expect(lines.join("\n")).not.toContain(CANARY);
    expect(audits).not.toContain(CANARY);
  });
});
