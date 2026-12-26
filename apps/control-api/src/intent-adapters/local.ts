import type { MonitorCaseSummary } from "@semantic-defense/contracts";
import type { IntentModel, IntentModelIdentity } from "../intent/model.js";
import {
  defaultLookup, parseLocalEndpoint, pinLoopback, type LocalEndpoint, type LookupFn,
} from "./endpoint-policy.js";
import { modelIdentity, parseModelVersion, requireModelId } from "./model-policy.js";
import { postChatCompletions, type ChatTransport } from "./openai-chat.js";

/** 本地 OpenAI 相容配接器。只連 loopback；失敗丟出，由執行器記 unavailable。 */

export type LocalHooks = { lookup?: LookupFn; transport?: ChatTransport; ca?: string };
type Env = Record<string, string | undefined>;

export class LocalIntentModel implements IntentModel {
  readonly identity: IntentModelIdentity;

  constructor(
    private readonly endpoint: LocalEndpoint,
    id: string,
    version: string,
    private readonly hooks: LocalHooks = {},
  ) {
    this.identity = modelIdentity(id, version, "local");
  }

  async advise(summary: MonitorCaseSummary, signal: AbortSignal): Promise<unknown> {
    const pin = await pinLoopback(this.endpoint.hostname, this.hooks.lookup ?? defaultLookup);
    return postChatCompletions({
      tls: this.endpoint.tls, hostname: this.endpoint.hostname, port: this.endpoint.port,
      pin, headers: {}, signal, ca: this.hooks.ca, model: this.identity.id, summary,
      transport: this.hooks.transport,
    });
  }
}

export function createLocalIntentModel(env: Env, hooks: LocalHooks = {}): LocalIntentModel {
  const endpoint = parseLocalEndpoint(env.INTENT_MODEL_URL);
  const id = requireModelId(env.INTENT_MODEL_NAME, "local", "INTENT_MODEL_NAME");
  const version = parseModelVersion(env.INTENT_MODEL_VERSION);
  return new LocalIntentModel(endpoint, id, version, hooks);
}
