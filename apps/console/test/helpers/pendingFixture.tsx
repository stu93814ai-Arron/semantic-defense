import { cleanup, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { BlacklistReviewPage } from "../../src/pages/BlacklistReviewPage";
import { reviewSource } from "../../src/review/reviewSource";
import type { PendingCandidate } from "../../src/review/types";

export const FIXTURE_NOW = "2026-12-10T04:00:00Z";

/** L3：待審列 fixture。 */
export function pendingItem(partial: Partial<PendingCandidate> = {}): PendingCandidate {
  const defaults: PendingCandidate = {
    ip: "203.0.113.18",
    confidence: 0.87,
    case_id: "11111111-1111-4111-8111-111111111111",
    created_at: "2026-12-10T03:29:57.182Z",
    hit_count: 3,
    last_hit_at: "2026-12-10T02:05:00Z",
  };
  return Object.assign(defaults, partial);
}

export async function renderPending(items: PendingCandidate[]): Promise<HTMLElement> {
  vi.mocked(reviewSource.listPending).mockResolvedValue({ ok: true, value: items });
  render(<BlacklistReviewPage nowIso={FIXTURE_NOW} />);
  return screen.findByTestId("blacklist-pending-list");
}

export function resetReviewMocks(): void {
  cleanup();
  vi.clearAllMocks();
}

export function markReachable(): void {
  vi.mocked(reviewSource.isUnreachable).mockReturnValue(false);
}
