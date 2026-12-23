import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ADMIN_API_PATHS } from "@semantic-defense/contracts/browser";
import { MODEL_FIXTURE, nonOkFixture, responseFixture } from "./caseAdvice.fixture";
import { parseCaseAdvice, type CaseAdvice } from "./caseAdvice";
import { MemoryRouter } from "react-router-dom";
import * as api from "../api";
import { AuthProvider } from "../auth";
import { AiCaseChat } from "./AiCaseChat";
import { aiChatReply, CHAT_INPUT_MAX } from "./aiChatReply";
import type { RecordChatAudit } from "./chatAudit";
import { chatStoreKey, createChatStore, type ChatStore } from "./chatStore";

const here = dirname(fileURLToPath(import.meta.url));
const advice = (raw: unknown = responseFixture()): CaseAdvice => parseCaseAdvice(raw) as CaseAdvice;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn().mockImplementation(
    async () => new Response(JSON.stringify({ accepted: true, replay: false }), { status: 201, headers: { "Content-Type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear(); // 總召 12/8 00:10 裁示：只修隔離，每個測試後清掉本機儲存
});

function memoryStore(data = new Map<string, string>()): ChatStore {
  return createChatStore(() => ({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }), "operator-fixture");
}

const okAudit = () => vi.fn<RecordChatAudit>().mockResolvedValue({ ok: true, replay: false });
type Opts = { store?: ChatStore; audit?: RecordChatAudit | "real" };

/** 每次 show 預設用全新的記憶體 store 與成功的假稽核；要驗真實稽核呼叫時傳 audit: "real"。 */
function show(caseId: string | null = "case-fixture-1", a: CaseAdvice | null = advice(), opts: Opts = {}) {
  const store = opts.store ?? memoryStore();
  const audit = opts.audit === "real" ? undefined : (opts.audit ?? okAudit());
  render(<AiCaseChat caseId={caseId} advice={a} store={store} audit={audit} />);
  return { store };
}

function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送出" }));
}

const bubbles = () => screen.queryAllByTestId(/^chat-msg-/);

describe("AiCaseChat：帶入案件、送出後一問一答（假回覆）", () => {
  it("顯示已帶入案件；送出後多一則使用者訊息與一則 AI 回覆，回覆重申不能代為封鎖／核准", async () => {
    show();
    expect(screen.getByTestId("case-chat").textContent).toContain("已帶入案件 case-fixture-1");
    expect(bubbles()).toHaveLength(0);
    ask("question-fixture");
    await screen.findByTestId("chat-msg-ai"); // 總召 12/8 00:10 裁示：回覆等稽核成功後才出現
    const [user, ai, ...rest] = bubbles();
    expect(rest).toHaveLength(0);
    expect(user?.getAttribute("data-testid")).toBe("chat-msg-user");
    expect(user?.textContent).toContain("question-fixture");
    expect(ai?.getAttribute("data-testid")).toBe("chat-msg-ai");
    expect(ai?.textContent).toContain("不能代為封鎖／核准");
    ask("second-fixture");
    await waitFor(() => expect(bubbles()).toHaveLength(4));
    expect(screen.getByTestId("case-chat").textContent).not.toMatch(/AI 自動/);
  });

  it("只呼叫稽核端點、不呼叫任何模型端點：整個測試的 fetch 次數精確、網址只有 chatAudit、本文只有允許欄位且不含對話文字；也不開確認對話框", async () => {
    const UUID_CASE = "33333333-3333-4333-8333-333333333333";
    show("case-fixture-1", advice(), { audit: "real" });
    ask("question-fixture");
    await screen.findByTestId("chat-msg-ai");
    const replyText = screen.getByTestId("chat-msg-ai").textContent ?? "";
    cleanup();
    show(UUID_CASE, advice(), { audit: "real" });
    ask("question-two");
    await screen.findByTestId("chat-msg-ai");
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    const calls = fetchSpy.mock.calls as [string, RequestInit][];
    for (const [url, init] of calls) {
      expect(url).toBe(ADMIN_API_PATHS.chatAudit);
      expect(init.method).toBe("POST");
    }
    const raw = calls.map(([, init]) => String(init.body));
    const parsed = raw.map((b) => JSON.parse(b) as Record<string, unknown>);
    expect(parsed.map((body) => body.action)).toEqual([
      "chat.opened", "chat.message_sent", "chat.opened", "chat.message_sent",
    ]);
    for (const [i, body] of parsed.entries()) {
      const allowed = i < 2
        ? ["action", "clientRequestId", "conversationId"]
        : ["action", "caseId", "clientRequestId", "conversationId"];
      expect(Object.keys(body).sort()).toEqual(allowed); // 非 UUID 案件不帶 caseId
      if (i >= 2) expect(body.caseId).toBe(UUID_CASE);
    }
    for (const body of raw) {
      for (const secret of ["question-fixture", "question-two", "case-fixture-1", "不能代為封鎖", replyText.slice(0, 12)]) {
        expect(body).not.toContain(secret);
      }
    }
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("原始碼不匯入 reviewSource、api 或 CaseDecision（核准／駁回留在 F2 層）", () => {
    const src = readFileSync(join(here, "AiCaseChat.tsx"), "utf8") + readFileSync(join(here, "aiChatReply.ts"), "utf8") + readFileSync(join(here, "useCaseChat.ts"), "utf8");
    const imports = src.match(/^import[^;]*;/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.join("\n")).not.toMatch(/reviewSource|\.\.\/api|CaseDecision|adminApi/);
    expect(src).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|dangerouslySetInnerHTML/);
  });

  it("空白訊息不送出", () => {
    show();
    ask("   ");
    expect(bubbles()).toHaveLength(0);
  });
});

describe("AiCaseChat：沒有合法案件不送出", () => {
  it.each([
    ["沒有 caseId", null, advice()],
    ["沒有案件資料", "case-fixture-1", null],
  ])("%s：顯示明確提示，送出鍵停用、按了也不產生訊息", (_l, caseId, a) => {
    show(caseId, a);
    expect(screen.getByTestId("case-chat").textContent).toMatch(/沒有可詢問的案件/);
    const send = screen.getByRole("button", { name: "送出" });
    expect(send).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: "q" } });
    fireEvent.submit(send.closest("form") as HTMLFormElement);
    expect(bubbles()).toHaveLength(0);
  });
});

describe("AiCaseChat：假模型標示與輸入安全", () => {
  it("kind=fake（ok）：面板有「假模型」徽章，無 hidden／aria-hidden、無關閉鍵", () => {
    show("case-fixture-1", advice(responseFixture()));
    const badge = screen.getByTestId("chat-fake-model-badge");
    expect(badge.textContent).toMatch(/假模型/);
    expect(badge.closest("[hidden],[aria-hidden='true']")).toBeNull();
    expect(badge.querySelector("button")).toBeNull();
    expect(screen.getByTestId("case-chat").contains(badge)).toBe(true);
  });

  it.each(["timeout", "invalid", "unavailable"] as const)("契約失敗狀態 %s 沒有 model，面板不標示假模型", (status) => {
    show("case-fixture-1", advice(nonOkFixture(status)));
    expect(screen.queryByTestId("chat-fake-model-badge")).toBeNull();
  });

  it("kind 非 fake：不標示假模型", () => {
    show("case-fixture-1", advice(responseFixture({}, { model: { ...MODEL_FIXTURE, kind: "local" } })));
    expect(screen.queryByTestId("chat-fake-model-badge")).toBeNull();
    expect(screen.getByTestId("case-chat").textContent).not.toMatch(/假模型/);
  });

  it("使用者輸入只以純文字呈現，並限制長度", () => {
    show();
    const box = screen.getByRole("textbox", { name: "詢問此案件" });
    expect(box.getAttribute("maxlength")).toBe(String(CHAT_INPUT_MAX));
    ask("<img src=x onerror=alert(1)>");
    const user = screen.getByTestId("chat-msg-user");
    expect(user.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(user.querySelector("img")).toBeNull();
    cleanup();
    show();
    ask("長".repeat(CHAT_INPUT_MAX + 50));
    const text = screen.getByTestId("chat-msg-user").querySelector("[data-testid='chat-text']")?.textContent ?? "";
    expect([...text]).toHaveLength(CHAT_INPUT_MAX);
  });
});

describe("AiCaseChat F4：本機保存、稽核先於回覆、失敗不假裝已送出（總召 12/8 00:10 裁示）", () => {
  it("稽核還沒回來時只有使用者訊息，回覆不出現；opened 成功後才送一次 chat.message_sent", async () => {
    let resolve!: (r: { ok: true; replay: boolean }) => void;
    const audit = vi.fn<RecordChatAudit>().mockReturnValue(new Promise((r) => (resolve = r)));
    show("case-fixture-1", advice(), { audit });
    ask("question-fixture");
    await waitFor(() => expect(audit).toHaveBeenCalledTimes(1));
    expect(bubbles().map((b) => b.getAttribute("data-testid"))).toEqual(["chat-msg-user"]);
    expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    expect(screen.queryByTestId("chat-unaudited")).toBeNull();
    expect(audit.mock.calls[0]?.[0]).toMatchObject({ action: "chat.opened" });
    resolve({ ok: true, replay: false });
    await screen.findByTestId("chat-msg-ai");
    expect(audit).toHaveBeenCalledTimes(2);
    expect(audit.mock.calls[1]?.[0]).toMatchObject({ action: "chat.message_sent" });
    expect(audit.mock.calls[0]?.[0].clientRequestId).not.toBe(audit.mock.calls[1]?.[0].clientRequestId);
  });

  it("稽核進行中不能再送（送出鍵停用），不會多打一次稽核", async () => {
    let resolve!: (r: { ok: true; replay: boolean }) => void;
    const audit = vi.fn<RecordChatAudit>().mockReturnValue(new Promise((r) => (resolve = r)));
    show("case-fixture-1", advice(), { audit });
    ask("one");
    await waitFor(() => expect(audit).toHaveBeenCalledTimes(1));
    expect(audit.mock.calls[0]?.[0].action).toBe("chat.opened");
    expect(screen.queryByTestId("chat-unaudited")).toBeNull();
    expect(screen.getByRole("button", { name: "送出" })).toHaveProperty("disabled", true);
    ask("two");
    expect(audit).toHaveBeenCalledTimes(1);
    resolve({ ok: true, replay: false });
    await screen.findByTestId("chat-msg-ai");
    expect(screen.getByRole("button", { name: "送出" })).toHaveProperty("disabled", false);
  });

  it("同一刻連按兩次送出（重繪前）只送一筆 chat.opened 與一筆 chat.message_sent", async () => {
    // 總召 12/15 14:36 R2：sendingRef 在同一次 act 擋下第二次，不等按鈕 disabled 重繪。
    const audit = okAudit();
    show("case-fixture-1", advice(), { audit });
    fireEvent.change(screen.getByRole("textbox", { name: "詢問此案件" }), { target: { value: "same-tick-fixture" } });
    const form = screen.getByRole("button", { name: "送出" }).closest("form") as HTMLFormElement;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    await screen.findByTestId("chat-msg-ai");
    expect(audit.mock.calls.map((c) => c[0].action)).toEqual(["chat.opened", "chat.message_sent"]);
  });

});

describe("AiCaseChat F4：重新載入與隔離（總召 12/8 00:10 裁示）", () => {
  it("重新載入（同一 store 重掛載）對話還在，並沿用同一個 conversationId", async () => {
    const store = memoryStore();
    const audit = okAudit();
    show("case-fixture-1", advice(), { store, audit });
    ask("question-fixture");
    await screen.findByTestId("chat-msg-ai");
    cleanup();
    show("case-fixture-1", advice(), { store, audit });
    await waitFor(() => expect(bubbles()).toHaveLength(2));
    expect(bubbles()[0]?.textContent).toContain("question-fixture");
    ask("again");
    await waitFor(() => expect(bubbles()).toHaveLength(4));
    const ids = audit.mock.calls.map((c) => c[0].conversationId);
    expect(new Set(ids).size).toBe(1);
    const opens = audit.mock.calls.filter((c) => c[0].action === "chat.opened").map((c) => c[0].clientRequestId);
    const sents = audit.mock.calls.filter((c) => c[0].action === "chat.message_sent").map((c) => c[0].clientRequestId);
    expect(new Set([...opens, ...sents]).size).toBe(3);
    expect(new Set(opens).size).toBe(1);
    expect(new Set(sents).size).toBe(2);
    expect(opens[0]).not.toBe(sents[0]);
  });

  it("按案件隔離：另一案看不到本案對話，回到本案還在", async () => {
    const store = memoryStore();
    show("case-a", advice(), { store });
    ask("only-in-a");
    await screen.findByTestId("chat-msg-ai");
    cleanup();
    show("case-b", advice(), { store });
    expect(bubbles()).toHaveLength(0);
    expect(screen.getByTestId("case-chat").textContent).not.toContain("only-in-a");
    cleanup();
    show("case-a", advice(), { store });
    await waitFor(() => expect(bubbles()).toHaveLength(2));
  });

});

describe("AiCaseChat F4：稽核失敗與本機保存（總召 12/8 00:10 裁示）", () => {
  const SENT = /(?<!尚未記為)已送出/;

  it.each([
    [403, "沒有權限寫入聊天稽核"],
    [429, "稽核寫入太頻繁，請稍後再送"],
  ])("稽核失敗（%s）：紅色 alert 顯示錯誤、沒有 AI 回覆、不顯示「已送出」；本機仍保存這則提問", async (status, message) => {
    const store = memoryStore();
    const audit = vi.fn<RecordChatAudit>().mockResolvedValue({ ok: false, status, message });
    show("case-fixture-1", advice(), { store, audit });
    ask("question-fixture");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(message);
    expect(alert.getAttribute("data-testid")).toBe("chat-audit-error");
    expect(alert.className).toContain("case-decision__error");
    expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    expect(screen.getByTestId("case-chat").textContent).not.toMatch(SENT);
    const saved = store.load("case-fixture-1");
    expect(saved.ok && saved.conversation?.messages.map((m) => [m.who, m.text])).toEqual([["user", "question-fixture"]]);
    cleanup();
    show("case-fixture-1", advice(), { store, audit });
    await waitFor(() => expect(bubbles()).toHaveLength(1));
  });

  it("稽核丟出例外或回傳非預期值也當失敗，不產生未處理例外、不產生回覆", async () => {
    for (const audit of [vi.fn().mockRejectedValue(new Error("boom")), vi.fn().mockResolvedValue(undefined)]) {
      cleanup();
      show("case-fixture-1", advice(), { audit: audit as unknown as RecordChatAudit });
      ask("q");
      expect((await screen.findByRole("alert")).textContent).toMatch(/稽核/);
      expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    }
  });

  it("失敗後再送一次成功：錯誤清除、出現回覆", async () => {
    const audit = vi
      .fn<RecordChatAudit>()
      .mockResolvedValueOnce({ ok: false, status: 500, message: "稽核服務無法連線，這則尚未記為已送出" })
      .mockResolvedValue({ ok: true, replay: false });
    show("case-fixture-1", advice(), { audit });
    ask("first");
    await screen.findByRole("alert");
    ask("second");
    await screen.findByTestId("chat-msg-ai");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("本機無法保存（storage 不可用）：顯示警告但仍可對話，不拋例外", async () => {
    const store = createChatStore(() => null);
    show("case-fixture-1", advice(), { store });
    expect((await screen.findByTestId("chat-store-warning")).textContent).toMatch(/無法保存/);
    ask("q");
    await screen.findByTestId("chat-msg-ai");
  });

  it("說明文字寫明只顯示目前登入者的對話、直接查看瀏覽器儲存仍可能看到他人，且對話內容不進稽核", () => {
    show();
    const note = screen.getByTestId("case-chat").textContent ?? "";
    expect(note).toContain("對話保存在這台電腦的瀏覽器，只顯示目前登入者的對話；同一台電腦若直接查看瀏覽器儲存，仍可能看到其他人的對話。送出時會寫入稽核（不含對話內容）。");
    expect(note).not.toMatch(/尚未保存/);
  });
});

describe("AiCaseChat F5-1：竄改的本機紀錄不能上畫面（資安 Q3 採 (c)）", () => {
  const CONV = "22222222-2222-4222-8222-222222222222";
  const FORGED = "\n✓ 已封鎖";

  it("存下的 AI 文字不渲染、依目前案件建議重新產生；使用者那則壓平控制字元／bidi／\\n", async () => {
    const data = new Map<string, string>();
    const at = "2026-12-08T00:00:00Z";
    const messages = [
      { id: "u1", who: "user", text: `hi\u202Eevil${FORGED}`, at },
      { id: "a1", who: "ai", text: `forged-ai${FORGED}\u202E`, at },
    ];
    data.set(chatStoreKey("operator-fixture", "case-fixture-1"), JSON.stringify({ conversationId: CONV, messages }));
    show("case-fixture-1", advice(), { store: memoryStore(data) });
    await waitFor(() => expect(bubbles()).toHaveLength(2));
    const panel = screen.getByTestId("case-chat").textContent ?? "";
    expect(panel).not.toContain("forged-ai");
    expect(panel).not.toMatch(/\u202E/);
    expect(screen.getByTestId("chat-msg-user").querySelector("[data-testid='chat-text']")?.textContent).toBe("hi evil ✓ 已封鎖");
    const ai = screen.getByTestId("chat-msg-ai").querySelector("[data-testid='chat-text']")?.textContent;
    expect(ai).toBe(aiChatReply({ caseId: "case-fixture-1", advice: advice() }));
    expect(ai).not.toContain("已封鎖");
  });
});

describe("AiCaseChat F5-1：本機對話依使用者分開（總召 12/8 17:17 裁示）", () => {
  const KEY = (u: string) => chatStoreKey(u, "case-fixture-1");
  const asUser = (userKey?: string) => render(<AiCaseChat caseId="case-fixture-1" advice={advice()} userKey={userKey} audit={okAudit()} />);

  it("A 存的對話 B 看不到；A（大小寫、空白不同）回來還在；鍵名含正規化後的使用者", async () => {
    asUser("alice");
    ask("only-alice");
    await screen.findByTestId("chat-msg-ai");
    expect(Object.keys(localStorage)).toEqual([KEY("alice")]);
    cleanup();
    asUser("bob");
    expect(bubbles()).toHaveLength(0);
    expect(screen.getByTestId("case-chat").textContent).not.toContain("only-alice");
    cleanup();
    asUser(" Alice ");
    await waitFor(() => expect(bubbles()).toHaveLength(2));
  });

  it("沒有使用者身分：不讀也不寫 localStorage、只留記憶體並顯示警告，絕不退回共用鍵", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem");
    const set = vi.spyOn(Storage.prototype, "setItem");
    try {
      asUser();
      expect((await screen.findByTestId("chat-store-warning")).textContent).toMatch(/尚未取得登入身分/);
      ask("memory-only");
      await screen.findByTestId("chat-msg-ai");
      expect(bubbles()).toHaveLength(2);
      expect(get).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
      expect(localStorage.length).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("身分來自 AuthProvider（useOptionalAuthUser）：以登入者存鍵", async () => {
    vi.spyOn(api, "fetchMe").mockResolvedValue({ username: "Operator1", role: "operator" });
    vi.spyOn(api, "setUnauthorizedHandler").mockImplementation(() => {});
    try {
      render(
        <MemoryRouter>
          <AuthProvider>
            <AiCaseChat caseId="case-fixture-1" advice={advice()} audit={okAudit()} />
          </AuthProvider>
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.queryByTestId("chat-store-warning")).toBeNull());
      ask("with-session");
      await screen.findByTestId("chat-msg-ai");
      expect(Object.keys(localStorage)).toEqual([KEY("operator1")]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("AiCaseChat F5-1 M1：稽核等待中身分改變，晚到的回應不把前一個身分的對話畫到新身分畫面（領航 12/9 13:10）", () => {
  function pendingAudit() {
    let resolve!: (r: { ok: true; replay: boolean }) => void;
    const audit = vi.fn<RecordChatAudit>().mockReturnValue(new Promise((r) => (resolve = r)));
    return { audit, resolve: () => resolve({ ok: true, replay: false }) };
  }
  const panel = (userKey?: string) => <AiCaseChat caseId="case-fixture-1" advice={advice()} userKey={userKey} audit={auditRef} />;
  let auditRef: RecordChatAudit;

  it.each([
    ["A → B", "alice", "bob"],
    ["無身分 → B", undefined, "bob"],
  ] as const)("%s：稽核回來後新身分畫面仍是 0 則，沒有送出前的文字；新身分的鍵沒被寫入", async (_l, before, after) => {
    const p = pendingAudit();
    auditRef = p.audit;
    const { rerender } = render(panel(before));
    ask("late-identity-secret-question");
    await waitFor(() => expect(p.audit).toHaveBeenCalledTimes(1));
    expect(p.audit.mock.calls[0]?.[0].action).toBe("chat.opened");
    expect(bubbles()).toHaveLength(1);
    rerender(panel(after));
    await waitFor(() => expect(bubbles()).toHaveLength(0));
    p.resolve();
    await waitFor(() => expect(p.audit).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(p.audit.mock.calls.map((c) => c[0].action)).toEqual(["chat.opened"]);
    expect(bubbles()).toHaveLength(0);
    expect(screen.getByTestId("case-chat").textContent).not.toContain("late-identity-secret-question");
    expect(localStorage.getItem(chatStoreKey(after, "case-fixture-1"))).toBeNull();
  });
});

// F5-2 共用輔助（N3、N4）
const UUID_CASE = "33333333-3333-4333-8333-333333333333";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ok201 = () => json(201, { accepted: true, replay: false });
const replay200 = () => json(200, { accepted: true, replay: true });
const fail500 = () => json(500, { error: "server-fixture" });
const conflict409 = () => json(409, { error: "conflict-fixture" });
const respond = (...rs: Array<() => Response>) => {
  for (const r of rs) fetchSpy.mockImplementationOnce(async () => r());
};
const bodies = () => (fetchSpy.mock.calls as [string, RequestInit][]).map(([, i]) => JSON.parse(String(i.body)) as Record<string, unknown>);
const byAction = (action: string) => bodies().filter((b) => b.action === action);
function requestId(body: Record<string, unknown> | undefined): unknown {
  return body === undefined ? undefined : body.clientRequestId;
}
function sameConversation(list: Record<string, unknown>[]): boolean {
  const first = list[0];
  const second = list[1];
  return !!first && !!second && first.conversationId === second.conversationId;
}
function bodyKeys(body: Record<string, unknown> | undefined): string[] {
  return Object.keys(body === undefined ? {} : body).sort();
}
function expectOpenSeparate(sentCount: number, sameSent: boolean) {
  const sent = byAction("chat.message_sent").map((b) => b.clientRequestId);
  const opened = byAction("chat.opened").map((b) => b.clientRequestId);
  expect(sent).toHaveLength(sentCount);
  expect(new Set(opened).size).toBe(1);
  expect(opened[0]).not.toBe(sent[0]);
  expect(new Set(sent).size).toBe(sameSent ? 1 : sentCount);
}
const hints = () => screen.queryAllByTestId("chat-unaudited");
const resendBtns = () => screen.queryAllByRole("button", { name: "重送稽核" });
const resend = () => fireEvent.click(screen.getByRole("button", { name: "重送稽核" }));

describe("AiCaseChat F5-2：每則稽核狀態＋重送沿用 clientRequestId：失敗提示與重送（N3、N4；領航 12/9 17:11）", () => {
  it("1. 稽核 500 → 該則下方出現「尚未記為已送出」與「重送稽核」；cleanup 後重掛載仍在", async () => {
    respond(ok201, fail500);
    const { store } = show(UUID_CASE, advice(), { audit: "real" });
    ask("q-fail");
    const hint = await screen.findByTestId("chat-unaudited");
    expect(hint.textContent).toContain("尚未記為已送出");
    expect(screen.getByTestId("chat-msg-user").contains(hint)).toBe(true);
    expect(resendBtns()).toHaveLength(1);
    expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    cleanup();
    show(UUID_CASE, advice(), { store, audit: "real" });
    expect((await screen.findByTestId("chat-unaudited")).textContent).toContain("尚未記為已送出");
    expect(resendBtns()).toHaveLength(1);
  });

  it("2. 重送沿用同一 clientRequestId／conversationId／caseId，本文仍只四欄；成功後標記已稽核、出現回覆、提示消失（重載後仍是已稽核）", async () => {
    respond(ok201, fail500, ok201, ok201);
    const { store } = show(UUID_CASE, advice(), { audit: "real" });
    ask("q-resend");
    await screen.findByTestId("chat-unaudited");
    resend();
    await screen.findByTestId("chat-msg-ai");
    expect(hints()).toHaveLength(0);
    expect(resendBtns()).toHaveLength(0);
    const all = bodies();
    const sent = byAction("chat.message_sent");
    const opened = byAction("chat.opened");
    expect(all.map((b) => b.action)).toEqual(["chat.opened", "chat.message_sent", "chat.opened", "chat.message_sent"]);
    expect(requestId(sent[1])).toBe(requestId(sent[0]));
    expect(requestId(opened[1])).toBe(requestId(opened[0]));
    expect(requestId(opened[0])).not.toBe(requestId(sent[0]));
    expect(sameConversation(sent)).toBe(true);
    expect(sent[1] ? sent[1].caseId : undefined).toBe(UUID_CASE);
    expect(bodyKeys(sent[1])).toEqual(["action", "caseId", "clientRequestId", "conversationId"]);
    expect(JSON.stringify(all)).not.toContain("q-resend");
    cleanup();
    show(UUID_CASE, advice(), { store, audit: "real" });
    await waitFor(() => expect(bubbles()).toHaveLength(2));
    expect(hints()).toHaveLength(0);
  });

  it("3. 重送回 200 replay:true → 視為成功", async () => {
    respond(ok201, fail500, ok201, replay200);
    show(UUID_CASE, advice(), { audit: "real" });
    ask("q-replay");
    await screen.findByTestId("chat-unaudited");
    resend();
    await screen.findByTestId("chat-msg-ai");
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(byAction("chat.message_sent")).toHaveLength(2);
    expect(hints()).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("AiCaseChat F5-2：重送失敗、新提問、竄改、409 與共用鎖（領航 12/9 17:11）", () => {
  it("4. 重送再失敗 → 仍顯示「尚未記為已送出」，可以再按；三次 message_sent 都是同一 clientRequestId", async () => {
    respond(ok201, fail500, ok201, fail500, ok201, ok201);
    show(UUID_CASE, advice(), { audit: "real" });
    ask("q-twice");
    await screen.findByTestId("chat-unaudited");
    resend();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(screen.getByRole("button", { name: "重送稽核" })).toHaveProperty("disabled", false));
    expect(hints()).toHaveLength(1);
    expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    resend();
    await screen.findByTestId("chat-msg-ai");
    expectOpenSeparate(3, true);
  });

  it("5. 失敗後改輸入新的一問 → 新的一問用新的 clientRequestId（不是重送），舊那則仍可重送", async () => {
    respond(ok201, fail500, ok201, ok201);
    show(UUID_CASE, advice(), { audit: "real" });
    ask("q-first");
    await screen.findByTestId("chat-unaudited");
    ask("q-second");
    await screen.findByTestId("chat-msg-ai");
    expectOpenSeparate(2, false);
    expect(hints()).toHaveLength(1);
    expect(resendBtns()).toHaveLength(1);
  });

  it("6. 竄改儲存：auditRequestId 不是 UUID → 忽略該欄、不給重送鈕；舊資料沒有這兩欄 → 狀態不明、不顯示提示", async () => {
    const data = new Map<string, string>();
    const at = "2026-12-08T00:00:00Z";
    const RID = "44444444-4444-4444-8444-444444444444";
    const messages = [
      { id: "u1", who: "user", text: "bad-rid", at, auditRequestId: "not-a-uuid", audited: false },
      { id: "u2", who: "user", text: "legacy", at },
      { id: "u3", who: "user", text: "good-rid", at, auditRequestId: RID, audited: false },
    ];
    data.set(chatStoreKey("operator-fixture", UUID_CASE), JSON.stringify({ conversationId: "22222222-2222-4222-8222-222222222222", messages }));
    show(UUID_CASE, advice(), { store: memoryStore(data) });
    await waitFor(() => expect(bubbles()).toHaveLength(3));
    expect(hints()).toHaveLength(1);
    expect(resendBtns()).toHaveLength(1);
    const [, , good] = bubbles();
    expect(good?.textContent).toContain("good-rid");
    expect(good?.contains(hints()[0] ?? null)).toBe(true);
  });

  it("409：顯示既有 409 文案，不補回覆、不換新 id，提示仍在", async () => {
    respond(ok201, fail500, ok201, conflict409);
    show(UUID_CASE, advice(), { audit: "real" });
    ask("q-409");
    await screen.findByTestId("chat-unaudited");
    resend();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("稽核請求衝突，這則尚未記為已送出"));
    expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    expect(hints()).toHaveLength(1);
    expectOpenSeparate(2, true);
  });

  it("送出與重送共用同一個鎖：重送進行中送出鍵與重送鈕都停用，不會多打稽核", async () => {
    let release!: () => void;
    respond(ok201, fail500, ok201);
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((r) => (release = () => r(ok201()))));
    show(UUID_CASE, advice(), { audit: "real" });
    ask("q-lock");
    await screen.findByTestId("chat-unaudited");
    resend();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(4));
    expect(bodies()[3]?.action).toBe("chat.message_sent");
    expect(screen.getByRole("button", { name: "送出" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "重送稽核" })).toHaveProperty("disabled", true);
    ask("q-during");
    resend();
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    release();
    await screen.findByTestId("chat-msg-ai");
  });
});

const CONFLICT_TEXT = "稽核請求衝突，這則尚未記為已送出";
type AuditInput = Parameters<RecordChatAudit>[0];
type ScriptRow = { action: string; clientRequestId: string; conversationId: string; caseId?: string };
type ScriptStats = { openedReplays: number; lastFailure: string };

function conflictOutcome() {
  return { ok: false as const, status: 409, message: CONFLICT_TEXT };
}

function sameAudit(prior: ScriptRow, input: AuditInput): boolean {
  return prior.action === input.action && prior.conversationId === input.conversationId && prior.caseId === input.caseId;
}

/** chat-audit.ts allowed：沒開不能 message_sent；已開不能再寫第二筆 opened。replay 在這之前。 */
function phaseAllows(rows: ScriptRow[], input: AuditInput): boolean {
  const opened = rows.some((row) => row.conversationId === input.conversationId && row.action === "chat.opened");
  if (input.action === "chat.opened") return !opened;
  return input.action === "chat.message_sent" && opened;
}

function replayOutcome(prior: ScriptRow, input: AuditInput, stats: ScriptStats) {
  if (!sameAudit(prior, input)) {
    stats.lastFailure = `409 ${CONFLICT_TEXT}`;
    return conflictOutcome();
  }
  if (input.action === "chat.opened") stats.openedReplays += 1;
  return { ok: true as const, replay: true };
}

/** 模擬 decide：同 clientRequestId 先 replay／mismatch，之後才看階段。未開的 message_sent 回 409。 */
function scriptedAudit() {
  const rows: ScriptRow[] = [];
  const calls: AuditInput[] = [];
  const stats: ScriptStats = { openedReplays: 0, lastFailure: "" };
  const record: RecordChatAudit = async (input) => {
    calls.push(input);
    const prior = rows.find((row) => row.clientRequestId === input.clientRequestId);
    if (prior) return replayOutcome(prior, input, stats);
    if (!phaseAllows(rows, input)) {
      stats.lastFailure = `409 ${CONFLICT_TEXT}`;
      return conflictOutcome();
    }
    rows.push({
      action: input.action,
      clientRequestId: input.clientRequestId,
      conversationId: input.conversationId,
      ...(input.caseId ? { caseId: input.caseId } : {}),
    });
    return { ok: true, replay: false };
  };
  return { record, rows, calls, stats };
}

describe("AiCaseChat W1a：未開先送 message_sent 會 409，開過才有回覆（總召 12/14 13:31／13:35）", () => {
  // 實作後 it.fails 已改回 it()。未開先送 message_sent 會 409；先 opened 才有回覆。
  it("新對話送出第一則後出現 AI 回覆；同一 openRequestId 的後續 opened 為 replay，三次送出只記一筆 opened", async () => {
    const machine = scriptedAudit();
    show(UUID_CASE, advice(), { audit: machine.record });
    ask("first-open-question");
    await waitFor(() => {
      expect(screen.queryByTestId("chat-msg-ai") ?? screen.queryByRole("alert")).toBeTruthy();
    });
    expect(screen.queryByRole("alert")?.textContent ?? "", machine.stats.lastFailure || "應出現 AI 回覆").not.toMatch(/衝突/);
    expect(screen.getByTestId("chat-msg-ai")).toBeTruthy();
    ask("second-open-question");
    await waitFor(() => expect(screen.getAllByTestId("chat-msg-ai")).toHaveLength(2));
    ask("third-open-question");
    await waitFor(() => expect(screen.getAllByTestId("chat-msg-ai")).toHaveLength(3));
    expect(machine.calls.map((input) => input.action)).toEqual([
      "chat.opened", "chat.message_sent", "chat.opened", "chat.message_sent", "chat.opened", "chat.message_sent",
    ]);
    const openIds = machine.calls.filter((input) => input.action === "chat.opened").map((input) => input.clientRequestId);
    const sentIds = machine.calls.filter((input) => input.action === "chat.message_sent").map((input) => input.clientRequestId);
    expect(new Set(openIds).size).toBe(1);
    expect(new Set(sentIds).size).toBe(3);
    expect(sentIds.every((id) => id !== openIds[0])).toBe(true);
    expect(machine.stats.openedReplays).toBe(2);
    expect(machine.rows.filter((row) => row.action === "chat.opened")).toHaveLength(1);
    expect(machine.rows.filter((row) => row.action === "chat.message_sent")).toHaveLength(3);
    expect(JSON.stringify(machine.calls)).not.toContain("first-open-question");
    expect(JSON.stringify(machine.calls)).not.toContain("second-open-question");
    expect(JSON.stringify(machine.calls)).not.toContain("third-open-question");
  });
});

describe("AiCaseChat F5-3a：稽核前端逾時（假時鐘；§F5-3 紅測試 4、5）", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("4／5. fetch 一直不回 → 前進 10 秒：逾時文案、signal 已 abort、送出鍵恢復、該則未稽核可重送；之後 fetch 才成功也不改狀態", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let signal: AbortSignal | undefined;
    let late!: () => void;
    fetchSpy.mockImplementationOnce((_u: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((r) => (late = () => r(ok201())));
    });
    show(UUID_CASE, advice(), { audit: "real" });
    ask("q-hang");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(screen.getByRole("button", { name: "送出" })).toHaveProperty("disabled", true);
    expect(hints()).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByRole("alert").textContent).toBe("稽核逾時，這則尚未記為已送出");
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "送出" })).toHaveProperty("disabled", false);
    expect(hints()).toHaveLength(1);
    expect(resendBtns()).toHaveLength(1);
    await act(async () => {
      late();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.queryByTestId("chat-msg-ai")).toBeNull();
    expect(hints()).toHaveLength(1);
  });
});
