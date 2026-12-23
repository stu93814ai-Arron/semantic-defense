/**
 * 測試只經由此面匯入實作。buildApp 來自 app.ts；
 * seedPhase2Fixtures 直接來自 seed-phase2.ts（生產 app 不轉出）。
 * 本檔不含業務邏輯；組態契約見 test/README.md。
 */
import {
  buildApp as buildAppImpl,
  type BuildAppOptions as ImplBuildAppOptions,
  type ControlApi,
} from "../../src/app.js";
import { seedPhase2Fixtures } from "../../test-support/seed-phase2.js";
import { hashSeedPassword } from "../../test-support/seed-password-hash.js";

export type { ControlApi };
export { hashSeedPassword, seedPhase2Fixtures };

/**
 * 測試／實作共用組態。
 * - `databaseUrl`：接真實 Postgres（通常 `process.env.DATABASE_URL`，由 with-pg.mjs 提供）
 * - `now`：注入 epoch ms，供滑動閒置決定性測試
 * - `management`：僅綁管理平面 host/port（平面分離）；不得另開 ingress／流量 listener
 * 實作須把上列納入正式 BuildAppOptions；此處先以轉型呼叫，讓紅燈測試可編譯。
 */
export type BuildAppOptions = ImplBuildAppOptions & {
  databaseUrl?: string;
  now?: () => number;
  /** 管理平面 listen；port 0 = 系統指派。傳入時 buildApp 回傳前須已 listening。 */
  management?: { host: string; port: number };
  beforeReady?: (app: ControlApi) => void | Promise<void>;
};

/**
 * 測試預設 logger:false（CI log 不灌 request log）；要驗 log 的測試自行注入 `logger: { stream }`。
 * 判定 tick 預設關閉（judgeIntervalMs:0），要驗排程的測試自行開；其餘直接呼叫 runJudgeTick。
 */
export async function buildApp(
  opts: BuildAppOptions = {},
): Promise<ControlApi> {
  return buildAppImpl({ logger: false, judgeIntervalMs: 0, alertDeliverIntervalMs: 0, ...opts } as ImplBuildAppOptions);
}
