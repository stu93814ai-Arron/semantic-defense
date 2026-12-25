type Obj = Record<string, unknown>;

/** BlocklistEntry 合法 fixture，供 entry／snapshot 契約測試共用。 */
export const blocklistEntryBase = (): Obj => ({
  entry_id: "550e8400-e29b-41d4-a716-446655440000",
  ip: "203.0.113.10",
  source: "manual",
  confidence: 0.9,
  case_id: "660e8400-e29b-41d4-a716-446655440001",
  created_at: "2026-11-05T12:00:00.000Z",
  expires_at: "2026-11-06T12:00:00.000Z",
  approved_by: "admin1",
  approved_at: "2026-11-05T12:30:00.000Z",
  revoked_at: null,
});
