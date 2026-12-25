import { describe, expect, it } from "vitest";
import { formatShortId, isUuid, resolveListShortIds, shortIdParts } from "./shortId";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "11111111-2222-4111-8111-222222222222";
const U3 = "11111111-1121-4111-8111-333333333333";
const U4 = "11111111-1111-4222-8222-444444444444";
const U5 = "22222222-2222-4222-8222-222222222222";

describe("shortId：UUID 縮寫與清單前綴相撞加長", () => {
  it("只對標準 UUID（8-4-4-4-12 hex）縮為前 8 碼＋…，非 UUID 原樣保留", () => {
    expect(isUuid(U1)).toBe(true);
    expect(isUuid("case-fixture-1")).toBe(false);
    expect(isUuid("11111111-1111-4111-8111-11111111111g")).toBe(false);

    expect(shortIdParts(U1)).toEqual({ head: "11111111", truncated: true });
    expect(formatShortId(U1)).toBe("11111111…");
    expect(shortIdParts("case-fixture-1")).toEqual({ head: "case-fixture-1", truncated: false });
    expect(formatShortId("case-fixture-1")).toBe("case-fixture-1");
  });

  it("清單中前 8 碼不相撞時，各自縮成 8 碼；非 UUID 原樣保留", () => {
    const map = resolveListShortIds([U1, U5, "case-fixture-1"]);
    expect(map.get(U1)).toEqual({ head: "11111111", truncated: true });
    expect(map.get(U5)).toEqual({ head: "22222222", truncated: true });
    expect(map.get("case-fixture-1")).toEqual({ head: "case-fixture-1", truncated: false });
  });

  it("前 8 碼相撞時一起加長到能區分為止（最多 12 碼）", () => {
    const pair10 = resolveListShortIds([U1, U2]);
    expect(pair10.get(U1)).toEqual({ head: "11111111-1", truncated: true });
    expect(pair10.get(U2)).toEqual({ head: "11111111-2", truncated: true });

    const pair12 = resolveListShortIds([U1, U3]);
    expect(pair12.get(U1)).toEqual({ head: "11111111-111", truncated: true });
    expect(pair12.get(U3)).toEqual({ head: "11111111-112", truncated: true });
  });

  it("超過 12 碼仍相撞時回退顯示完整 UUID（不加 …）", () => {
    const map = resolveListShortIds([U1, U4]);
    expect(map.get(U1)).toEqual({ head: U1, truncated: false });
    expect(map.get(U4)).toEqual({ head: U4, truncated: false });
  });

  it("同一 UUID 重複出現不視為相撞，且大小寫比對一致", () => {
    const dup = resolveListShortIds([U1, U1]);
    expect(dup.get(U1)).toEqual({ head: "11111111", truncated: true });

    const upper = "AAAAAAAA-1111-4111-8111-111111111111";
    const lower = "aaaaaaaa-2222-4111-8111-222222222222";
    const mixed = resolveListShortIds([upper, lower]);
    expect(mixed.get(upper)).toEqual({ head: "AAAAAAAA-1", truncated: true });
    expect(mixed.get(lower)).toEqual({ head: "aaaaaaaa-2", truncated: true });
  });
});
