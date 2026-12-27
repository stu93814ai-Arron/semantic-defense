import { describe, expect, it } from "vitest";
import { NOW, PAST, allow, row, run } from "./helpers.js";

describe("EDL 清單：未到期白名單 CIDR 包含則排除", () => {
  it.fails("白名單比黑名單寬時，被包含的主機與 CIDR 都不列入", () => {
    const got = run(
      [row("203.0.113.10/32"), row("203.0.113.0/24"), row("198.51.100.7/32")],
      [allow("203.0.113.0/24")],
    );
    expect(got.lines).toEqual(["198.51.100.7/32"]);
  });

  it.fails("白名單更窄或只部分重疊時，黑名單 CIDR 仍列入", () => {
    const got = run(
      [row("203.0.113.0/24"), row("198.51.100.0/24")],
      [allow("203.0.113.10/32"), allow("198.51.100.0/25")],
    );
    expect(got.lines).toEqual(["198.51.100.0/24", "203.0.113.0/24"]);
  });

  it.fails("到期白名單（expires_at <= now）不排除任何項目；expires_at 為 null 仍排除", () => {
    const expired = run([row("203.0.113.10/32")], [allow("203.0.113.0/24", NOW)]);
    expect(expired.lines).toEqual(["203.0.113.10/32"]);
    const past = run([row("203.0.113.10/32")], [allow("203.0.113.0/24", PAST)]);
    expect(past.lines).toEqual(["203.0.113.10/32"]);
    const live = run([row("203.0.113.10/32")], [allow("203.0.113.0/24", null)]);
    expect(live.lines).toEqual([]);
  });

  it.fails("IPv6：較寬白名單包含 /128 與 /64；不同位址族不互相排除", () => {
    const got = run(
      [row("2001:db8::1/128"), row("2001:db8::/64"), row("203.0.113.10/32")],
      [allow("2001:db8::/32")],
    );
    expect(got.lines).toEqual(["203.0.113.10/32"]);
  });
});
