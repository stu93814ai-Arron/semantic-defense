import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { responseFixture } from "../../src/judgments/caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "../../src/judgments/caseAdvice";
import type { ChatAuditOutcome, RecordChatAudit } from "../../src/judgments/chatAudit";
import { chatStoreKey, createChatStore, type ChatStore, type StoredMsg } from "../../src/judgments/chatStore";

/** F5-3b-1：新增聊天測試共用的工具（只給 F5-3b-1 的測試使用）。 */
export const adviceFixture = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
export const CASE_A = "case-fixture-a";
export const CASE_B = "case-fixture-b";
export const AUDIT_OK: ChatAuditOutcome = { ok: true, replay: false };

export type AuditCall = { action: string; clientRequestId: string; resolve: (r: ChatAuditOutcome) => void };

/** 每個稽核請求都掛著，由測試決定何時、以什麼結果回來。 */
export function manualAudit() {
  const calls: AuditCall[] = [];
  const audit = vi.fn<RecordChatAudit>(
    (input) =>
      new Promise<ChatAuditOutcome>((resolve) => calls.push({ action: input.action, clientRequestId: input.clientRequestId, resolve })),
  );
  return { audit, calls };
}

export function memStore(user: string | null, data: Map<string, string>): ChatStore {
  return createChatStore(() => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }), user);
}

export function stored(data: Map<string, string>, user: string, caseId: string): StoredMsg[] {
  const raw = data.get(chatStoreKey(user, caseId));
  return raw ? (JSON.parse(raw) as { messages: StoredMsg[] }).messages : [];
}

export const inputBox = () => screen.getByRole("textbox", { name: "詢問此案件" }) as HTMLInputElement;

export function ask(text: string) {
  fireEvent.change(inputBox(), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}
