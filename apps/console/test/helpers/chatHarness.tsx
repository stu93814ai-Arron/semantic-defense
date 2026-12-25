import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { responseFixture } from "../../src/judgments/caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "../../src/judgments/caseAdvice";
import { AiCaseChat } from "../../src/judgments/AiCaseChat";
import type { ChatAuditOutcome, RecordChatAudit } from "../../src/judgments/chatAudit";
import { chatStoreKey, createChatStore, type ChatStore, type StoredMsg } from "../../src/judgments/chatStore";

/** 案件聊天面板測試共用工具。 */
export const adviceFixture = (): CaseAdvice => parseCaseAdvice(responseFixture()) as CaseAdvice;
export const CHAT_CASE_A = "case-fixture-a";
export const CHAT_CASE_B = "case-fixture-b";
export const AUDIT_OK: ChatAuditOutcome = { ok: true, replay: false };

export type AuditCall = {
  action: string;
  clientRequestId: string;
  signal?: AbortSignal;
  resolve: (r: ChatAuditOutcome) => void;
};

/** 每個稽核請求都掛著，由測試決定何時、以什麼結果回來；記錄 action、clientRequestId 與 signal 供斷言。 */
export function deferredAudit() {
  const calls: AuditCall[] = [];
  const audit = vi.fn<RecordChatAudit>(
    (input, signal) =>
      new Promise<ChatAuditOutcome>((resolve) =>
        calls.push({ action: input.action, clientRequestId: input.clientRequestId, signal, resolve }),
      ),
  );
  return { audit, calls };
}

export const memoryChatStore = (user: string | null, data: Map<string, string>): ChatStore =>
  createChatStore(() => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }), user);

export function storedMessages(data: Map<string, string>, user: string, caseId: string): StoredMsg[] {
  const raw = data.get(chatStoreKey(user, caseId));
  return raw ? (JSON.parse(raw) as { messages: StoredMsg[] }).messages : [];
}

export type ChatPanelProps = {
  caseId?: string | null;
  advice?: CaseAdvice | null;
  userKey?: string | null;
  store?: ChatStore;
  audit: RecordChatAudit;
};

export function chatPanel({ caseId, advice, userKey, store, audit }: ChatPanelProps) {
  const resolvedCaseId = caseId === undefined ? CHAT_CASE_A : caseId;
  const resolvedAdvice = advice === undefined ? adviceFixture() : advice;
  const keyProp = userKey === null ? {} : { userKey: userKey ?? "alice" };
  return <AiCaseChat advice={resolvedAdvice} caseId={resolvedCaseId} store={store} audit={audit} {...keyProp} />;
}

export const chatInputBox = () => screen.getByRole("textbox", { name: "詢問此案件" }) as HTMLInputElement;

export function askChat(text: string): void {
  fireEvent.change(chatInputBox(), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}

export async function flushChat(): Promise<void> {
  await act(async () => {});
}

/**
 * L3c 項目 3：排空微任務後，等一個真正的 macrotask（MessageChannel）再收尾。
 * 先前 waitFor 等的是 document.body.isConnected，一開始就成立，等於沒等。
 * MessageChannel 不受 fake timers 影響，呼叫端用 fake timers 時也不會 hang。
 */
export async function settleChat(): Promise<void> {
  await act(async () => {});
  await act(async () => {
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  });
}

export function setupChatTestEnv(opts?: { fakeTimers?: boolean }): void {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    if (opts?.fakeTimers) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    cleanup();
    if (opts?.fakeTimers) vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });
}
