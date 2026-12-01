/* eslint-disable @typescript-eslint/no-require-imports -- --require 預載的 CJS hook，不能改成 import */
"use strict";

const { ChildProcess } = require("node:child_process");

const realProcessKill = process.kill;
const realUnderscoreKill = process._kill;
const realChildKill = ChildProcess.prototype.kill;
const realChildSpawn = ChildProcess.prototype.spawn;
const allowSelf = process.env.SD_KILL_ALLOW === "self";
const owned = new WeakMap();

function isOwnPid(pid) {
  return pid === process.pid && Number.isInteger(pid) && pid > 0;
}

function signalName(signal) {
  return signal === undefined ? "SIGTERM" : String(signal);
}

function refuse(signal, pid) {
  throw new Error(`refusing ${signalName(signal)} to ${String(pid)}`);
}

function decision(pid, signal) {
  if (signal === 0 || signal === "0") return "probe";
  if (allowSelf && isOwnPid(pid)) return "self";
  return "refuse";
}

function wrapProcessKill(real) {
  return function guardedProcessKill(pid, signal) {
    const why = decision(pid, signal);
    if (why === "probe") return real.call(process, pid, 0);
    if (why === "self") return real.call(process, pid, signal);
    refuse(signal, pid);
  };
}

function lockPid(child, mark) {
  if (mark.pid != null) return;
  const pid = child.pid;
  if (typeof pid === "number" && pid > 0) mark.pid = pid;
}

function remember(child) {
  if (!child || owned.has(child)) return;
  const mark = { pid: null };
  owned.set(child, mark);
  lockPid(child, mark);
  if (typeof child.once === "function") child.once("spawn", () => { lockPid(child, mark); });
}

function stillRunning(child) {
  return !!child && child.exitCode === null && child.signalCode === null;
}

function trackedPid(mark, pid) {
  return !!mark && mark.pid != null && pid === mark.pid;
}

function guardChildKill(signal) {
  const mark = this && owned.get(this);
  const pid = this && this.pid;
  if (mark && mark.pid == null && pid == null) return false;
  // 已結束只讓「追蹤中且 pid 沒被改」變成不殺。沒有追蹤或 pid 對不上仍拒絕。
  if (!trackedPid(mark, pid)) refuse(signal, pid);
  if (!stillRunning(this)) return false;
  return realChildKill.call(this, signal);
}

function guardedChildSpawn() {
  const result = realChildSpawn.apply(this, arguments);
  remember(this);
  return result;
}

process.kill = wrapProcessKill(realProcessKill);
process._kill = wrapProcessKill(realUnderscoreKill);
ChildProcess.prototype.kill = guardChildKill;
ChildProcess.prototype.spawn = guardedChildSpawn;

const workerThreads = require("node:worker_threads");

function argvHasGuard(argv) {
  for (const item of argv) {
    if (String(item).includes("guard-real-kill.cjs")) return true;
  }
  return false;
}

function withGuardArgv(argv) {
  const next = ["--require", __filename];
  for (const item of argv) next.push(String(item));
  return next;
}

function guardedWorkerOptions(options) {
  const base = options && typeof options === "object" ? options : null;
  const ownsArgv = !!base && Object.prototype.hasOwnProperty.call(base, "execArgv");
  const given = ownsArgv ? base.execArgv : process.execArgv;
  const argv = Array.isArray(given) ? given : [];
  if (argvHasGuard(argv)) return options;
  const execArgv = withGuardArgv(argv);
  if (!base) return { execArgv };
  return { ...base, execArgv };
}

function installWorkerGuard() {
  const RealWorker = workerThreads.Worker;
  if (!RealWorker || RealWorker.name === "GuardedWorker") return;
  function GuardedWorker(filename, options) {
    return new RealWorker(filename, guardedWorkerOptions(options));
  }
  Object.setPrototypeOf(GuardedWorker, RealWorker);
  GuardedWorker.prototype = RealWorker.prototype;
  workerThreads.Worker = GuardedWorker;
}

installWorkerGuard();
