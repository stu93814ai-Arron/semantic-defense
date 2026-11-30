import { resolve } from "node:path";

export const GUARD_REAL_KILL = resolve(__dirname, "guard-real-kill.cjs");

/** 只轉呼叫 ChildProcess.kill。放行與否由 guard 依它追蹤的物件決定。 */
export function stopChild(
  child: { kill(signal?: NodeJS.Signals | number): boolean },
  signal?: NodeJS.Signals | number,
): boolean {
  return child.kill(signal);
}

export function guardedNodeArgs(args: readonly string[]): string[] {
  return ["--require", GUARD_REAL_KILL, ...args];
}

export function guardEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const flag = `--require ${GUARD_REAL_KILL}`;
  const prev = next.NODE_OPTIONS ?? "";
  if (prev.includes("guard-real-kill.cjs")) return next;
  next.NODE_OPTIONS = prev ? `${prev} ${flag}` : flag;
  return next;
}
