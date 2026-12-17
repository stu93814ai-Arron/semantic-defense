import { act, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { responseFixture } from "../../src/judgments/caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "../../src/judgments/caseAdvice";
import { AiCaseChat } from "../../src/judgments/AiCaseChat";
import type { ChatAuditOutcome, RecordChatAudit } from "../../src/judgments/chatAudit";
import { chatStoreKey, createChatStore, type ChatStore, type StoredMsg } from "../../src/judgments/chatStore";

/** L3：聊天面板測試共用工具（只給 L3 新增的測試使用）。 */
export const adviceFixture = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
export const CHAT_CASE_A = "case-fixture-a";
export const AUDIT_OK: ChatAuditOutcome = { ok: true, replay: false };

type Pending = { resolve: (r: ChatAuditOutcome) => void };

export function deferredAudit() {
  const calls: Pending[] = [];
  const audit = vi.fn<RecordChatAudit>(() => new Promise<ChatAuditOutcome>((resolve) => calls.push({ resolve })));
  return { audit, calls };
}

export const memoryChatStore = (user: string, data: Map<string, string>): ChatStore =>
  createChatStore(() => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }), user);

export function storedMessages(data: Map<string, string>, user: string, caseId: string): StoredMsg[] {
  const raw = data.get(chatStoreKey(user, caseId));
  return raw ? (JSON.parse(raw) as { messages: StoredMsg[] }).messages : [];
}

type PanelProps = { caseId?: string; userKey?: string; store?: ChatStore; audit: RecordChatAudit };
export const chatPanel = ({ caseId = CHAT_CASE_A, userKey = "alice", store, audit }: PanelProps) => (
  <AiCaseChat advice={adviceFixture()} caseId={caseId} store={store} userKey={userKey} audit={audit} />
);

/** 排空微任務後以 waitFor 收尾（F5-3a R7 的寫法）。 */
export async function settleChat(): Promise<void> {
  await act(async () => {});
  await waitFor(() => expect(document.body.isConnected).toBe(true));
}
