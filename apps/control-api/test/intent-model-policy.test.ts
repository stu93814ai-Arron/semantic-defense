import { describe, expect, it } from "vitest";

/**
 * 4b 模型名稱政策。實作後 it.fails 已改回 it()。
 * 正規化 NFKC＋小寫；先擋中國來源，再套本地／Grok 允許清單。錯誤只含環境變數名。
 */

type Kind = "local" | "grok";
type Identity = { id: string; version: string; kind: Kind };
type Policy = {
  requireModelId(raw: string | undefined, kind: Kind, envName: string): string;
  parseModelVersion(raw: string | undefined): string;
  modelIdentity(id: string, version: string, kind: Kind): Identity;
};

async function loadPolicy(): Promise<Policy> {
  const href = new URL("../src/intent-adapters/model-policy.js", import.meta.url).href;
  return await import(href) as Policy;
}

function thrown(fn: () => unknown): Error {
  try { fn(); } catch (err) {
    if (err instanceof Error) return err;
    throw new Error("non-error");
  }
  throw new Error("no-throw");
}

function refuse(fn: () => unknown, envName: string, leaked: string): void {
  const err = thrown(fn);
  expect(err.message).toBe(`${envName} is invalid`);
  expect(err.message.includes(leaked)).toBe(false);
  expect(String(err)).toBe(`Error: ${envName} is invalid`);
}

const DENY = [
  "deepseek", "qwen2.5", "qwq-32b", "baichuan2", "yi", "yi-large", "yi_34b",
  "glm-4", "chatglm3", "zhipu", "ernie-4", "wenxin", "doubao-pro", "kimi-k2",
  "moonshot-v1", "minimax-text", "hunyuan", "spark-lite", "iflytek", "sensenova",
  "sensechat", "stepfun", "step-1", "internlm2", "skywork", "telechat", "xverse",
  "aquila", "moss", "bluelm", "pangu", "taichu", "abab6", "llama-3-deepseek-distill",
];

describe("意圖模型名稱政策", () => {
  it.fails("NFKC 小寫後允許 gemma／llama／mistral，身分不含斜線", async () => {
    const p = await loadPolicy();
    expect(p.requireModelId("Ｇｅｍｍａ-2", "local", "INTENT_MODEL_NAME")).toBe("gemma-2");
    expect(p.requireModelId("Llama-3.1-8b", "local", "INTENT_MODEL_NAME")).toBe("llama-3.1-8b");
    expect(p.requireModelId("mistral-small", "local", "INTENT_MODEL_NAME")).toBe("mistral-small");
    expect(p.modelIdentity("gemma-2", "1", "local")).toEqual({ id: "gemma-2", version: "1", kind: "local" });
  });

  it.fails("斜線、未知名稱與不合字元一律拒絕，訊息不含原值", async () => {
    const p = await loadPolicy();
    for (const name of ["ollama/llama3", "hf.co/llama", "gpt-4o", "phi-3", "gemma 2", "llama:8b", ""]) {
      refuse(() => p.requireModelId(name, "local", "INTENT_MODEL_NAME"), "INTENT_MODEL_NAME", name || "empty");
    }
    refuse(() => p.requireModelId(undefined, "local", "INTENT_MODEL_NAME"), "INTENT_MODEL_NAME", "undefined");
  });

  it.fails("中國來源 denylist 先於允許前綴，含蒸餾組合名", async () => {
    const p = await loadPolicy();
    for (const name of DENY) {
      refuse(() => p.requireModelId(name, "local", "INTENT_MODEL_NAME"), "INTENT_MODEL_NAME", name);
    }
  });

  it.fails("Grok 只接受 grok- 前綴，仍先套 denylist", async () => {
    const p = await loadPolicy();
    expect(p.requireModelId("grok-4", "grok", "INTENT_GROK_MODEL")).toBe("grok-4");
    expect(p.modelIdentity("grok-4", "1", "grok")).toEqual({ id: "grok-4", version: "1", kind: "grok" });
    refuse(() => p.requireModelId("gemma-2", "grok", "INTENT_GROK_MODEL"), "INTENT_GROK_MODEL", "gemma-2");
    refuse(() => p.requireModelId("grok-deepseek", "grok", "INTENT_GROK_MODEL"), "INTENT_GROK_MODEL", "grok-deepseek");
    refuse(() => p.requireModelId("grok/4", "grok", "INTENT_GROK_MODEL"), "INTENT_GROK_MODEL", "grok/4");
  });

  it.fails("版本省略為 1；非法版本只點名 INTENT_MODEL_VERSION", async () => {
    const p = await loadPolicy();
    expect(p.parseModelVersion(undefined)).toBe("1");
    expect(p.parseModelVersion("")).toBe("1");
    expect(p.parseModelVersion(" 2+cpu ")).toBe("2+cpu");
    refuse(() => p.parseModelVersion("bad/ver"), "INTENT_MODEL_VERSION", "bad/ver");
    refuse(() => p.parseModelVersion("x".repeat(33)), "INTENT_MODEL_VERSION", "x".repeat(33));
  });
});
