import type { FastifyRequest } from "fastify";

/**
 * 管理面寫入的來源檢查（資安提出；全域寫入方法檢查留給強化切片）：Sec-Fetch-Site 有值時只接受
 * same-origin／none；Origin 有值時必須等於自身來源（scheme + Host）。兩者皆無＝非瀏覽器管理用戶端，放行。
 * 行為與原先只掛在自動上榜 PUT 的函式相同。
 */
export function sameOriginRequest(req: FastifyRequest): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  return origin === undefined || origin === `${req.protocol}://${req.headers.host ?? ""}`;
}
