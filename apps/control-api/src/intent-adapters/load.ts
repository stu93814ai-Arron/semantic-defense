import type { IntentModel } from "../intent/model.js";
import { createGrokIntentModel } from "./grok.js";
import { createLocalIntentModel } from "./local.js";

/** 由控制程序環境變數組裝意圖模型。未設或 off 為停用；其餘非法值拒絕啟動。 */

type Env = Record<string, string | undefined>;

export function loadIntentModel(env: Env = process.env): IntentModel | null {
  const provider = (env.INTENT_MODEL_PROVIDER ?? "").trim();
  if (provider === "" || provider === "off") return null;
  if (provider === "local") return createLocalIntentModel(env);
  if (provider === "grok") return createGrokIntentModel(env);
  throw new Error("INTENT_MODEL_PROVIDER is invalid");
}
