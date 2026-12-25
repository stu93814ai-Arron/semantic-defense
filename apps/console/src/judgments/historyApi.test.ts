import { afterEach, describe, expect, it, vi } from "vitest";
import { JUDGMENTS_PATHS } from "@semantic-defense/contracts/browser";
import { apiGet } from "../api";
import {
  adviceStatusMeta,
  classifyJudgmentHistory,
  fetchJudgmentHistory,
  outcomeMeta,
} from "./historyApi";
import { makeHistoryItem } from "../../test/helpers/b4Fixtures";

vi.mock("../api", () => ({
  apiGet: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe("outcomeMeta 與 adviceStatusMeta 標籤對照", () => {
  it("四種 outcome 對應繁中文案與語意色調 token", () => {
    expect(outcomeMeta("approved")).toEqual({ label: "已核准", tone: "success" });
    expect(outcomeMeta("rejected")).toEqual({ label: "已駁回", tone: "danger" });
    expect(outcomeMeta("expired")).toEqual({ label: "已到期", tone: "neutral" });
    expect(outcomeMeta("auto_listed")).toEqual({ label: "自動上榜", tone: "info" });
  });

  it("advice_status 為 ok 或缺席時不回傳額外標籤，其餘四種對應正確文案與色調", () => {
    expect(adviceStatusMeta(undefined)).toBeNull();
    expect(adviceStatusMeta("ok")).toBeNull();
    expect(adviceStatusMeta("timeout")).toEqual({ label: "AI 逾時", tone: "warning" });
    expect(adviceStatusMeta("invalid")).toEqual({ label: "AI 回應異常", tone: "warning" });
    expect(adviceStatusMeta("unavailable")).toEqual({ label: "AI 暫時無法使用", tone: "neutral" });
    expect(adviceStatusMeta("not_ready")).toEqual({ label: "AI 尚未產生建議", tone: "neutral" });
  });
});

describe("classifyJudgmentHistory 與 fetchJudgmentHistory（fail-closed）", () => {
  it("200 且符合 JudgmentHistoryListSchema 回傳 ready", () => {
    const item = makeHistoryItem();
    expect(classifyJudgmentHistory(200, { items: [item] })).toEqual({
      kind: "ready",
      items: [item],
    });
  });

  it("401 與 403 分別分類為未登入與權限不足", () => {
    expect(classifyJudgmentHistory(401, null)).toEqual({ kind: "auth", text: "未登入" });
    expect(classifyJudgmentHistory(403, null)).toEqual({ kind: "auth", text: "權限不足" });
  });

  it("非 200 狀態碼 fail-closed 回傳載入失敗", () => {
    expect(classifyJudgmentHistory(500, { items: [] })).toEqual({
      kind: "fail",
      text: "無法載入判斷紀錄",
    });
  });

  it("200 但不符契約（含禁止欄位 resolved_by 或非法 outcome）fail-closed 回傳格式錯誤", () => {
    const forbidden = { ...makeHistoryItem(), resolved_by: "op1" };
    expect(classifyJudgmentHistory(200, { items: [forbidden] })).toEqual({
      kind: "fail",
      text: "回應格式不符契約",
    });
    expect(classifyJudgmentHistory(200, { items: [{ ...makeHistoryItem(), outcome: "unknown" }] })).toEqual({
      kind: "fail",
      text: "回應格式不符契約",
    });
    expect(classifyJudgmentHistory(200, null)).toEqual({
      kind: "fail",
      text: "回應格式不符契約",
    });
  });

  it("fetchJudgmentHistory 呼叫 JUDGMENTS_PATHS.judgmentsHistory 且 reject 時 fail-closed", async () => {
    vi.mocked(apiGet).mockResolvedValueOnce({ status: 200, data: { items: [] } });
    const ok = await fetchJudgmentHistory();
    expect(apiGet).toHaveBeenCalledWith(JUDGMENTS_PATHS.judgmentsHistory);
    expect(ok).toEqual({ kind: "ready", items: [] });

    vi.mocked(apiGet).mockRejectedValueOnce(new Error("network"));
    const failed = await fetchJudgmentHistory();
    expect(failed).toEqual({ kind: "fail", text: "無法載入判斷紀錄" });
  });
});
