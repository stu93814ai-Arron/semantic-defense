import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { CASE_SOURCE_PATH, CaseSourceResponseSchema } from "@semantic-defense/contracts";
import { DUTY_ROLES, type Role } from "./auth.js";
import { readCaseSource } from "./case-source.js";
import type { Db } from "./db.js";
import { pathOnly, SERVER_ERROR_BODY } from "./errors.js";

/**
 * GET /api/cases/:caseId/source（值班與平台管理員，只讀，不寫稽核）。
 * 非小寫 UUID：400 請求格式錯誤，不查庫、不回顯。查無案件：404 case_not_found。
 * 已結案仍可查。送出前驗證契約，不過就固定 500。log 只記 method 與 path。
 */
const OPERATOR: Role[] = DUTY_ROLES;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CASE_NOT_FOUND = Object.freeze({ error: "case_not_found" });
const BAD_REQUEST = Object.freeze({ error: "請求格式錯誤" });

type CaseParams = { Params: { caseId: string } };

async function sendSource(db: Db, req: FastifyRequest<CaseParams>, reply: FastifyReply): Promise<unknown> {
  const id = req.params.caseId;
  if (!UUID_RE.test(id)) return reply.code(400).send(BAD_REQUEST);
  const body = await readCaseSource(db, id);
  if (!body) return reply.code(404).send(CASE_NOT_FOUND);
  const parsed = CaseSourceResponseSchema.safeParse(body);
  if (!parsed.success) {
    req.log.error({ method: req.method, url: pathOnly(req.url) }, "案件來源資訊回應未過契約");
    return reply.code(500).send(SERVER_ERROR_BODY);
  }
  return parsed.data;
}

export function registerCaseSourceRoutes(app: FastifyInstance, db: Db): void {
  app.get<CaseParams>(CASE_SOURCE_PATH, { config: { roles: OPERATOR } }, (req, reply) => sendSource(db, req, reply));
}
