import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMonitorCaseSummary, type MonitorCaseSummary } from "@semantic-defense/contracts";
import { buildApp } from "./helpers/app.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * 4b Grok 配接器與環境載入。實作後 it.fails 已改回 it()。
 * 金鑰只用 test-placeholder-grok-key；不連真實 api.x.ai。
 */

const FAKE_KEY = "test-placeholder-grok-key";
const BASE = {
  case_id: "intent-case-1",
  window_start: "2026-12-03T01:00:00.000Z", window_end: "2026-12-03T01:05:00.000Z",
  n: 6, u: 1, s: 0.1, h: false, confidence: 0.2, reasons: ["n"],
  top_dst_ports: [{ port: 443, count: 6 }],
  port_ranges: { well_known: 6, registered: 0, dynamic: 0 },
  app_count: 2, sensor_count: 3, src_scope: "private",
  bytes_out: { min: 0, median: 10, max: 20 }, packets: { min: 1, median: 2, max: 3 },
};
const ADVICE = {
  model_score: 0.62, intent_class: "port_scan", recommend_list: true, suggested_ttl_hours: 12,
  explanation: ["短時間連向多個連接埠"],
};

type Model = {
  identity?: { id: string; version: string; kind: string };
  advise(summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown>;
};
type Target = { hostname: string; tls: boolean; headers: Record<string, string> };
type GrokMod = {
  createGrokIntentModel(
    env: Record<string, string | undefined>,
    hooks?: { transport?: (t: Target) => Promise<string> },
  ): Model;
};
type LoadMod = { loadIntentModel(env?: Record<string, string | undefined>): Model | null };

function summary(): MonitorCaseSummary {
  const parsed = parseMonitorCaseSummary(BASE);
  if (!parsed.ok) throw new Error("summary");
  return parsed.value;
}

async function loadGrok(): Promise<GrokMod> {
  const href = new URL("../src/intent-adapters/grok.js", import.meta.url).href;
  return await import(href) as GrokMod;
}
async function loadFactory(): Promise<LoadMod> {
  const href = new URL("../src/intent-adapters/load.js", import.meta.url).href;
  return await import(href) as LoadMod;
}

function grokEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    INTENT_MODEL_PROVIDER: "grok", INTENT_GROK_ENABLED: "1",
    GROK_API_KEY: FAKE_KEY, INTENT_GROK_MODEL: "grok-4", ...extra,
  };
}

afterEach(() => { vi.unstubAllEnvs(); });

describe("Grok 意圖模型配接器", () => {
  it.fails("預設關閉；缺 opt-in 或金鑰拒絕，訊息不含金鑰", async () => {
    const { createGrokIntentModel } = await loadGrok();
    expect(() => createGrokIntentModel(grokEnv({ INTENT_GROK_ENABLED: undefined }))).toThrow("INTENT_GROK_ENABLED is invalid");
    expect(() => createGrokIntentModel(grokEnv({ GROK_API_KEY: undefined, XAI_API_KEY: undefined }))).toThrow("GROK_API_KEY is invalid");
    try { createGrokIntentModel(grokEnv({ GROK_API_KEY: undefined })); } catch (err) {
      expect(String(err)).not.toContain(FAKE_KEY);
    }
  });

  it.fails("固定 api.x.ai、Bearer 只在標頭，回傳解析後建議且身分為 grok", async () => {
    const { createGrokIntentModel } = await loadGrok();
    const seen: Target[] = [];
    const model = createGrokIntentModel(grokEnv(), {
      transport: async (t) => {
        seen.push(t);
        return JSON.stringify({ choices: [{ message: { content: JSON.stringify(ADVICE) } }] });
      },
    });
    expect(model.identity).toEqual({ id: "grok-4", version: "1", kind: "grok" });
    expect(JSON.stringify(model.identity)).not.toContain(FAKE_KEY);
    expect(await model.advise(summary(), new AbortController().signal)).toEqual(ADVICE);
    expect(seen[0]?.hostname).toBe("api.x.ai");
    expect(seen[0]?.tls).toBe(true);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${FAKE_KEY}`);
  });
});

describe("意圖模型環境載入與 buildApp 接線", () => {
  it.fails("未設或 off 為 null；local／grok 建立對應配接器；其他值拒絕", async () => {
    const { loadIntentModel } = await loadFactory();
    expect(loadIntentModel({})).toBeNull();
    expect(loadIntentModel({ INTENT_MODEL_PROVIDER: "off" })).toBeNull();
    expect(loadIntentModel({
      INTENT_MODEL_PROVIDER: "local", INTENT_MODEL_URL: "http://127.0.0.1:9", INTENT_MODEL_NAME: "llama-3",
    })?.identity?.kind).toBe("local");
    expect(loadIntentModel(grokEnv())?.identity?.kind).toBe("grok");
    expect(loadIntentModel({ INTENT_MODEL_PROVIDER: "local", GROK_API_KEY: FAKE_KEY, INTENT_MODEL_URL: "http://127.0.0.1:9", INTENT_MODEL_NAME: "gemma-2" })?.identity?.kind).toBe("local");
    expect(() => loadIntentModel({ INTENT_MODEL_PROVIDER: "openai" })).toThrow("INTENT_MODEL_PROVIDER is invalid");
  });

  it.fails("buildApp 未注入時讀環境；測試注入優先；非法設定拒絕啟動且不回顯", async () => {
    vi.stubEnv("INTENT_MODEL_PROVIDER", "local");
    vi.stubEnv("INTENT_MODEL_URL", "http://127.0.0.1:9");
    vi.stubEnv("INTENT_MODEL_NAME", "mistral-small");
    const app = await buildApp({ databaseUrl: requireDatabaseUrl() });
    try {
      expect(app.intentModel?.identity).toEqual({ id: "mistral-small", version: "1", kind: "local" });
    } finally { await app.close(); }
    const injected = { advise: () => Promise.resolve({}) };
    vi.stubEnv("INTENT_MODEL_PROVIDER", "nope");
    const app2 = await buildApp({ databaseUrl: requireDatabaseUrl(), intentModel: injected });
    try { expect(app2.intentModel).toBe(injected); } finally { await app2.close(); }
    vi.stubEnv("INTENT_MODEL_PROVIDER", "cloud");
    await expect(buildApp({ databaseUrl: requireDatabaseUrl() })).rejects.toThrow("INTENT_MODEL_PROVIDER is invalid");
  });
});
