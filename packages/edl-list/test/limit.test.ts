import { describe, expect, it } from "vitest";
import { row, run } from "./helpers.js";

describe("EDL 清單：超過上限仍回全部合格列，不截斷", () => {
  it.fails("列數大於呼叫端上限時 overLimit 為 true，仍回每一合格列", () => {
    const entries = [row("203.0.113.1/32"), row("203.0.113.2/32"), row("203.0.113.3/32")];
    const got = run(entries, [], 2);
    expect(got.overLimit).toBe(true);
    expect(got.lines).toEqual(["203.0.113.1/32", "203.0.113.2/32", "203.0.113.3/32"]);
    expect(got.body).toBe("203.0.113.1/32\n203.0.113.2/32\n203.0.113.3/32\n");
  });

  it.fails("列數等於上限不算超過；空清單 body 為空字串", () => {
    const two = run([row("203.0.113.1/32"), row("203.0.113.2/32")], [], 2);
    expect(two.overLimit).toBe(false);
    expect(two.lines).toHaveLength(2);
    const empty = run([], [], 0);
    expect(empty).toEqual({ body: "", lines: [], overLimit: false });
  });
});
