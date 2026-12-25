import type { IntentStatus, JudgmentHistoryItem } from "@semantic-defense/contracts/browser";

export function makeHistoryItem(overrides: Partial<JudgmentHistoryItem> = {}): JudgmentHistoryItem {
  return {
    case_id: "01944c50-0001-7000-8000-000000000001",
    ip: "198.51.100.42/32",
    confidence: 0.87,
    hit_count: 14,
    created_at: "2026-12-25T09:15:00Z",
    last_hit_at: "2026-12-25T10:02:00Z",
    outcome: "approved",
    resolved_at: "2026-12-25T10:30:00Z",
    advice_status: "ok",
    intent_class: "port_scan",
    model_score: 0.92,
    explanation: ["短時間掃描多組非公開服務埠位，與探測特徵高度吻合。"],
    ...overrides,
  };
}

export function makeEnabledFakeIntentStatus(): IntentStatus {
  return {
    enabled: true,
    model: {
      id: "fake-intent-local-v1",
      version: "1.0.0-test",
      kind: "fake",
    },
  };
}

export function makeEnabledRealIntentStatus(): IntentStatus {
  return {
    enabled: true,
    model: {
      id: "grok-intent-classifier",
      version: "2026.12",
      kind: "grok",
    },
  };
}

export function makeDisabledIntentStatus(): IntentStatus {
  return {
    enabled: false,
  };
}
