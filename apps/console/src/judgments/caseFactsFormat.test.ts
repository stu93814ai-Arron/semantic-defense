import { describe, expect, it } from "vitest";
import { fullCaseFacts, singleFlowCaseFacts } from "../../test/helpers/caseFactsFixtures";
import {
  formatBytes,
  formatDstVariety,
  formatFlowCounts,
  formatIntervalMs,
  formatIntervals,
  formatTimeWindow,
  formatTraffic,
} from "./caseFactsFormat";

describe("formatTimeWindow（台北時間 Asia/Taipei）", () => {
  it("同日顯示 YYYY-MM-DD HH:mm ～ HH:mm", () => {
    expect(formatTimeWindow("2026-12-26T02:00:00Z", "2026-12-26T02:05:00Z")).toBe("2026-12-26 10:00 ～ 10:05");
  });

  it("跨日顯示 YYYY-MM-DD HH:mm ～ YYYY-MM-DD HH:mm", () => {
    expect(formatTimeWindow("2026-12-26T15:58:00Z", "2026-12-26T16:03:00Z")).toBe(
      "2026-12-26 23:58 ～ 2026-12-27 00:03",
    );
  });
});

describe("formatFlowCounts", () => {
  it("套用千分位", () => {
    expect(formatFlowCounts(1234, 56789)).toBe("1,234 筆連線 · 56,789 封包");
    expect(formatFlowCounts(1, 0)).toBe("1 筆連線 · 0 封包");
  });
});

describe("formatIntervalMs 與 formatIntervals", () => {
  it("< 1000ms 顯示 X ms，>= 1000ms 顯示 X.X s", () => {
    expect(formatIntervalMs(0)).toBe("0 ms");
    expect(formatIntervalMs(999)).toBe("999 ms");
    expect(formatIntervalMs(1000)).toBe("1.0 s");
    expect(formatIntervalMs(1250)).toBe("1.3 s");
    expect(formatIntervalMs(12340)).toBe("12.3 s");
  });

  it("flow_count >= 2 且有值回傳中位／最短／最長；單筆連線回傳 null", () => {
    expect(formatIntervals(fullCaseFacts())).toBe("中位 420 ms · 最短 15 ms · 最長 1.3 s");
    expect(formatIntervals(singleFlowCaseFacts())).toBeNull();
    expect(formatIntervals({ ...fullCaseFacts(), flow_count: 1 })).toBeNull();
  });
});

describe("formatBytes 與 formatTraffic（1024 進位）", () => {
  it("B 取整數，KB／MB／GB 至多 1 位小數", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024 * 1024)).toBe("1 MB");
    expect(formatBytes(2_621_440)).toBe("2.5 MB");
    expect(formatBytes(1024 ** 3)).toBe("1 GB");
    expect(formatBytes(Math.round(1.25 * 1024 ** 3))).toBe("1.3 GB");
  });

  it("組合上傳與下載文案", () => {
    expect(formatTraffic(1536, 2_621_440)).toBe("上傳 1.5 KB · 下載 2.5 MB");
  });
});

describe("formatDstVariety", () => {
  it("顯示 IP／埠／應用變化數", () => {
    expect(formatDstVariety(3, 2, 4)).toBe("3 個 IP · 2 個埠 · 4 個應用");
    expect(formatDstVariety(1200, 64, 15)).toBe("1,200 個 IP · 64 個埠 · 15 個應用");
  });
});
