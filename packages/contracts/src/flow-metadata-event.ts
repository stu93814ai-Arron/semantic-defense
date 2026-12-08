import { z } from "zod";
import { Id, NonNegInt, Port, Rfc3339, SingleIp } from "./primitives.js";
import { isLdhHostname } from "./tls-sni.js";

/**
 * PLAN-ADDENDUM-MONITOR §3 流量中繼資料事件（strict）。
 * 必填缺欄、未知鍵，或不合法的可省略 TLS 欄位，整份拒絕（總召 12/2 15:02 裁示）。
 * tls_sni／tls_server_cert_sha256 可省略；第一版只存放，不計分。
 */
export const FlowMetadataEventSchema = z.strictObject({
  flow_id: z.uuid(),
  app_id: Id,
  ts: Rfc3339,
  src_ip: SingleIp,
  dst_ip: SingleIp,
  src_port: Port,
  dst_port: Port,
  protocol: z.enum(["tcp", "udp"]),
  bytes_in: NonNegInt,
  bytes_out: NonNegInt,
  packets: NonNegInt,
  duration_ms: NonNegInt,
  tls_sni: z.string().refine(isLdhHostname, { message: "ldh" }).optional(),
  tls_server_cert_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

export type FlowMetadataEvent = z.infer<typeof FlowMetadataEventSchema>;
