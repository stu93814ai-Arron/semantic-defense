import { describe, expect, it } from "vitest";
import { FUTURE, NOW, PAST, row, run } from "./helpers.js";

describe("EDL 清單：只收核准或自動上榜、未到期、未撤回", () => {
  it.fails("source 為 manual 或 auto、revoked_at 為 null、expires_at > now 才列入", () => {
    const got = run([
      row("203.0.113.10/32"),
      row("198.51.100.7/32", { source: "auto" }),
    ]);
    expect(got.lines).toEqual(["198.51.100.7/32", "203.0.113.10/32"]);
  });

  it.fails("revoked_at 非 null 不列入", () => {
    const got = run([
      row("203.0.113.10/32", { revoked_at: PAST }),
      row("198.51.100.7/32"),
    ]);
    expect(got.lines).toEqual(["198.51.100.7/32"]);
  });

  it.fails("expires_at <= now 視為到期，不列入；剛過 now 仍列入", () => {
    const got = run([
      row("203.0.113.10/32", { expires_at: NOW }),
      row("203.0.113.11/32", { expires_at: PAST }),
      row("203.0.113.12/32", { expires_at: FUTURE }),
    ]);
    expect(got.lines).toEqual(["203.0.113.12/32"]);
  });

  it.fails("source 不是 manual 或 auto 不列入", () => {
    const got = run([
      row("203.0.113.10/32", { source: "pending" }),
      row("198.51.100.7/32", { source: "auto" }),
    ]);
    expect(got.lines).toEqual(["198.51.100.7/32"]);
  });
});
