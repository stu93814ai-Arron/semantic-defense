/* eslint-disable @typescript-eslint/no-require-imports -- node -e 以 CJS 跑的探針，不能改成 import */
/* eslint-disable security/detect-non-literal-fs-filename -- 只讀測試自己設的 SD_FAKE_KILL_LOG */
"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");

function hit(child, signal) {
  try {
    const value = signal === "omit" ? child.kill() : child.kill(signal);
    return { ok: true, value: value };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
}

function exited(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => { child.once("exit", () => resolve()); });
}

(async () => {
  const ended = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await exited(ended);
  const signaled = spawn(process.execPath, ["-e", "process.kill(process.pid, 'SIGKILL')"], { stdio: "ignore" });
  await exited(signaled);
  const missing = spawn("/no/such/sd-kill-guard-bin", { stdio: "ignore" });
  await new Promise((resolve) => { missing.once("error", () => resolve()); });
  const logPath = process.env.SD_FAKE_KILL_LOG;
  const before = logPath && fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  const body = {
    ended: hit(ended, "SIGKILL"),
    endedOmit: hit(ended, "omit"),
    endedProbe: hit(ended, 0),
    signaled: hit(signaled, "SIGTERM"),
    missing: hit(missing, "SIGKILL"),
    endedExit: ended.exitCode,
    endedSignal: ended.signalCode,
    signaledExit: signaled.exitCode,
    signaledSignal: signaled.signalCode,
    missingPid: missing.pid == null ? null : missing.pid,
    missingExit: missing.exitCode,
  };
  const after = logPath && fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  body.log = after.slice(before.length);
  process.stdout.write(JSON.stringify(body));
})().catch((err) => {
  process.stderr.write(String((err && err.stack) || err));
  process.exit(1);
});
