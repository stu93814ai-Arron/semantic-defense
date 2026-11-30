/* eslint-disable @typescript-eslint/no-require-imports -- --require 預載的 CJS hook，不能改成 import */
"use strict";

const { ChildProcess } = require("node:child_process");
const signals = require("node:os").constants.signals;

const realProcessKill = process.kill;
const realUnderscoreKill = process._kill;
const realChildKill = ChildProcess.prototype.kill;
const allowSelf = process.env.SD_KILL_ALLOW === "self";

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

function guardChildKill(signal) {
  const pid = this && this.pid;
  const why = decision(pid, signal);
  if (why === "probe") return realChildKill.call(this, 0);
  if (why === "self") return realChildKill.call(this, signal);
  refuse(signal, pid);
}

process.kill = wrapProcessKill(realProcessKill);
process._kill = wrapProcessKill(realUnderscoreKill);
ChildProcess.prototype.kill = guardChildKill;

function namedSignal(name) {
  if (name === "SIGKILL") return signals.SIGKILL;
  if (name === "SIGTERM") return signals.SIGTERM;
  if (name === "SIGSTOP") return signals.SIGSTOP;
  if (name === "SIGINT") return signals.SIGINT;
  if (name === "SIGHUP") return signals.SIGHUP;
  return 0;
}

function signalNumber(signal) {
  if (signal === 0 || signal === "0") return 0;
  if (typeof signal === "number") return signal;
  const num = namedSignal(signalName(signal));
  if (!num) throw new Error(`unknown signal ${signalName(signal)}`);
  return num;
}

function rawKill(pid, signal) {
  const err = realUnderscoreKill.call(process, pid, signalNumber(signal));
  if (!err) return true;
  const error = new Error(`kill ${signalName(signal)} to ${pid} failed`);
  error.errno = err;
  throw error;
}

globalThis[Symbol.for("semantic-defense.realKill")] = rawKill;
