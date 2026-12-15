/* eslint-disable security/detect-non-literal-fs-filename -- 測試只掃描本 repo 的 apps/console/src，路徑來自 import.meta.url，非外部輸入 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADMIN_API_PATHS } from "@semantic-defense/contracts/browser";
import { CHAT_AUDIT_TIMEOUT_MS, createRecordChatAudit, withChatAuditDeadline } from "./chatAudit";

const CONV = "11111111-1111-4111-8111-111111111111";
const REQ = "22222222-2222-4222-8222-222222222222";
const input = { conversationId: CONV, action: "chat.message_sent" as const, clientRequestId: REQ };

function respond(status: number, body: unknown = {}) {
  return vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

describe("recordChatAudit：路徑與本文只取自 contracts", () => {
  it("POST 到 ADMIN_API_PATHS.chatAudit，本文只有四個欄位，不含對話內容", async () => {
    const f = respond(201, { accepted: true, replay: false });
    const audit = createRecordChatAudit({ fetch: f, baseUrl: "" });
    const extra = { ...input, caseId: "33333333-3333-4333-8333-333333333333", text: "secret-chat-text" };
    expect(await audit(extra as typeof input)).toEqual({ ok: false, status: 0, message: "稽核資料格式不符，未送出" });
    expect(f).not.toHaveBeenCalled();
    expect(await audit({ ...input, caseId: "33333333-3333-4333-8333-333333333333" })).toEqual({ ok: true, replay: false });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(ADMIN_API_PATHS.chatAudit);
    expect(init.method).toBe("POST");
    expect(Object.keys(JSON.parse(String(init.body))).sort()).toEqual(["action", "caseId", "clientRequestId", "conversationId"]);
  });

  it("200 重送視為成功（replay=true）；回應不符 schema 視為失敗", async () => {
    expect(await createRecordChatAudit({ fetch: respond(200, { accepted: true, replay: true }), baseUrl: "" })(input)).toEqual({ ok: true, replay: true });
    const bad = await createRecordChatAudit({ fetch: respond(201, { ok: 1 }), baseUrl: "" })(input);
    expect(bad.ok).toBe(false);
  });
});

describe("recordChatAudit：失敗一律回錯誤（不靜默）", () => {
  it.each([
    [403, /權限/],
    [409, /衝突/],
    [429, /太頻繁/],
    [500, /稽核服務無法連線/],
  ])("%s → ok:false 並帶固定前端文案", async (status, text) => {
    const r = await createRecordChatAudit({ fetch: respond(status, { error: "backend-detail-fixture" }), baseUrl: "" })(input);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.status).toBe(status);
    expect(!r.ok && r.message).toMatch(text);
    expect(!r.ok && r.message).not.toContain("backend-detail-fixture");
  });

  it("fetch 回傳不是 Response（undefined）→ ok:false，不拋", async () => {
    const r = await createRecordChatAudit({ fetch: vi.fn().mockResolvedValue(undefined), baseUrl: "" })(input);
    expect(r).toEqual({ ok: false, status: 0, message: "稽核服務無法連線，這則尚未記為已送出" });
  });

  it("網路中斷 → ok:false，不拋", async () => {
    const r = await createRecordChatAudit({ fetch: vi.fn().mockRejectedValue(new Error("net")), baseUrl: "" })(input);
    expect(r).toEqual({ ok: false, status: 0, message: "稽核服務無法連線，這則尚未記為已送出" });
  });
});

describe("recordChatAudit 是全程式碼唯一呼叫稽核的地方", () => {
  it("apps/console/src 只有 chatAudit.ts 引用 ADMIN_API_PATHS.chatAudit 或 /api/chat/audit", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) {
          if (/ADMIN_API_PATHS\.chatAudit|\/api\/chat\/audit/.test(readFileSync(p, "utf8"))) hits.push(relative(root, p));
        }
      }
    };
    walk(root);
    expect(hits).toEqual([join("judgments", "chatAudit.ts")]);
  });
});

describe("F5-3a 整串期限：前端逾時（資安 F5-2 L1，假時鐘）", () => {
  const TIMEOUT = { ok: false, status: 0, message: "稽核逾時，這則尚未記為已送出" };
  afterEach(() => {
    vi.useRealTimers();
  });

  function hanging() {
    let signal: AbortSignal | undefined;
    let resolve!: (r: Response) => void;
    const f = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((r) => (resolve = r));
    });
    return { f, signal: () => signal, resolve: (r: Response) => resolve(r) };
  }

  it("預設 10 秒：fetch 一直不回 → 回逾時、signal 已 abort；晚到的成功不採用", async () => {
    expect(CHAT_AUDIT_TIMEOUT_MS).toBe(10_000);
    vi.useFakeTimers();
    const h = hanging();
    const p = withChatAuditDeadline(createRecordChatAudit({ fetch: h.f, baseUrl: "" })).record(input);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(h.signal()?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual(TIMEOUT);
    expect(h.signal()?.aborted).toBe(true);
    h.resolve(new Response(JSON.stringify({ accepted: true, replay: false }), { status: 201 }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await p).toEqual(TIMEOUT);
  });

  it("res.json() 也在逾時範圍內：本文一直讀不完 → 逾時", async () => {
    vi.useFakeTimers();
    const f = vi.fn().mockResolvedValue({ ok: true, status: 201, json: () => new Promise(() => {}) });
    const p = withChatAuditDeadline(createRecordChatAudit({ fetch: f, baseUrl: "" })).record(input);
    await vi.advanceTimersByTimeAsync(CHAT_AUDIT_TIMEOUT_MS);
    expect(await p).toEqual(TIMEOUT);
  });

  it("成功時清掉計時器（不留 pending timer）", async () => {
    vi.useFakeTimers();
    const f = respond(201, { accepted: true, replay: false });
    const chain = withChatAuditDeadline(createRecordChatAudit({ fetch: f, baseUrl: "" }));
    expect(await chain.record(input)).toEqual({ ok: true, replay: false });
    chain.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
