import { describe, expect, it } from "vitest";
import { classifyFlowSummary, FLOW_SUMMARY_ERROR } from "./flowSummaryApi";

describe("classifyFlowSummary", () => {
  it("接受合法摘要", () => {
    expect(classifyFlowSummary(200, { received: 2, last_received_at: "2026-12-27T07:00:00.000Z" })).toEqual({
      status: "ok",
      value: { received: 2, last_received_at: "2026-12-27T07:00:00.000Z" },
    });
    expect(classifyFlowSummary(200, { received: 0, last_received_at: null }).status).toBe("ok");
  });

  it("拒絕錯誤狀態或畸形本文", () => {
    expect(classifyFlowSummary(403, { received: 1, last_received_at: null })).toEqual({
      status: "err",
      message: FLOW_SUMMARY_ERROR,
    });
    expect(classifyFlowSummary(200, { received: -1, last_received_at: null }).status).toBe("err");
    expect(classifyFlowSummary(200, { received: 1 }).status).toBe("err");
  });
});
