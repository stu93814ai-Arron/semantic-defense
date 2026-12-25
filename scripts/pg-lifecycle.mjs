import { rmSync } from "node:fs";

/** postgres 脫離 with-pg 的程序群組，GNU timeout 的 TERM 才不會先把它關機。 */
export function spawnDetachedPostmaster(orig) {
  return function spawnDetached(command, args, options) {
    const name = String(command).split("/").pop();
    const flags = Array.isArray(args) ? args : [];
    const postmaster = name === "postgres" && flags.includes("-D");
    const opts = postmaster ? { ...options, detached: true } : options;
    return orig.call(this, command, args, opts);
  };
}

/** embedded-postgres 的 exit-hook 會在 TERM 當下 pg.stop()，快照還沒寫完。 */
export function dropSigtermListeners() {
  process.removeAllListeners("SIGTERM");
}

function childGone(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

export function waitChild(child, ms) {
  if (childGone(child)) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
}

export const STOP_MS = 5000;

function killErrorCode(err) {
  if (!err || typeof err.code !== "string" || err.code === "") return "無";
  return err.code;
}

function noteKillError(pid, err) {
  if (killErrorCode(err) === "ESRCH") return;
  process.stderr.write(`清理行程失敗：pid ${pid}，錯誤碼 ${killErrorCode(err)}\n`);
}

export function killProcessGroup(pid, signal) {
  // 沒有 pid 不是清理失敗：沒有行程要確認。
  if (!pid) return true;
  try {
    process.kill(-pid, signal);
    return true;
  } catch (err) {
    noteKillError(-pid, err);
    // 非 ESRCH 失敗關閉：不退回殺單一 pid。ESRCH 視為已結束，仍改試單一 pid，並回 true。
    if (killErrorCode(err) !== "ESRCH") return false;
    try {
      process.kill(pid, signal);
    } catch (one) {
      noteKillError(pid, one);
    }
    return true;
  }
}

export async function stopWithin(stop, pid, ms = STOP_MS, kill = killProcessGroup) {
  let timer;
  let failed = false;
  let rejected = false;
  let escalated = false;
  const limited = new Promise((resolve) => {
    timer = setTimeout(() => {
      escalated = true;
      failed = kill(pid, "SIGKILL") === false;
      resolve();
    }, ms);
  });
  const stopped = new Promise((resolve) => {
    Promise.resolve().then(() => stop()).then(
      () => resolve(),
      () => { rejected = true; resolve(); },
    );
  });
  await Promise.race([stopped, limited]);
  clearTimeout(timer);
  // stop() 拒絕代表還沒確認行程結束。逾時路徑若已送過 SIGKILL 就不重送。
  // 裁示：補送後群組殺回傳不是 false 算已停止（已送出、ESRCH、或沒有 pid），與逾時路徑相同。
  // 只有回 false（訊號沒送出，行程可能還在）才回報失敗，呼叫端才不會刪資料夾。
  if (rejected && !escalated) failed = kill(pid, "SIGKILL") === false;
  return !failed;
}

const STOP_NOTE_MAX = 200;

// 目前不遮蔽，理由：內容不含敏感資料
// 截到 200 個 UTF-16 碼元，只留完整字素，不切開組合字、ZWJ 或代理對。
function clipStopNote(text) {
  if (text.length <= STOP_NOTE_MAX) return text;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let kept = "";
  for (const { segment } of segmenter.segment(text)) {
    if (kept.length + segment.length > STOP_NOTE_MAX) break;
    kept += segment;
  }
  return kept;
}

function stopErrorNote(err) {
  if (err == null) return "";
  const raw = typeof err.message === "string" && err.message !== "" ? err.message : String(err);
  const text = raw.replace(/\s+/g, " ").trim();
  const clipped = clipStopNote(text);
  return `，錯誤 ${clipped || "無"}`;
}

function watchStop(stop, box) {
  return () => Promise.resolve().then(() => stop()).then((value) => value, (err) => {
    box.err = err;
    throw err;
  });
}

/** undefined／null 不能當結束碼：process.exit(undefined) 會變成 0。0 與其他數字保留。 */
export function explicitRunCode(code) {
  if (code === undefined || code === null) return 1;
  return code;
}

/** 子行程不是 0 就保留原結束碼。清理失敗不能讓整個行程以 0 結束。 */
export function codeAfterCleanup(runCode, stopped) {
  if (stopped === false && runCode === 0) return 1;
  return runCode;
}

export async function stopAndRemove(originalStop, dir, pid) {
  const box = {};
  const stop = watchStop(originalStop, box);
  const stopped = await stopWithin(stop, pid);
  if (stopped === false) {
    process.stderr.write(`清理資料夾略過：行程 pid ${pid} 未確認結束${stopErrorNote(box.err)}\n`);
    return false;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
  return true;
}

export function armClusterTerm(ctx) {
  let started = false;
  process.on("SIGTERM", () => {
    if (started) return;
    started = true;
    void (async () => {
      await waitChild(ctx.getChild(), 3000);
      await ctx.shutdown();
      ctx.exit(143);
    })();
  });
}
