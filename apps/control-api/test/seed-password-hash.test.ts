import argon2 from "argon2";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearSeedPasswordHashCache,
  hashSeedPassword,
  hashSeedPasswordFresh,
} from "../test-support/seed-password-hash.js";

afterEach(() => {
  clearSeedPasswordHashCache();
});

describe("測試種子 argon2 雜湊行程內重用", () => {
  it("相同明文與預設參數重用同一雜湊，且 argon2.verify 仍通過", async () => {
    const first = await hashSeedPassword("pass-operator-1");
    const second = await hashSeedPassword("pass-operator-1");
    expect(second).toBe(first);
    expect(first.startsWith("$argon2id$")).toBe(true);
    expect(await argon2.verify(first, "pass-operator-1")).toBe(true);
  });

  it("不同明文或不同參數不快取成同一筆", async () => {
    const a = await hashSeedPassword("pass-operator-1");
    const b = await hashSeedPassword("pass-admin-1");
    const c = await hashSeedPassword("pass-operator-1", { timeCost: 3, memoryCost: 65536, parallelism: 4 });
    expect(b).not.toBe(a);
    expect(c).not.toBe(a);
    expect(await argon2.verify(b, "pass-admin-1")).toBe(true);
    expect(await argon2.verify(c, "pass-operator-1")).toBe(true);
  });

  it("hashSeedPasswordFresh 每次新鹽，不走快取", async () => {
    const a = await hashSeedPasswordFresh("pass-operator-1");
    const b = await hashSeedPasswordFresh("pass-operator-1");
    expect(a).not.toBe(b);
    expect(await argon2.verify(a, "pass-operator-1")).toBe(true);
    expect(await argon2.verify(b, "pass-operator-1")).toBe(true);
  });
});
