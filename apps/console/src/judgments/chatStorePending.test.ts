import { describe, expect, it } from "vitest";
import { createChatStore } from "./chatStore";

const CONV = "11111111-1111-4111-8111-111111111111";
const RID = "22222222-2222-4222-8222-222222222222";
const at = "2026-12-01T00:00:00.000Z";

describe("F5-3a N1：稽核進行中（尚未有 audited）的使用者那則，重讀時保留合法的 auditRequestId", () => {
  const loadRaw = (messages: unknown[]) =>
    createChatStore(() => ({ getItem: () => JSON.stringify({ conversationId: CONV, messages }), setItem: () => undefined }), "alice").load("c");

  it("有合法 auditRequestId、沒有 audited → 保留 auditRequestId，audited 仍是未定", () => {
    const r = loadRaw([{ id: "u1", who: "user", text: "pending", at, auditRequestId: RID }]);
    expect(r.ok && r.conversation?.messages[0]).toEqual({ id: "u1", who: "user", text: "pending", at, auditRequestId: RID });
  });

  it("audited 存在但不是布林 → 仍視為狀態不明，兩欄都忽略", () => {
    const r = loadRaw([{ id: "u1", who: "user", text: "bad", at, auditRequestId: RID, audited: "false" }]);
    expect(r.ok && r.conversation?.messages[0]).toEqual({ id: "u1", who: "user", text: "bad", at });
  });
});
