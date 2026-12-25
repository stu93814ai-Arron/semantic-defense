/** n／u 低於成案下限時共用的埠與區間欄位。 */
export const belowCaseFloorPorts = {
  n: 4,
  u: 2,
  port_ranges: { well_known: 4, registered: 0, dynamic: 0 },
  top_dst_ports: [
    { port: 443, count: 2 },
    { port: 80, count: 2 },
  ],
};

/** n＝0 時共用的零值統計欄位。 */
export const zeroCaseCounts = {
  n: 0,
  u: 0,
  s: 0,
  h: false,
  top_dst_ports: [] as { port: number; count: number }[],
  port_ranges: { well_known: 0, registered: 0, dynamic: 0 },
  bytes_out: { min: 0, median: 0, max: 0 },
  packets: { min: 0, median: 0, max: 0 },
};
