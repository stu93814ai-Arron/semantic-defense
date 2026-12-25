import { ipOnAllowlist } from "./allowlistMatch";
import type {
  AllowlistItem,
  Decision,
  ListedEntry,
  PendingCandidate,
} from "./types";

/** 本地 demo 退回仍限三類理由；已不從 types 匯出。 */
const REJECT_REASONS = ["正常業務", "範圍過寬", "對象錯誤"] as const;
type RejectReason = (typeof REJECT_REASONS)[number];

export type ApproveContext = {
  actorId: string;
  now: string;
  allowlist: AllowlistItem[];
  /** 已解決（核准或退回）的 case_id；兩人同時操作時第二人失敗。 */
  alreadyApprovedIds: ReadonlySet<string>;
  /** 預設封鎖時數；契約預設 24h。 */
  ttlHours?: number;
};

export type RejectResult = {
  case_id: string;
  status: "rejected";
  reason: RejectReason;
};

function hoursLater(iso: string, hours: number): string {
  const ms = Date.parse(iso) + hours * 3_600_000;
  // L3c 項目 1：NaN／±Infinity 或超出 Date 範圍時不丟 RangeError，回傳 epoch（fail-closed：視為已到期）。
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return "1970-01-01T00:00:00Z";
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function isRejectReason(raw: string): raw is RejectReason {
  return (REJECT_REASONS as readonly string[]).includes(raw);
}

export function approvePending(
  candidate: PendingCandidate,
  ctx: ApproveContext,
): Decision<ListedEntry> {
  if (ctx.alreadyApprovedIds.has(candidate.case_id)) {
    return {
      ok: false,
      code: "already_resolved",
      message: "此案已由他人處理，僅保留一筆結果",
    };
  }
  if (ipOnAllowlist(candidate.ip, ctx.allowlist)) {
    return {
      ok: false,
      code: "on_allowlist",
      message: "此 IP 在白名單內，無法核准列入黑名單",
    };
  }
  // L3c 項目 1：核准時間 now 無法解析時不丟 RangeError，保守拒絕核准。
  if (!Number.isFinite(Date.parse(ctx.now))) {
    return {
      ok: false,
      code: "already_expired",
      message: "此項目已到期，無法核准",
    };
  }
  const ttl = ctx.ttlHours ?? 24;
  // 待審到期仍以 created_at + 24h；已過則不得核准（already_expired）
  const pendingExpiresAt = hoursLater(candidate.created_at, ttl);
  if (Date.parse(pendingExpiresAt) <= Date.parse(ctx.now)) {
    return {
      ok: false,
      code: "already_expired",
      message: "此項目已到期，無法核准",
    };
  }
  // V2-DECISIONS §2b：上榜封鎖窗 = approved_at（listed_at）+ 24h
  const expiresAt = hoursLater(ctx.now, ttl);
  const entry: ListedEntry = {
    entry_id: candidate.case_id,
    ip: candidate.ip,
    source: "manual",
    confidence: candidate.confidence,
    case_id: candidate.case_id,
    created_at: candidate.created_at,
    expires_at: expiresAt,
    approved_by: ctx.actorId,
    approved_at: ctx.now,
    revoked_at: null,
  };
  return {
    ok: true,
    value: entry,
    audit: {
      action: "blacklist.approve",
      actor_id: ctx.actorId,
      at: ctx.now,
      target_id: candidate.case_id,
      detail: candidate.ip,
    },
  };
}

export function rejectPending(
  candidate: PendingCandidate,
  ctx: Pick<ApproveContext, "actorId" | "now" | "alreadyApprovedIds"> & {
    reason: string;
  },
): Decision<RejectResult> {
  if (ctx.alreadyApprovedIds.has(candidate.case_id)) {
    return {
      ok: false,
      code: "already_resolved",
      message: "此案已由他人處理，僅保留一筆結果",
    };
  }
  if (!isRejectReason(ctx.reason)) {
    return {
      ok: false,
      code: "invalid_reason",
      message: "退回理由須為：正常業務、範圍過寬、對象錯誤",
    };
  }
  return {
    ok: true,
    value: {
      case_id: candidate.case_id,
      status: "rejected",
      reason: ctx.reason,
    },
    audit: {
      action: "blacklist.reject",
      actor_id: ctx.actorId,
      at: ctx.now,
      target_id: candidate.case_id,
      detail: `${candidate.ip}|${ctx.reason}`,
    },
  };
}

/** 待審清單列：是否已到期（created_at + 24h ≤ now）。 */
export function isPendingExpired(
  candidate: PendingCandidate,
  now: string,
  ttlHours = 24,
): boolean {
  // L3 資安 L4（領航員 12/15 23:34）：created_at 無法解析時不丟 RangeError，保守視為已到期，停用核准。
  if (!Number.isFinite(Date.parse(candidate.created_at))) return true;
  return Date.parse(hoursLater(candidate.created_at, ttlHours)) <= Date.parse(now);
}
