import { describe, expect, it } from "vitest";
import * as admin from "../src/admin-api.js";
import * as browser from "../src/browser.js";
import * as main from "../src/index.js";

/**
 * 聊天稽核契約。總召 12/2 14:00 裁示：POST /api/chat/audit，source 為 client_report。
 * 新行為用 it.fails 釘住，不使用 TEST_ONLY_RED_OK。
 */
const bag = (mod: object): Record<string, unknown> => mod as Record<string, unknown>;
type Schema = { safeParse(value: unknown): { success: boolean } };

const CONV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CASE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REQ = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

describe("聊天稽核契約", () => {
  it.fails("路徑、動作常數、請求與回應 schema 由主入口和 browser 轉出同一個", () => {
    const paths = bag(admin.ADMIN_API_PATHS);
    expect(paths.chatAudit).toBe("/api/chat/audit");
    expect(bag(admin).CHAT_AUDIT_ACTIONS).toEqual(["chat.opened", "chat.message_sent", "chat.closed"]);
    expect(bag(browser).ChatAuditRequestSchema).toBe(bag(main).ChatAuditRequestSchema);
    expect(bag(browser).ChatAuditResponseSchema).toBe(bag(main).ChatAuditResponseSchema);
    expect(bag(browser).CHAT_AUDIT_ACTIONS).toBe(bag(main).CHAT_AUDIT_ACTIONS);
    expect(bag(admin).ChatAuditRequestSchema).toBe(bag(main).ChatAuditRequestSchema);
  });

  it.fails("請求 strict：caseId 可省；缺欄、多欄、壞 uuid、壞動作、null、聊天文字整份拒絕", () => {
    const schema = bag(admin).ChatAuditRequestSchema as Schema | undefined;
    expect(schema).toBeTypeOf("object");
    const ok = { conversationId: CONV, action: "chat.opened", clientRequestId: REQ };
    expect(schema!.safeParse(ok).success).toBe(true);
    expect(schema!.safeParse({ ...ok, caseId: CASE }).success).toBe(true);
    expect(schema!.safeParse({ ...ok, action: "chat.message_sent" }).success).toBe(true);
    expect(schema!.safeParse({ ...ok, action: "chat.closed" }).success).toBe(true);
    const bad = [
      {},
      { action: ok.action, clientRequestId: REQ },
      { conversationId: CONV, clientRequestId: REQ },
      { conversationId: CONV, action: ok.action },
      { ...ok, conversationId: "not-a-uuid" },
      { ...ok, clientRequestId: "not-a-uuid" },
      { ...ok, caseId: "not-a-uuid" },
      { ...ok, caseId: null },
      { ...ok, action: "chat.open" },
      { ...ok, text: "使用者原文" },
      { ...ok, model: "輸出" },
      { ...ok, ip: "203.0.113.10" },
      { ...ok, role: "operator" },
    ];
    for (const value of bad) expect(schema!.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });

  it.fails("回應只有 accepted:true 與 replay 布林", () => {
    const schema = bag(admin).ChatAuditResponseSchema as Schema | undefined;
    expect(schema).toBeTypeOf("object");
    expect(schema!.safeParse({ accepted: true, replay: false }).success).toBe(true);
    expect(schema!.safeParse({ accepted: true, replay: true }).success).toBe(true);
    expect(schema!.safeParse({ accepted: false, replay: false }).success).toBe(false);
    expect(schema!.safeParse({ accepted: true }).success).toBe(false);
    expect(schema!.safeParse({ accepted: true, replay: false, actor: "operator1" }).success).toBe(false);
  });
});
