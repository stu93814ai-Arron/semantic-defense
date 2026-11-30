import { expect, it } from "vitest";

it("flow-store worker 的 execArgv 預載 guard", () => {
  expect(process.execArgv.join(" ")).toContain("guard-real-kill.cjs");
});
