/* eslint-disable security/detect-non-literal-fs-filename -- 測試讀同目錄 ci-lock-race.test.ts，路徑來自 import.meta.url */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MONO_JUMP_ELAPSED_LIMIT_MS,
  MONO_JUMP_WALL_MS,
  monoNow,
} from "./helpers/mono-clock.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("monoNow 單調鐘", () => {
  it("只假 Date 時，Date.now 向前跳 90s，monoNow 耗時仍小於 9000", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const wall = Date.now();
    const started = monoNow();
    vi.setSystemTime(wall + MONO_JUMP_WALL_MS);
    expect(Date.now() - wall).toBeGreaterThanOrEqual(MONO_JUMP_WALL_MS);
    expect(monoNow() - started).toBeLessThan(MONO_JUMP_ELAPSED_LIMIT_MS);
  });

  it("monoNow 會前進，不得回傳常數", async () => {
    const started = monoNow();
    await new Promise((r) => setTimeout(r, 25));
    expect(monoNow()).toBeGreaterThan(started);
  });

  it("只假 Date 時 performance.now 仍前進，不被 90s 牆鐘跳動帶走", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const perf = performance.now();
    const wall = Date.now();
    await new Promise((r) => setTimeout(r, 25));
    vi.setSystemTime(wall + MONO_JUMP_WALL_MS);
    expect(Date.now() - wall).toBeGreaterThanOrEqual(MONO_JUMP_WALL_MS);
    expect(performance.now() - perf).toBeGreaterThan(10);
    expect(performance.now() - perf).toBeLessThan(MONO_JUMP_ELAPSED_LIMIT_MS);
  });

  it("牆鐘跳動 elapsed 門檻維持 9000，90s 跳動不得被放寬後的門檻放過", () => {
    const src = readFileSync(new URL("./ci-lock-race.test.ts", import.meta.url), "utf8");
    expect(MONO_JUMP_ELAPSED_LIMIT_MS).toBe(9_000);
    expect(MONO_JUMP_WALL_MS).toBe(90_000);
    expect(MONO_JUMP_WALL_MS).not.toBeLessThan(MONO_JUMP_ELAPSED_LIMIT_MS);
    expect(src).toContain("expect(monoNow() - started).toBeLessThan(9_000)");
    expect(src).not.toContain("toBeLessThan(900000)");
    expect(src).not.toContain("toBeLessThan(900_000)");
  });

  it("case ③ 只假 Date 且牆鐘向前跳 90s", () => {
    const src = readFileSync(new URL("./ci-lock-race.test.ts", import.meta.url), "utf8");
    const from = src.indexOf('describe("③');
    const to = src.indexOf('describe("④');
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const block = src.slice(from, to);
    expect(block).toContain('vi.useFakeTimers({ toFake: ["Date"] })');
    expect(block).toContain("vi.setSystemTime(wall + 90_000)");
  });

  it("case ④ 只假 Date 且牆鐘向前跳 90s", () => {
    const src = readFileSync(new URL("./ci-lock-race.test.ts", import.meta.url), "utf8");
    const from = src.indexOf('describe("④');
    const to = src.indexOf('describe("⑤');
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const block = src.slice(from, to);
    expect(block).toContain('vi.useFakeTimers({ toFake: ["Date"] })');
    expect(block).toContain("vi.setSystemTime(wall + 90_000)");
  });

  it("expectWaitSurvivesWallJump 會把牆鐘向前跳", () => {
    const src = readFileSync(new URL("./ci-lock-race.test.ts", import.meta.url), "utf8");
    const start = src.indexOf("async function expectWaitSurvivesWallJump");
    const end = src.indexOf('describe("牆鐘跳動不得把短耗時判成逾時"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(src.slice(start, end)).toContain("vi.setSystemTime(");
  });
});
