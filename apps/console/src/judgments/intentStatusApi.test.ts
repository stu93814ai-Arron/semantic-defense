import { afterEach, describe, expect, it, vi } from "vitest";
import { JUDGMENTS_PATHS } from "@semantic-defense/contracts/browser";
import { apiGet } from "../api";
import { classifyIntentStatus, fetchIntentStatus } from "./intentStatusApi";
import {
  makeDisabledIntentStatus,
  makeEnabledFakeIntentStatus,
} from "../../test/helpers/b4Fixtures";

vi.mock("../api", () => ({
  apiGet: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe("classifyIntentStatus 與 fetchIntentStatus（fail-closed）", () => {
  it("200 且符合 IntentStatusSchema（enabled: true / false）回傳 ok", () => {
    const fakeStatus = makeEnabledFakeIntentStatus();
    expect(classifyIntentStatus(200, fakeStatus)).toEqual({
      status: "ok",
      value: fakeStatus,
    });
    const disabled = makeDisabledIntentStatus();
    expect(classifyIntentStatus(200, disabled)).toEqual({
      status: "ok",
      value: disabled,
    });
  });

  it("非 200 或不符 schema（含多餘欄位）fail-closed 回傳固定錯誤", () => {
    expect(classifyIntentStatus(403, null)).toEqual({
      status: "err",
      message: "AI 引擎狀態無法取得",
    });
    expect(classifyIntentStatus(500, { enabled: true })).toEqual({
      status: "err",
      message: "AI 引擎狀態無法取得",
    });
    expect(classifyIntentStatus(200, { enabled: true, extra: 1 })).toEqual({
      status: "err",
      message: "AI 引擎狀態無法取得",
    });
    expect(classifyIntentStatus(200, null)).toEqual({
      status: "err",
      message: "AI 引擎狀態無法取得",
    });
  });

  it("fetchIntentStatus 呼叫 JUDGMENTS_PATHS.intentStatus 且 reject 時 fail-closed", async () => {
    const enabled = makeEnabledFakeIntentStatus();
    vi.mocked(apiGet).mockResolvedValueOnce({ status: 200, data: enabled });
    expect(await fetchIntentStatus()).toEqual({ status: "ok", value: enabled });
    expect(apiGet).toHaveBeenCalledWith(JUDGMENTS_PATHS.intentStatus);

    vi.mocked(apiGet).mockRejectedValueOnce(new Error("offline"));
    expect(await fetchIntentStatus()).toEqual({
      status: "err",
      message: "AI 引擎狀態無法取得",
    });
  });
});
