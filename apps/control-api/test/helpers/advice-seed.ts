import { randomUUID } from "node:crypto";
import type { FlowMetadataEvent, IntentModelOutput } from "@semantic-defense/contracts";
import { insertFlowEvents } from "@semantic-defense/flow-store/testing";
import { accumulateCase, upsertCaseHit } from "../../src/cases.js";
import type { ControlApi } from "./app.js";
import { T0 } from "./judge.js";

const SENSOR = "sensor-1";
const APP = "app-1";

export function adviceIp(n: number): string {
  return `64.0.113.${n}`;
}

export async function resetAdviceRows(app: ControlApi): Promise<void> {
  await app.db.exec(
    "TRUNCATE TABLE blacklist_cases, case_hits, blocklist_entries, audit_events, flow_events, judge_cursor RESTART IDENTITY CASCADE",
  );
}

export async function pinCaseId(app: ControlApi, from: string, to: string): Promise<string> {
  await app.db.query("UPDATE blacklist_cases SET case_id = $1 WHERE case_id = $2", [to, from]);
  return to;
}

export async function openBare(app: ControlApi, ip: string): Promise<string> {
  const row = await app.db.tx((q) => accumulateCase(q, { ip, confidence: 0.6, late: false }, T0));
  return row.case_id;
}

export async function openFlow(app: ControlApi, ip: string): Promise<string> {
  const id = await openBare(app, ip);
  await app.db.tx((q) => upsertCaseHit(q, {
    src_ip: ip, sensor_id: SENSOR, app_id: APP, window_start: T0,
    confidence: 0.6, ontime_confidence: 0.6,
  }, T0));
  const flow: FlowMetadataEvent = {
    flow_id: randomUUID(), app_id: APP, ts: new Date(T0).toISOString(), src_ip: ip, dst_ip: "10.0.0.1",
    src_port: 40000, dst_port: 443, protocol: "tcp", bytes_in: 1, bytes_out: 10, packets: 4, duration_ms: 1000,
  };
  const n = await insertFlowEvents(app.db, [{ sensorId: SENSOR, receivedAt: T0, flow }]);
  if (n !== 1) throw new Error("flow insert");
  return id;
}

export const NOTE = "這是測試用的固定說明不含網址";

export const OK_OUTPUT: IntentModelOutput = {
  model_score: 0.5,
  intent_class: "unknown",
  recommend_list: true,
  suggested_ttl_hours: 12,
  explanation: [NOTE],
};
