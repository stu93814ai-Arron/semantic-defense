// 必跑測試：跑兩次。只有同一筆一輪 failed、另一輪 passed 才寫入 .ci/flaky.json。
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { formatPartial } from "./live-report.mjs";

export function discardReport(out) {
  rmSync(out, { force: true });
}

/** 非成功且 numFailedTests 為 0，或可解釋的 FLAKY 筆數對不上報告失敗數，就判失敗。 */
export function round2ExitContradicts(exitFail, reportOk, numFailedTests, explained = 0) {
  if (!exitFail && reportOk === true) return false;
  const reported = Number(numFailedTests) || 0;
  if (reported === 0) return true;
  return explained !== reported;
}

/** 本輪 failed、另一輪 passed、且已標成 FLAKY 的筆數。對不到的失敗不算。 */
export function flakyExplainedCount(thisRound, otherRound, flaky) {
  let n = 0;
  for (const [name, status] of thisRound) {
    if (status !== "failed") continue;
    if (flaky.has(name) && otherRound.get(name) === "passed") n += 1;
  }
  return n;
}

/** 檔案路徑加完整測試名稱。同名不同檔不算同一筆。 */
export function failureIdentity(file, fullName) {
  const name = String(file ?? "").replace(`${process.cwd()}/`, "");
  return `${name} > ${fullName}`;
}

function reportShapeBad(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) return true;
  return !Array.isArray(report.testResults);
}

function hookMessage(file) {
  return typeof file.message === "string" && file.message.trim() !== "";
}

function suiteLevelFailure(report) {
  for (const file of report.testResults) {
    if (!file || file.status !== "failed") continue;
    if (hookMessage(file)) return true;
    const rows = Array.isArray(file.assertionResults) ? file.assertionResults : [];
    if (!rows.some((row) => row && row.status === "failed")) return true;
  }
  return false;
}

function failedIdentities(report) {
  const ids = [];
  for (const file of report.testResults) {
    const rows = Array.isArray(file && file.assertionResults) ? file.assertionResults : [];
    for (const row of rows) {
      if (row && row.status === "failed") ids.push(failureIdentity(file.name, row.fullName));
    }
  }
  return ids;
}

function explainedFailures(report, otherRound, flaky) {
  const ids = failedIdentities(report);
  let explained = 0;
  for (const id of ids) {
    if (flaky.has(id) && otherRound.get(id) === "passed") explained += 1;
  }
  return { seen: ids.length, explained };
}

/** 非成功時，逐筆以檔案＋完整名稱對上 FLAKY 才放行。suite 錯誤一律失敗。 */
export function round2ReportFails(exitFail, report, otherRound, flaky) {
  if (reportShapeBad(report) || suiteLevelFailure(report)) return true;
  if (!exitFail && report.success === true) return false;
  const reported = Number(report.numFailedTests) || 0;
  if (reported === 0) return true;
  const detail = explainedFailures(report, otherRound, flaky);
  return detail.seen !== reported || detail.explained !== reported;
}

function readJson(path) {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 路徑是固定報告檔或測試暫存
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function runMark(startedAt) {
  return `run-${startedAt}`;
}

function belongsToRun(path, startedAt) {
  return String(path).includes(runMark(startedAt));
}

function startedThisRun(startTime, startedAt) {
  return typeof startTime === "number" && Number.isFinite(startTime) && startTime >= startedAt;
}

function isThisRun(path, startedAt, startTime) {
  return startedThisRun(startTime, startedAt) || belongsToRun(path, startedAt);
}

function fileExists(path) {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 路徑是固定報告檔或測試暫存
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** 報告不存在、解析失敗，或 startTime 與路徑都不是這輪，都不是這輪的結果。 */
export function loadRoundReport(path, startedAt) {
  if (!fileExists(path)) return { ok: false, reason: "missing" };
  const report = readJson(path);
  if (!report || typeof report !== "object" || Array.isArray(report)) return { ok: false, reason: "parse" };
  if (!isThisRun(path, startedAt, report.startTime)) return { ok: false, reason: "stale" };
  return { ok: true, report };
}

/** 未處理錯誤筆數檔。讀不到、解析失敗，或 startTime 與路徑都不是這輪，都不是這輪的結果。 */
export function loadUnhandled(path, startedAt) {
  if (!fileExists(path)) return { ok: false, reason: "missing", count: 0 };
  const body = readJson(path);
  const count = body && body.count;
  if (!Number.isInteger(count) || count < 0) return { ok: false, reason: "parse", count: 0 };
  if (!isThisRun(path, startedAt, body.startTime)) return { ok: false, reason: "stale", count: 0 };
  return { ok: true, count };
}

export function unhandledFails(loaded) {
  return !loaded || loaded.ok !== true || loaded.count > 0;
}

function statusMap(report) {
  const m = new Map();
  const files = Array.isArray(report.testResults) ? report.testResults : [];
  for (const f of files) {
    const rows = Array.isArray(f && f.assertionResults) ? f.assertionResults : [];
    for (const t of rows) m.set(failureIdentity(f.name, t.fullName), t.status);
  }
  return m;
}

function loadSpawnedRound(out, unhandledOut, suiteOut, startedAt, exitFail) {
  const loaded = loadRoundReport(out, startedAt);
  const unhandled = loadUnhandled(unhandledOut, startedAt);
  const suite = loadUnhandled(suiteOut, startedAt);
  if (!loaded.ok) return { m: new Map(), exitFail: true, ok: false, numFailedTests: 0, report: null, unhandled, suite, startedAt };
  const r = loaded.report;
  return { m: statusMap(r), exitFail, ok: r.success, numFailedTests: Number(r.numFailedTests) || 0, report: r, unhandled, suite, startedAt };
}

export function run(i, cov, spawnSyncFn) {
  const startedAt = Date.now();
  const out = `reports/vitest-run${i}.json`;
  const unhandledOut = `reports/unhandled-run${i}.json`;
  const suiteOut = `reports/suite-run${i}.json`;
  const coverageDir = `reports/coverage-${runMark(startedAt)}`;
  discardReport(out);
  discardReport(unhandledOut);
  discardReport(suiteOut);
  const args = ["scripts/with-pg.mjs", "npx", "vitest", "run", "--reporter=json", "--reporter=./scripts/vitest-live-reporter.mjs", `--outputFile=${out}`];
  if (cov) args.push("--coverage");
  let exitFail = false;
  const env = { ...process.env, UNHANDLED_REPORT: unhandledOut, SUITE_REPORT: suiteOut, SD_COVERAGE_DIR: coverageDir };
  const spawn = spawnSyncFn ?? execFileSync;
  try { spawn("node", args, { stdio: "inherit", env }); } catch { exitFail = true; }
  return loadSpawnedRound(out, unhandledOut, suiteOut, startedAt, exitFail);
}

function isFlakyPair(left, right) {
  return (left === "failed" && right === "passed") || (left === "passed" && right === "failed");
}

/** 只有同一筆一輪 failed、另一輪 passed 才是 FLAKY。缺席與 skipped 留在失敗清單。 */
export function classifyRounds(round1, round2) {
  const flaky = [];
  const failed = [];
  const keys = new Set([...round1.keys(), ...round2.keys()]);
  for (const key of keys) {
    const left = round1.get(key);
    const right = round2.get(key);
    if (isFlakyPair(left, right)) flaky.push(key);
    else if (left !== "passed" || right !== "passed") failed.push(key);
  }
  return { flaky, failed };
}

function finish(a, b) {
  const { flaky: names, failed } = classifyRounds(a.m, b.m);
  const flaky = new Set(names);
  const total = a.m.size - [...a.m.keys()].filter((k) => flaky.has(k)).length;
  return { flaky, failed, total };
}

function pctMeets(bucket, floor) {
  return Boolean(bucket) && typeof bucket.pct === "number" && Number.isFinite(bucket.pct) && bucket.pct >= floor;
}

function summaryShapeBad(summary) {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return true;
  return !summary.total || typeof summary.total !== "object";
}

/** 摘要缺、壞、少欄位，或 pct 不是達標的數字，都算覆蓋率不足。 */
export function coverageBelow(summary, floor = 70) {
  if (summaryShapeBad(summary)) return true;
  const total = summary.total;
  if (!pctMeets(total.lines, floor) || !pctMeets(total.statements, floor)) return true;
  return !pctMeets(total.functions, floor) || !pctMeets(total.branches, floor);
}

function ownStat(path) {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- reports 或測試暫存底下的覆蓋率目錄
    return lstatSync(path);
  } catch {
    return null;
  }
}

function isOldCoverageRun(name, keep) {
  return name.startsWith("coverage-run-") && name !== keep;
}

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NONBLOCK;

function closeQuiet(fd) {
  try { closeSync(fd); } catch { /* 已關 */ }
}

function fstatFn(hooks) {
  if (hooks && typeof hooks.fstat === "function") return hooks.fstat;
  return fstatSync;
}

/** 開到的必須是 lstat 當時那個目錄。對不上或開不起來就回 null，呼叫端不刪。 */
function openSameDirectory(reportsDir, root, fstat) {
  let fd = null;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 比對 lstat 的 dev/ino，換掉就不刪
    fd = openSync(reportsDir, DIR_FLAGS);
    const st = fstat(fd);
    if (st.dev !== root.dev || st.ino !== root.ino || !st.isDirectory()) {
      closeQuiet(fd);
      return null;
    }
    return fd;
  } catch {
    if (fd !== null) closeQuiet(fd);
    return null;
  }
}

function removeTree(path) {
  const st = ownStat(path);
  if (!st) return;
  if (st.isSymbolicLink()) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 目錄內的連結只卸掉，不刪目標
    unlinkSync(path);
    return;
  }
  let dir = false;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 不是連結才跟隨，看目標是不是目錄
    dir = statSync(path).isDirectory();
  } catch {
    return;
  }
  if (!dir) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 一般檔，realpath 仍是自己
      unlinkSync(realpathSync(path));
    } catch { /* 已消失 */ }
    return;
  }
  let names;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 已確認這層不是 symlink
    names = readdirSync(path);
  } catch {
    return;
  }
  for (const name of names) removeTree(`${path}/${name}`);
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 清完內容才卸這個目錄
    rmdirSync(realpathSync(path));
  } catch { /* 已消失 */ }
}

function removeCoverageEntry(path, st) {
  try {
    if (st.isSymbolicLink()) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 只卸這個連結，不刪目標
      unlinkSync(path);
      return;
    }
    if (!st.isDirectory()) return;
    removeTree(path);
  } catch {
    /* 已消失 */
  }
}

function discardNames(dir, keep) {
  let names;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 目錄 fd，不是當時的路徑字串
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!isOldCoverageRun(name, keep)) continue;
    const target = `${dir}/${name}`;
    const st = ownStat(target);
    if (st) removeCoverageEntry(target, st);
  }
}

/** 讀完這輪摘要後呼叫。只刪這個目錄底下其他 coverage-run-*。目錄本身或項目是 symlink 時不跟著刪。 */
export function discardOldCoverageRuns(reportsDir, keepStartedAt, hooks) {
  const root = ownStat(reportsDir);
  if (!root || root.isSymbolicLink()) return;
  const fd = openSameDirectory(reportsDir, root, fstatFn(hooks));
  if (fd === null) return;
  try {
    discardNames(`/proc/self/fd/${fd}`, `coverage-${runMark(keepStartedAt)}`);
  } finally {
    closeQuiet(fd);
  }
}

/** 摘要不存在、解析失敗，或 startTime 與路徑都不是這輪，都不是這輪的結果。 */
export function loadCoverageSummary(path, startedAt) {
  if (!fileExists(path)) return { ok: false, reason: "missing" };
  const summary = readJson(path);
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return { ok: false, reason: "parse" };
  if (!isThisRun(path, startedAt, summary.startTime)) return { ok: false, reason: "stale" };
  return { ok: true, summary };
}

export function round1ExitMessage(summaryIsFail, exitIsFail) {
  if (summaryIsFail) return "覆蓋率低於 70% 門檻";
  if (exitIsFail) return "第 1 輪退出碼非 0";
  return "";
}

function unexplainedExit(runResult, failed, summaryFail) {
  if (summaryFail || failed.length > 0) return false;
  return Boolean(runResult.exitFail) && [...runResult.m.values()].every((status) => status === "passed");
}

function exitNotes(summaryFail, exitFail, round1Unhandled, round2Unhandled, total) {
  const notes = [];
  const exitNote = round1ExitMessage(summaryFail, exitFail);
  if (exitNote) notes.push(`❌ ${exitNote}`);
  if (round1Unhandled) notes.push("❌ 第 1 輪有未處理錯誤");
  if (round2Unhandled) notes.push("❌ 第 2 輪有未處理錯誤");
  if (total === 0) notes.push("❌ 沒有任何必跑測試");
  return notes;
}

function loadRoundCoverage(runResult, coveragePath) {
  if (coveragePath) return loadCoverageSummary(coveragePath, runResult.startedAt);
  const loaded = loadCoverageSummary(`reports/coverage-${runMark(runResult.startedAt)}/coverage-summary.json`, runResult.startedAt);
  discardOldCoverageRuns("reports", runResult.startedAt);
  return loaded;
}

/** 第 1 輪未處理錯誤、覆蓋率不足、suite 或 hook 錯誤都獨立失敗，不會被 FLAKY 吸收。 */
export function gateStops(flags) {
  if (flags.unhandled || flags.coverageFail || flags.suiteFail) return true;
  return flags.failedCount > 0 || flags.total === 0 || flags.round2Lie;
}

function suiteOutcome(a, b) {
  const suiteJson = Boolean(a.report) && !reportShapeBad(a.report) && suiteLevelFailure(a.report);
  const round1Suite = suiteJson || unhandledFails(a.suite);
  const round2Suite = unhandledFails(b.suite);
  return { suiteFail: round1Suite || round2Suite, round1Suite, round2Suite };
}

function appendSuiteNotes(notes, outcome) {
  if (outcome.round1Suite) notes.push("❌ 第 1 輪有 suite 或 hook 錯誤");
  if (outcome.round2Suite) notes.push("❌ 第 2 輪有 suite 或 hook 錯誤");
}

export function judge(a, b, coveragePath) {
  const { flaky, failed, total } = finish(a, b);
  const coverage = loadRoundCoverage(a, coveragePath);
  const summaryFail = !coverage.ok || coverageBelow(coverage.summary);
  const exitFail = unexplainedExit(a, failed, summaryFail);
  const round1Unhandled = unhandledFails(a.unhandled);
  const round2Unhandled = unhandledFails(b.unhandled);
  const unhandled = round1Unhandled || round2Unhandled;
  const suite = suiteOutcome(a, b);
  const suiteFail = suite.suiteFail;
  const notes = exitNotes(summaryFail, exitFail, round1Unhandled, round2Unhandled, total);
  appendSuiteNotes(notes, suite);
  const explained = flakyExplainedCount(b.m, a.m, flaky);
  const byReport = round2ReportFails(b.exitFail, b.report, a.m, flaky);
  const byCount = round2ExitContradicts(b.exitFail, b.ok, b.numFailedTests, explained);
  const round2Lie = byReport || byCount;
  if (round2Lie) notes.push("❌ 第 2 輪退出碼非 0 或報告不是成功，且失敗沒有全部對上 FLAKY");
  const stop = gateStops({ failedCount: failed.length, coverageFail: summaryFail || exitFail, unhandled, suiteFail, total, round2Lie });
  return { flaky, failed, total, notes, stop };
}

/** 報告缺就回 1。否則依 judge.stop 回 0 或 1，並把 FLAKY 排序寫進 .ci/flaky.json。 */
export function settleMain(a, b, io) {
  if (!a.report || !b.report) {
    io.error(formatPartial(io.reportDir));
    io.log("❌ 第 2 輪報告不存在、解析失敗，或是開跑前的舊檔");
    return 1;
  }
  const outcome = judge(a, b, io.coveragePath);
  io.writeFile(".ci/flaky.json", JSON.stringify([...outcome.flaky].sort(), null, 2) + "\n");
  for (const name of outcome.flaky) io.log(`⚠️  FLAKY（已移出必跑清單，須修好再放回）：${name}`);
  for (const name of outcome.failed) io.log(`❌ 必跑測試失敗：${name}`);
  io.log(`必跑測試：${outcome.total} 筆，失敗 ${outcome.failed.length}，FLAKY ${outcome.flaky.size}`);
  for (const line of outcome.notes) io.log(line);
  return outcome.stop ? 1 : 0;
}

function main() {
  mkdirSync("reports", { recursive: true }); mkdirSync(".ci", { recursive: true });
  const code = settleMain(run(1, true), run(2, false), {
    reportDir: "reports",
    error: (msg) => console.error(msg),
    log: (msg) => console.log(msg),
    writeFile: writeFileSync,
  });
  process.exit(code);
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (entry === import.meta.url) main();
