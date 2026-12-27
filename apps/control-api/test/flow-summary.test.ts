import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createFlowTables, insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { buildApp, seedPhase2Fixtures, type ControlApi } from "./helpers/app.js";
import { requireDatabaseUrl } from "./helpers/pg.js";
import { cookieHeader, login } from "./helpers/session.js";

let app: ControlApi;

afterEach(async () => {
  if (app) await app.close();
});

async function boot(): Promise<void> {
  app = await buildApp({
    idleTimeoutMs: 60_000,
    databaseUrl: requireDatabaseUrl(),
    judgeIntervalMs: 0,
    alertDeliverIntervalMs: 0,
  });
  await seedPhase2Fixtures(app);
}

async function cookieFor(username: string, password: string): Promise<string> {
  const r = await login(app, { username, password });
  expect(r.status).toBe(200);
  return r.cookie!;
}

describe("GET /api/flows/summary", () => {
  it("尚無 flow_events 時回 0 筆；值班與管理員可讀，應用負責人 403，匿名 401", async () => {
    await boot();
    const op = await cookieFor("operator1", "pass-operator-1");
    const admin = await cookieFor("admin1", "pass-admin-1");
    const owner = await cookieFor("owner1", "pass-owner-1");
    const empty = { received: 0, last_received_at: null };
    expect((await app.inject({ method: "GET", url: "/api/flows/summary", headers: cookieHeader(op) })).json()).toEqual(empty);
    expect((await app.inject({ method: "GET", url: "/api/flows/summary", headers: cookieHeader(admin) })).json()).toEqual(empty);
    expect((await app.inject({ method: "GET", url: "/api/flows/summary", headers: cookieHeader(owner) })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/flows/summary" })).statusCode).toBe(401);
  });

  it("有流量時只回筆數與最近接收時間，不含 IP", async () => {
    await boot();
    await createFlowTables(app.db);
    const receivedAt = 1_700_000_000_000;
    await insertFlowEvents(app.db, [{
      sensorId: "sensor-1",
      receivedAt,
      flow: {
        flow_id: randomUUID(),
        app_id: "app-1",
        ts: new Date(receivedAt).toISOString(),
        src_ip: "10.20.30.77",
        dst_ip: "10.20.40.10",
        src_port: 40000,
        dst_port: 443,
        protocol: "tcp",
        bytes_in: 1,
        bytes_out: 0,
        packets: 1,
        duration_ms: 20,
      },
    }]);
    const admin = await cookieFor("admin1", "pass-admin-1");
    const res = await app.inject({ method: "GET", url: "/api/flows/summary", headers: cookieHeader(admin) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: 1, last_received_at: new Date(receivedAt).toISOString() });
    expect(res.body).not.toContain("10.20.30.77");
    expect(res.body).not.toContain("10.20.40.10");
  });
});
