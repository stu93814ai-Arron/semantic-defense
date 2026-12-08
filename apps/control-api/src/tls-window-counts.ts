import type { Queryable } from "./db.js";

/**
 * 案件窗內的 SNI／憑證計數（總召 12/2 15:02 裁示）。
 * 只回筆數。原文與指紋留在這個函式裡，不進 intent／摘要／回傳值。
 * 兩欄不齊時 tallies 為 null，呼叫端省略三個計數。
 * src_ip 用 sd_flow_src_inet 比較，不在 WHERE 直接轉型：Postgres 不保證先過濾再轉型。
 * 函式吞掉非法字與 zone；IPv4-mapped 折成內嵌 v4 後再比。$3 維持參數。
 */

export type TlsTallies = { rows: number; missing: number; hosts: number; certs: number };

export type WindowFactRow = {
  app_id: string;
  sensor_id: string;
  dst_port: number | string;
  bytes_out: number | string;
  packets: number | string;
  duration_ms: number | string;
};

type RawRow = WindowFactRow & { host?: string | null; fp?: string | null };

const SNI_COL = "tls_sni";
const CERT_COL = "tls_server_cert_sha256";

function pairKey(sensorId: string, appId: string): string {
  return JSON.stringify([sensorId, appId]);
}

function windowSql(withTls: boolean): string {
  const tls = withTls ? `, ${SNI_COL} AS host, ${CERT_COL} AS fp` : "";
  return `SELECT app_id, sensor_id, dst_port, bytes_out, packets, duration_ms${tls}
    FROM flow_events WHERE ts_ms >= $1 AND ts_ms < $2
      AND sd_flow_src_inet(src_ip) = sd_flow_src_inet($3)`;
}

async function tlsColumnsReady(q: Queryable): Promise<boolean> {
  const found = await q.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'flow_events'
       AND column_name IN ($1, $2)`,
    [SNI_COL, CERT_COL],
  );
  const names = new Set(found.rows.map((row) => row.column_name));
  return names.has(SNI_COL) && names.has(CERT_COL);
}

function factOf(row: RawRow): WindowFactRow {
  return {
    app_id: row.app_id, sensor_id: row.sensor_id, dst_port: row.dst_port,
    bytes_out: row.bytes_out, packets: row.packets, duration_ms: row.duration_ms,
  };
}

/** 空字串與 NULL 都算沒有 SNI，不計入相異數，這樣全缺時比例為 1、相異數為 0。 */
function tally(rows: readonly RawRow[]): TlsTallies {
  const hosts = new Set<string>();
  const certs = new Set<string>();
  let missing = 0;
  for (const row of rows) {
    if (typeof row.host === "string" && row.host.length > 0) hosts.add(row.host);
    else missing += 1;
    if (typeof row.fp === "string" && row.fp.length > 0) certs.add(row.fp);
  }
  return { rows: rows.length, missing, hosts: hosts.size, certs: certs.size };
}

function matched(rows: readonly RawRow[], keys: ReadonlySet<string>): RawRow[] {
  return rows.filter((row) => keys.has(pairKey(row.sensor_id, row.app_id)));
}

/** 同一批列同時產出事實與計數，避免兩次查詢對不齊。欄不齊則不讀原文。 */
export async function readCaseWindow(
  q: Queryable,
  address: string,
  start: number,
  end: number,
  keys: ReadonlySet<string>,
): Promise<{ rows: WindowFactRow[]; tallies: TlsTallies | null }> {
  const ready = await tlsColumnsReady(q);
  const found = await q.query<RawRow>(windowSql(ready), [start, end, address]);
  const rows = matched(found.rows, keys);
  return { rows: rows.map(factOf), tallies: ready ? tally(rows) : null };
}
