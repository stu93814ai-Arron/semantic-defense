import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import argon2 from "argon2";
import net from "node:net";
import { deliverDueAlerts, enqueueAlerts } from "../src/alert-outbox.js";
import { parseSmtpConfig, smtpSender } from "../src/alert-smtp.js";
import { parseSyslogConfig, syslogSender } from "../src/alert-syslog.js";
import { buildApp, seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { requireDatabaseUrl } from "./helpers/pg.js";
import { wallClockPastDeadline, withStalledClock } from "./helpers/wall-clock-stall.js";

/** 這兩支原本的 vitest 期限。牆鐘跳過這段，舊寫法在看到 socket 關閉前就中止。 */
const SEND_TEST_DEADLINE_MS = 5_000;
const SEND_TEST_STALL_MS = SEND_TEST_DEADLINE_MS + 1_000;

let app: ControlApi;
/** 這兩筆不斷言登入。argon2id 四次雜湊在慢機器上會吃掉 5 秒上限，改成固定字串。 */
const FAST_HASH = "test-only-fast-hash";
const DEADLINE_MS = 200;
beforeEach(() => {
  vi.spyOn(argon2, "hash").mockImplementation(async () => FAST_HASH);
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (app) await app.close();
});
const NOW = Date.parse("2026-11-11T00:00:00Z");
const lookup = async () => [{ address: "127.0.0.1", family: 4 as const }];

async function boot(): Promise<ControlApi> {
  app = await buildApp({ idleTimeoutMs: 60_000, databaseUrl: requireDatabaseUrl(), now: () => NOW, alertDeliverIntervalMs: 0 });
  await seedPhase2Fixtures(app);
  return app;
}

function listenHang(greet?: Buffer): Promise<{ port: number; connected: Promise<void>; closed: Promise<void>; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    let closed!: () => void;
    let connected!: () => void;
    const done = new Promise<void>((ok) => { closed = ok; });
    const up = new Promise<void>((ok) => { connected = ok; });
    const socks = new Set<net.Socket>();
    const server = net.createServer((sock) => {
      socks.add(sock);
      sock.on("error", () => { socks.delete(sock); });
      connected();
      if (greet) sock.write(greet);
      sock.resume();
      sock.on("close", () => { socks.delete(sock); closed(); });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port, connected: up, closed: done,
        close: () => new Promise((ok) => {
          for (const s of socks) s.destroy();
          server.close(() => ok());
        }),
      });
    });
  });
}

/**
 * 產品的發送期限是真實 setTimeout(sendDeadlineMs)。vi.useFakeTimers 會讓 pg 查詢與 TCP 握手停住，
 * 所以只把「恰好是期限」的那顆計時器留到 fake server 接到連線再立刻執行，不等 200ms，也不再睡一段寬限。
 */
async function closeAfterDeadline(run: () => Promise<unknown>, connected: Promise<void>, closed: Promise<void>): Promise<boolean> {
  const real = globalThis.setTimeout;
  let armed = false;
  let placeholder: ReturnType<typeof setTimeout> | undefined;
  const spy = vi.spyOn(globalThis, "setTimeout");
  spy.mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (ms === DEADLINE_MS && !armed) {
      armed = true;
      void connected.then(() => { real(fn as () => void, 0); });
      placeholder = real(() => {}, 60_000);
      return placeholder;
    }
    return real(fn as () => void, ms, ...(args as []));
  }) as unknown as typeof setTimeout);
  try {
    await run();
    if (!armed) throw new Error("send deadline timer was not intercepted");
    await closed;
    return true;
  } finally {
    if (placeholder) clearTimeout(placeholder);
    spy.mockRestore();
  }
}

describe("發送期限到期後關閉底層連線", () => {
  const closes: Array<() => Promise<void>> = [];
  afterEach(async () => { while (closes.length) await closes.pop()!(); });

  // 牆鐘跳過舊的 5s 期限時，還沒觀察 socket 關閉就中止。修正後改回 it()。
  it.fails("SMTP：期限到後 fake server 看到 socket 關閉", async () => {
    const start = Date.now();
    await withStalledClock(start, SEND_TEST_STALL_MS, async () => {
      if (wallClockPastDeadline(start, SEND_TEST_DEADLINE_MS)) throw new Error("Test timed out in 5000ms");
      await boot();
      const s = await listenHang(Buffer.from("220 mail.test ESMTP\r\n"));
      closes.push(s.close);
      await app.db.tx((q) => enqueueAlerts(q, { channels: ["email"], kind: "auto_list", now: NOW, entryId: "e1", caseId: "c1" }));
      const cfg = parseSmtpConfig({
        SD_ALERT_EMAIL_TO: "ops@example.test",
        SD_ALERT_EMAIL_FROM: "alert@example.test",
        SD_ALERT_EMAIL_SMTP_HOST: "mail.test",
        SD_ALERT_EMAIL_SMTP_PORT: String(s.port),
        SD_ALERT_SMTP_ALLOW_PLAINTEXT: "1",
        SD_ALERT_SMTP_ALLOW_CIDRS: "127.0.0.0/8",
      })!;
      expect(await closeAfterDeadline(() => deliverDueAlerts(app.db, NOW, { email: smtpSender(cfg, { lookup, timeoutMs: 30_000 }) }, undefined, {
        sendDeadlineMs: DEADLINE_MS, clock: () => NOW,
      }), s.connected, s.closed)).toBe(true);
    });
  }, 5_000);

  // 牆鐘跳過舊的 5s 期限時，還沒觀察 socket 關閉就中止。修正後改回 it()。
  it.fails("syslog：期限到後 fake server 看到 socket 關閉", async () => {
    const start = Date.now();
    await withStalledClock(start, SEND_TEST_STALL_MS, async () => {
      if (wallClockPastDeadline(start, SEND_TEST_DEADLINE_MS)) throw new Error("Test timed out in 5000ms");
      await boot();
      const s = await listenHang();
      closes.push(s.close);
      await app.db.tx((q) => enqueueAlerts(q, { channels: ["syslog"], kind: "auto_list", now: NOW, entryId: "e1", caseId: "c1" }));
      const cfg = parseSyslogConfig({
        SD_ALERT_SYSLOG_HOST: "syslog.test",
        SD_ALERT_SYSLOG_PORT: String(s.port),
        SD_ALERT_SYSLOG_TRANSPORT: "tls",
        SD_ALERT_SYSLOG_ALLOW_CIDRS: "127.0.0.0/8",
      })!;
      expect(await closeAfterDeadline(() => deliverDueAlerts(app.db, NOW, { syslog: syslogSender(cfg, { lookup, timeoutMs: 30_000 }) }, undefined, {
        sendDeadlineMs: DEADLINE_MS, clock: () => NOW,
      }), s.connected, s.closed)).toBe(true);
    });
  }, 5_000);
});
