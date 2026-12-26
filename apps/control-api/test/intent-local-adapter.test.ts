import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { parseMonitorCaseSummary, type MonitorCaseSummary } from "@semantic-defense/contracts";

/**
 * 4b 本地 OpenAI 相容配接器。實作後 it.fails 已改回 it()。
 * 測試只打 loopback stub，afterEach 關閉。
 */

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
type LocalMod = {
  createLocalIntentModel(env: Record<string, string | undefined>): Model;
};

function summary(): MonitorCaseSummary {
  const parsed = parseMonitorCaseSummary(BASE);
  if (!parsed.ok) throw new Error("summary");
  return parsed.value;
}

async function loadLocal(): Promise<LocalMod> {
  const href = new URL("../src/intent-adapters/local.js", import.meta.url).href;
  return await import(href) as LocalMod;
}

type Stub = { port: number; close: () => Promise<void>; hits: IncomingMessage[]; bodies: string[] };

async function listen(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<Stub> {
  const hits: IncomingMessage[] = [];
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => { chunks.push(c); });
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      hits.push(req); bodies.push(body);
      handler(req, res, body);
    });
  });
  await new Promise<void>((ok) => { server.listen(0, "127.0.0.1", ok); });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    port, hits, bodies,
    close: () => new Promise((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
  };
}

function openaiOk(content: string): string {
  return JSON.stringify({ choices: [{ message: { content } }] });
}

const closes: Array<() => Promise<void>> = [];
afterEach(async () => { while (closes.length) await closes.pop()!(); });

function envFor(port: number): Record<string, string> {
  return {
    INTENT_MODEL_URL: `http://127.0.0.1:${port}`,
    INTENT_MODEL_NAME: "gemma-2",
  };
}

describe("本地意圖模型配接器", () => {
  it("POST /v1/chat/completions：固定前言、摘要 JSON、stream false，並解析建議", async () => {
    const stub = await listen((_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(openaiOk(JSON.stringify(ADVICE))); });
    closes.push(stub.close);
    const { createLocalIntentModel } = await loadLocal();
    const model = createLocalIntentModel(envFor(stub.port));
    expect(model.identity).toEqual({ id: "gemma-2", version: "1", kind: "local" });
    const got = await model.advise(summary(), new AbortController().signal);
    expect(got).toEqual(ADVICE);
    expect(stub.hits[0]?.url).toBe("/v1/chat/completions");
    expect(stub.hits[0]?.method).toBe("POST");
    const payload = JSON.parse(stub.bodies[0] ?? "{}") as { stream?: unknown; temperature?: unknown; messages?: Array<{ role: string; content: string }> };
    expect(payload.stream).toBe(false);
    expect(typeof payload.temperature).toBe("number");
    expect(payload.temperature).toBeLessThanOrEqual(0.2);
    expect(payload.messages?.[0]?.role).toBe("system");
    expect(payload.messages?.[1]).toEqual({ role: "user", content: JSON.stringify(summary()) });
  });

  it("3xx、非 2xx、畸形 JSON 與超大回應都丟出，不回模型原文", async () => {
    const { createLocalIntentModel } = await loadLocal();
    const cases: Array<(res: ServerResponse) => void> = [
      (res) => { res.writeHead(302, { location: "/x" }).end(); },
      (res) => { res.writeHead(503).end("nope"); },
      (res) => { res.writeHead(200).end("not-json"); },
      (res) => { res.writeHead(200).end(openaiOk("not-json-object")); },
      (res) => { res.writeHead(200).end("x".repeat(64 * 1024 + 1)); },
    ];
    for (const handler of cases) {
      const stub = await listen((_q, res) => { handler(res); });
      closes.push(stub.close);
      const model = createLocalIntentModel(envFor(stub.port));
      await expect(model.advise(summary(), new AbortController().signal)).rejects.toThrow();
    }
  });

  it("AbortSignal 中止進行中的請求", async () => {
    const stub = await listen((req, res) => { req.on("close", () => { if (!res.writableEnded) res.end(); }); });
    closes.push(stub.close);
    const { createLocalIntentModel } = await loadLocal();
    const model = createLocalIntentModel(envFor(stub.port));
    const ac = new AbortController();
    const pending = model.advise(summary(), ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow();
  });

  it("缺 URL 或名稱時啟動失敗，訊息不含原值", async () => {
    const { createLocalIntentModel } = await loadLocal();
    expect(() => createLocalIntentModel({ INTENT_MODEL_NAME: "gemma-2" })).toThrow("INTENT_MODEL_URL is invalid");
    expect(() => createLocalIntentModel({ INTENT_MODEL_URL: "http://127.0.0.1:9" })).toThrow("INTENT_MODEL_NAME is invalid");
    expect(() => createLocalIntentModel({
      INTENT_MODEL_URL: "http://127.0.0.1:9", INTENT_MODEL_NAME: "deepseek-chat",
    })).toThrow("INTENT_MODEL_NAME is invalid");
  });
});
