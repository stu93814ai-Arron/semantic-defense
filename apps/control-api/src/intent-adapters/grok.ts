import type { MonitorCaseSummary } from "@semantic-defense/contracts";
import type { IntentModel, IntentModelIdentity } from "../intent/model.js";
import { defaultLookup, type LookupFn, type PinnedAddr } from "./endpoint-policy.js";
import { modelIdentity, parseModelVersion, requireModelId } from "./model-policy.js";
import { postChatCompletions, type ChatTransport } from "./openai-chat.js";

/** Grok 選配配接器。預設關閉；主機固定 api.x.ai；金鑰只放 Authorization。 */

export const GROK_HOST = "api.x.ai";
export const GROK_PORT = 443;
export type GrokHooks = { lookup?: LookupFn; transport?: ChatTransport; ca?: string };
type Env = Record<string, string | undefined>;

function invalid(name: string): never {
  throw new Error(`${name} is invalid`);
}

function enabledFlag(raw: string | undefined): void {
  const text = (raw ?? "").trim();
  if (text !== "1" && text !== "true") invalid("INTENT_GROK_ENABLED");
}

function grokKey(env: Env): string {
  const primary = env.GROK_API_KEY?.trim() ?? "";
  if (primary) return primary;
  const fallback = env.XAI_API_KEY?.trim() ?? "";
  if (fallback) return fallback;
  invalid("GROK_API_KEY");
}

async function pinGrok(lookup: LookupFn): Promise<PinnedAddr> {
  let all: Array<{ address: string; family: number }>;
  try { all = await lookup(GROK_HOST); } catch { throw new Error("intent model dns failed"); }
  if (all.length === 0) throw new Error("intent model dns failed");
  const first = all[0]!;
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

export class GrokIntentModel implements IntentModel {
  readonly identity: IntentModelIdentity;

  constructor(
    id: string,
    version: string,
    private readonly apiKey: string,
    private readonly hooks: GrokHooks = {},
  ) {
    this.identity = modelIdentity(id, version, "grok");
  }

  async advise(summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown> {
    const pin = this.hooks.transport
      ? { address: "127.0.0.1", family: 4 as const }
      : await pinGrok(this.hooks.lookup ?? defaultLookup);
    return postChatCompletions({
      tls: true, hostname: GROK_HOST, port: GROK_PORT, pin,
      headers: { authorization: `Bearer ${this.apiKey}` },
      signal, ca: this.hooks.ca, model: this.identity.id, summary, transport: this.hooks.transport,
    });
  }
}

export function createGrokIntentModel(env: Env, hooks: GrokHooks = {}): GrokIntentModel {
  enabledFlag(env.INTENT_GROK_ENABLED);
  const key = grokKey(env);
  const id = requireModelId(env.INTENT_GROK_MODEL, "grok", "INTENT_GROK_MODEL");
  const version = parseModelVersion(env.INTENT_MODEL_VERSION);
  return new GrokIntentModel(id, version, key, hooks);
}
