import { describe, expect, it } from "vitest";
import {
  ADMIN_API_PATHS, AdminUserCreateSchema, AdminUserListSchema, AdminUserSchema, AllowlistCreateSchema, AllowlistListSchema, AllowlistUpdateSchema,
  AutoListSettingSchema, BlocklistListSchema, DEFAULT_THRESHOLDS, PendingCandidateListSchema, PendingCandidateSchema,
  THRESHOLD_BOUNDS, ThresholdsSchema, ThresholdsShapeSchema, thresholdsViolation,
} from "../src/admin-api.js";
import * as main from "../src/index.js";

const ok = (schema: { safeParse(x: unknown): { success: boolean } }, x: unknown) => schema.safeParse(x).success;
const T = "2026-11-09T00:00:00Z";
const CASE = "11111111-1111-4111-8111-111111111111";

describe("管理面 HTTP 契約：路徑常數", () => {
  it("黑名單待審／上榜／撤回、白名單 CRUD、門檻、自動上榜開關：固定路徑，皆在 /api 下", () => {
    expect(ADMIN_API_PATHS).toEqual({
      thresholds: "/api/thresholds",
      autoList: "/api/settings/auto-list",
      blacklist: "/api/blacklist",
      blacklistRevoke: "/api/blacklist/:entryId/revoke",
      blacklistPending: "/api/blacklist/pending",
      blacklistPendingApprove: "/api/blacklist/pending/:caseId/approve",
      blacklistPendingReject: "/api/blacklist/pending/:caseId/reject",
      whitelist: "/api/whitelist",
      whitelistEntry: "/api/whitelist/:entryId",
      caseAdvice: "/api/cases/:caseId/advice",
      chatAudit: "/api/chat/audit",
      adminUsers: "/api/admin/users",
    });
    expect(Object.isFrozen(ADMIN_API_PATHS)).toBe(true);
  });

  it("主入口轉出同一個實作", () => {
    expect(main.ADMIN_API_PATHS).toBe(ADMIN_API_PATHS);
    expect(main.ThresholdsSchema).toBe(ThresholdsSchema);
    expect(main.PendingCandidateSchema).toBe(PendingCandidateSchema);
    expect(main.AutoListSettingSchema).toBe(AutoListSettingSchema);
  });
});

describe("自動上榜總開關 {enabled}", () => {
  it("接受 {enabled:true} 與 {enabled:false}", () => {
    expect(ok(AutoListSettingSchema, { enabled: true })).toBe(true);
    expect(ok(AutoListSettingSchema, { enabled: false })).toBe(true);
  });

  it("缺欄、非布林、多餘鍵、非物件皆拒絕（strict）", () => {
    for (const bad of [
      {}, { enabled: "true" }, { enabled: 1 }, { enabled: null }, { enabled: true, extra: 1 },
      [], true, null, undefined,
    ]) {
      expect(ok(AutoListSettingSchema, bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("門檻 {case, auto}", () => {
  it("預設 case 0.50、auto 0.90，與 flow-verdict 常數一致", () => {
    expect(DEFAULT_THRESHOLDS).toEqual({ case: 0.5, auto: 0.9 });
    expect(DEFAULT_THRESHOLDS).toEqual({ case: main.CASE_THRESHOLD, auto: main.AUTO_THRESHOLD });
    expect(Object.isFrozen(DEFAULT_THRESHOLDS)).toBe(true);
  });

  it("下限常數：case 0.30–1、auto 0.70–1", () => {
    expect(THRESHOLD_BOUNDS).toEqual({ case: { min: 0.3, max: 1 }, auto: { min: 0.7, max: 1 } });
    expect(Object.isFrozen(THRESHOLD_BOUNDS)).toBe(true);
  });

  it.each([
    { case: 0.5, auto: 0.9 }, { case: 0.3, auto: 0.7 }, { case: 0.3, auto: 1 }, { case: 0.99, auto: 1 }, { case: 0.69, auto: 0.7 },
  ])("接受 %j", (x) => {
    expect(ok(ThresholdsSchema, x)).toBe(true);
    expect(thresholdsViolation(x)).toBeNull();
  });

  it.each([
    [{ case: 0.29, auto: 0.9 }, "case_below_min"], [{ case: 0.5, auto: 0.69 }, "auto_below_min"],
    [{ case: 0.5, auto: 1.01 }, "auto_above_max"], [{ case: 1.2, auto: 1 }, "case_above_max"],
    [{ case: 0.8, auto: 0.8 }, "case_not_below_auto"], [{ case: 0.95, auto: 0.9 }, "case_not_below_auto"],
    [{ case: -0.01, auto: 0.9 }, "case_below_min"],
  ] as const)("數值合法但違反上下限／case<auto：%j → %s（ThresholdsSchema 拒、形狀 schema 過）", (x, why) => {
    expect(ok(ThresholdsSchema, x)).toBe(false);
    expect(ok(ThresholdsShapeSchema, x)).toBe(true);
    expect(thresholdsViolation(x)).toBe(why);
  });

  it.each([
    [{ case: Number.NaN, auto: 0.9 }, "NaN"], [{ case: 0.5, auto: Number.POSITIVE_INFINITY }, "Infinity"],
    [{ case: "0.5", auto: 0.9 }, "字串"], [{ case: 0.5 }, "缺 auto"], [{ auto: 0.9 }, "缺 case"],
    [{ case: 0.5, auto: 0.9, x: 1 }, "多餘欄位"], [null, "null"], [[0.5, 0.9], "陣列"],
  ] as [unknown, string][])("結構錯誤 %j（%s）：兩個 schema 都拒", (x) => {
    expect(ok(ThresholdsSchema, x)).toBe(false);
    expect(ok(ThresholdsShapeSchema, x)).toBe(false);
  });
});

describe("黑名單待審候選（以 case_id 為鍵）", () => {
  const P = { ip: "203.0.113.10", confidence: 0.6, case_id: CASE, created_at: T, hit_count: 1, last_hit_at: T };
  it("只有 ip、confidence（累加期間最高分）、case_id、created_at、hit_count、last_hit_at", () => {
    expect(ok(PendingCandidateSchema, P)).toBe(true);
    expect(ok(PendingCandidateSchema, { ...P, ip: "2001:db8::1" })).toBe(true);
    expect(ok(PendingCandidateSchema, { ...P, ip: "203.0.113.10/32" })).toBe(true);
    expect(ok(PendingCandidateSchema, { ...P, candidate_id: "cand-1" })).toBe(false);
    for (const k of Object.keys(P)) {
      const rest = Object.fromEntries(Object.entries(P).filter(([key]) => key !== k));
      expect(ok(PendingCandidateSchema, rest), k).toBe(false);
    }
  });
  it.each(["203.0.113.0/24", "2001:db8::/64", "127.0.0.1", "::ffff:203.0.113.10", "2001:DB8::1", "fe80::1%eth0"])(
    "ip 只收 /32、/128（ip-cidr 規則）：拒 %s", (ip) => { expect(ok(PendingCandidateSchema, { ...P, ip })).toBe(false); });
  it.each([-0.1, 1.1, Number.NaN])("confidence 0..1 有限值：拒 %s", (confidence) => {
    expect(ok(PendingCandidateSchema, { ...P, confidence })).toBe(false);
  });
  it("case_id 須 uuid、created_at 須 RFC3339；列表為 {items}", () => {
    expect(ok(PendingCandidateSchema, { ...P, case_id: "x" })).toBe(false);
    expect(ok(PendingCandidateSchema, { ...P, created_at: "yesterday" })).toBe(false);
    expect(ok(PendingCandidateListSchema, { items: [P] })).toBe(true);
    expect(ok(PendingCandidateListSchema, { items: [P], total: 1 })).toBe(false);
  });
  it.each([0, -1, 1.5, Number.NaN, "1", null])("hit_count 須為整數 ≥1：拒 %s", (hit_count) => {
    expect(ok(PendingCandidateSchema, { ...P, hit_count })).toBe(false);
  });
  it("hit_count 大值可過；last_hit_at 須 RFC3339；計畫外欄位（expires_at、state、has_late）整份拒收", () => {
    expect(ok(PendingCandidateSchema, { ...P, hit_count: 1234 })).toBe(true);
    expect(ok(PendingCandidateSchema, { ...P, last_hit_at: "2026-11-09T08:00:00+08:00" })).toBe(true);
    expect(ok(PendingCandidateSchema, { ...P, last_hit_at: "yesterday" })).toBe(false);
    expect(ok(PendingCandidateSchema, { ...P, last_hit_at: 1_800_000_000_000 })).toBe(false);
    for (const extra of [{ expires_at: T }, { state: "open" }, { has_late: false }]) {
      expect(ok(PendingCandidateSchema, { ...P, ...extra }), JSON.stringify(extra)).toBe(false);
    }
  });
});

describe("B2 待審候選選填 AI 建議欄位（總召 2026-12-25 20:33／20:37）", () => {
  const P = { ip: "203.0.113.10", confidence: 0.6, case_id: CASE, created_at: T, hit_count: 1, last_hit_at: T };
  const LINE = "觀測到連接埠掃描";
  const TWO = { intent_class: "port_scan" as const, model_score: 0.62 };
  const THREE = { ...TWO, explanation: [LINE] };

  it("合法三欄 intent_class／model_score／explanation 可過，且 parse 保留原值", () => {
    expect(ok(PendingCandidateSchema, { ...P, ...THREE })).toBe(true);
    expect(PendingCandidateSchema.parse({ ...P, ...THREE })).toEqual({ ...P, ...THREE });
  });

  it("合法兩欄（省略 explanation）可過；六類 intent_class 與 model_score 0／1 皆可", () => {
    expect(ok(PendingCandidateSchema, { ...P, ...TWO })).toBe(true);
    expect(PendingCandidateSchema.parse({ ...P, ...TWO })).toEqual({ ...P, ...TWO });
    for (const intent_class of ["port_scan", "connection_flood", "repeated_probe", "periodic_beacon", "benign", "unknown"]) {
      expect(ok(PendingCandidateSchema, { ...P, intent_class, model_score: 0 }), intent_class).toBe(true);
    }
    expect(ok(PendingCandidateSchema, { ...P, ...TWO, model_score: 1 })).toBe(true);
  });

  it("混合列表：無建議、兩欄、三欄項目可同時通過 PendingCandidateListSchema", () => {
    expect(ok(PendingCandidateListSchema, { items: [P, { ...P, ...TWO }, { ...P, ...THREE }] })).toBe(true);
  });

  it("intent_class／model_score／explanation 為 null 皆拒絕（缺席省略，不為 null）", () => {
    expect(ok(PendingCandidateSchema, { ...P, intent_class: null })).toBe(false);
    expect(ok(PendingCandidateSchema, { ...P, model_score: null })).toBe(false);
    expect(ok(PendingCandidateSchema, { ...P, explanation: null })).toBe(false);
    expect(ok(PendingCandidateSchema, { ...P, ...TWO, explanation: null })).toBe(false);
    expect(ok(PendingCandidateSchema, { ...P, ...THREE, intent_class: null })).toBe(false);
    expect(ok(PendingCandidateSchema, { ...P, ...THREE, model_score: null })).toBe(false);
  });

  it.each([-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, "0.5"])("model_score 須為 0..1 有限數：拒 %s", (model_score) => {
    expect(ok(PendingCandidateSchema, { ...P, ...TWO, model_score })).toBe(false);
  });

  it.each(["scan", "Port_scan", "", 1, true])("intent_class 須為六類之一：拒 %s", (intent_class) => {
    expect(ok(PendingCandidateSchema, { ...P, ...TWO, intent_class })).toBe(false);
  });

  it.each([
    [],
    [LINE, LINE, LINE, LINE, LINE],
    ["連".repeat(121)],
    ["連到 203.0.113.10"],
    ["見 https://example.com/x"],
    LINE,
    [LINE, 1],
  ])("explanation 須符合 CaseAdvice 行規則：拒 %j", (explanation) => {
    expect(ok(PendingCandidateSchema, { ...P, ...TWO, explanation })).toBe(false);
  });

  it("未知鍵（含 candidate_id、expires_at、state、has_late、advice_status）即使帶合法建議欄仍整份拒絕", () => {
    for (const extra of [
      { candidate_id: "cand-1" }, { expires_at: T }, { state: "open" }, { has_late: false }, { advice_status: "ok" },
    ]) {
      expect(ok(PendingCandidateSchema, { ...P, ...THREE, ...extra }), JSON.stringify(extra)).toBe(false);
    }
  });
});

describe("黑名單已上榜列表與白名單 CRUD 本文", () => {
  const ENTRY = {
    entry_id: "22222222-2222-4222-8222-222222222222", ip: "198.51.100.1", source: "auto", confidence: 0.96, case_id: CASE,
    created_at: T, expires_at: "2026-11-10T00:00:00Z", approved_by: "system:auto", approved_at: T, revoked_at: null,
  };
  it("黑名單列表 {items: 黑名單項目[]}，沿用 BlocklistEntry 規則（多欄位整份拒絕）", () => {
    expect(ok(BlocklistListSchema, { items: [ENTRY] })).toBe(true);
    expect(ok(BlocklistListSchema, { items: [{ ...ENTRY, extra: 1 }] })).toBe(false);
    expect(ok(BlocklistListSchema, { items: [{ ...ENTRY, ip: "198.51.100.0/24" }] })).toBe(false);
  });

  it("白名單新增：只收 cidr、reason、expires_at（伺服端填 entry_id／created_by／created_at）", () => {
    const C = { cidr: "10.0.0.0/8", reason: "辦公室", expires_at: null };
    expect(ok(AllowlistCreateSchema, C)).toBe(true);
    expect(ok(AllowlistCreateSchema, { ...C, expires_at: T })).toBe(true);
    expect(ok(AllowlistCreateSchema, { ...C, entry_id: ENTRY.entry_id })).toBe(false);
    expect(ok(AllowlistCreateSchema, { ...C, created_by: "admin1" })).toBe(false);
    expect(ok(AllowlistCreateSchema, { cidr: C.cidr, reason: C.reason })).toBe(false);
    for (const cidr of ["10.0.0.0/7", "10.0.0.1/8", "127.0.0.0/8", "::ffff:a00:0/104", "2001:DB8::/32"]) {
      expect(ok(AllowlistCreateSchema, { ...C, cidr }), cidr).toBe(false);
    }
    expect(ok(AllowlistCreateSchema, { ...C, reason: "" })).toBe(false);
    expect(ok(AllowlistCreateSchema, { ...C, reason: "x".repeat(201) })).toBe(false);
  });

  it("白名單修改：只收 reason、expires_at（cidr 不可改；兩者皆必填）", () => {
    expect(ok(AllowlistUpdateSchema, { reason: "r", expires_at: null })).toBe(true);
    expect(ok(AllowlistUpdateSchema, { reason: "r", expires_at: null, cidr: "10.0.0.0/8" })).toBe(false);
    expect(ok(AllowlistUpdateSchema, { reason: "r" })).toBe(false);
  });

  it("白名單列表 {items: 白名單項目[]}", () => {
    const A = { entry_id: ENTRY.entry_id, cidr: "10.0.0.0/8", reason: "r", created_by: "admin1", created_at: T, expires_at: null };
    expect(ok(AllowlistListSchema, { items: [A] })).toBe(true);
    expect(ok(AllowlistListSchema, { items: [{ ...A, x: 1 }] })).toBe(false);
  });
});

describe("人員清單（GET /api/admin/users）", () => {
  const user = { id: 1, username: "operator1", role: "operator" as const };
  const good = {
    items: [
      user,
      { id: 2, username: "owner1", role: "app_owner" as const },
      { id: 3, username: "owner2", role: "app_owner" as const },
      { id: 4, username: "admin1", role: "platform_admin" as const },
    ],
  };

  it("合法清單通過，主入口轉出同一個 schema", () => {
    expect(AdminUserListSchema.parse(good)).toEqual(good);
    expect(AdminUserListSchema.parse({ items: [] })).toEqual({ items: [] });
    expect(main.AdminUserListSchema).toBe(AdminUserListSchema);
    expect(main.AdminUserSchema).toBe(AdminUserSchema);
  });

  it("含 password_hash 的項目整份拒絕", () => {
    expect(ok(AdminUserSchema, { ...user, password_hash: "h" })).toBe(false);
    expect(ok(AdminUserListSchema, { items: [{ ...user, password_hash: "h" }] })).toBe(false);
    expect(ok(AdminUserListSchema, { items: [user], password_hash: "h" })).toBe(false);
  });

  it("新建帳號只收 username、password、role，多餘欄位拒絕", () => {
    const body = { username: "ops2", password: "secret-pass", role: "operator" as const };
    expect(AdminUserCreateSchema.parse(body)).toEqual(body);
    expect(ok(AdminUserCreateSchema, { ...body, password_hash: "h" })).toBe(false);
    expect(ok(AdminUserCreateSchema, { username: "ops2", role: "operator" })).toBe(false);
    expect(ok(AdminUserCreateSchema, { ...body, role: "admin" })).toBe(false);
    expect(main.AdminUserCreateSchema).toBe(AdminUserCreateSchema);
  });

  it("壞 role 與非正整數 id 拒絕", () => {
    expect(ok(AdminUserSchema, { ...user, role: "admin" })).toBe(false);
    expect(ok(AdminUserSchema, { ...user, role: "" })).toBe(false);
    for (const id of [0, -1, 1.5, Number.NaN, "1"]) {
      expect(ok(AdminUserSchema, { ...user, id }), String(id)).toBe(false);
    }
  });
});
