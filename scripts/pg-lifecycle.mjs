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
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch (err) {
    noteKillError(-pid, err);
    // 非 ESRCH 失敗關閉：不退回殺單一 pid。ESRCH 視為已結束，仍改試單一 pid。
    if (killErrorCode(err) !== "ESRCH") return false;
    try {
      process.kill(pid, signal);
    } catch (one) {
      noteKillError(pid, one);
    }
  }
}

export async function stopWithin(stop, pid, ms = STOP_MS, kill = killProcessGroup) {
  let timer;
  const limited = new Promise((resolve) => {
    timer = setTimeout(() => {
      kill(pid, "SIGKILL");
      resolve();
    }, ms);
  });
  const stopped = Promise.resolve().then(() => stop()).catch(() => {});
  await Promise.race([stopped, limited]);
  clearTimeout(timer);
}

export async function stopAndRemove(stop, dir, pid) {
  await stopWithin(stop, pid);
  if (dir) rmSync(dir, { recursive: true, force: true });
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
