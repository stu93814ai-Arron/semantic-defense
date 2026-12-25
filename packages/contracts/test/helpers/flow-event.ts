type Obj = Record<string, unknown>;

/** FlowMetadataEvent 合法最小 fixture，供契約測試共用。 */
export const flowEventBase = (): Obj => ({
  flow_id: "550e8400-e29b-41d4-a716-446655440000",
  app_id: "orders-app",
  ts: "2026-11-05T12:00:00.000Z",
  src_ip: "192.0.2.10",
  dst_ip: "198.51.100.20",
  src_port: 51234,
  dst_port: 443,
  protocol: "tcp",
  bytes_in: 0,
  bytes_out: 0,
  packets: 0,
  duration_ms: 0,
});
