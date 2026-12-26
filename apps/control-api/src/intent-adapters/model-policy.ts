import type { IntentModelIdentity } from "../intent/model.js";

/** 4b 模型名稱政策：NFKC＋小寫；先擋中國來源，再套允許清單。錯誤只含環境變數名。 */

export type AdapterKind = "local" | "grok";

const ID_CHAR = /^[a-z0-9._-]+$/;
const VERSION_CHAR = /^[A-Za-z0-9._+-]+$/;
const LOCAL_PREFIX = /^(gemma|llama|mistral)/;
const GROK_PREFIX = /^grok-/;

const DENY = [
  "deepseek", "qwen", "qwq", "baichuan", "yi-", "yi_", "glm", "chatglm", "zhipu",
  "ernie", "wenxin", "doubao", "kimi", "moonshot", "minimax", "hunyuan", "spark",
  "iflytek", "sensenova", "sensechat", "stepfun", "step-", "internlm", "skywork",
  "telechat", "xverse", "aquila", "moss", "bluelm", "pangu", "taichu", "abab",
] as const;

function invalid(envName: string): never {
  throw new Error(`${envName} is invalid`);
}

function normalizeName(raw: string): string {
  return raw.normalize("NFKC").trim().toLowerCase();
}

function denied(name: string): boolean {
  if (name === "yi") return true;
  for (const token of DENY) if (name.includes(token)) return true;
  return false;
}

function allowedLocal(name: string): boolean {
  return LOCAL_PREFIX.test(name) && ID_CHAR.test(name);
}

function allowedGrok(name: string): boolean {
  return GROK_PREFIX.test(name) && ID_CHAR.test(name);
}

function allowed(name: string, kind: AdapterKind): boolean {
  return kind === "local" ? allowedLocal(name) : allowedGrok(name);
}

/** 缺值、斜線、denylist、未知前綴或不合法字元皆拒絕。回傳正規化後的 id。 */
export function requireModelId(raw: string | undefined, kind: AdapterKind, envName: string): string {
  if (raw === undefined) invalid(envName);
  const name = normalizeName(raw);
  if (name.length === 0 || name.length > 64 || name.includes("/")) invalid(envName);
  if (denied(name) || !allowed(name, kind)) invalid(envName);
  return name;
}

/** 省略或空白用 "1"。字元集與長度須符合契約 version。 */
export function parseModelVersion(raw: string | undefined): string {
  const text = (raw ?? "").trim();
  if (text.length === 0) return "1";
  if (text.length > 32 || !VERSION_CHAR.test(text)) invalid("INTENT_MODEL_VERSION");
  return text;
}

export function modelIdentity(id: string, version: string, kind: AdapterKind): IntentModelIdentity {
  return { id, version, kind };
}
