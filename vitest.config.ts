import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const GUARD_REAL_KILL = fileURLToPath(new URL("./scripts/test/guard-real-kill.cjs", import.meta.url));

// 核心邏輯覆蓋率清單（契約、回放、簽名、授權）。路徑不存在時不計；程式出現即納入 70% 門檻。
// 之後加 packages/gate（回放）、簽名等，在此擴充。
export const CORE_COVERAGE_INCLUDE = [
  "packages/contracts/src/**/*.ts",
  "apps/control-api/src/**/*.ts", // 管理面全部產品碼（成案、判定 tick、自動上榜、熔斷…；A 組 11-09 補入，原本只有 auth／authz）
  "apps/control-api/src/auth/**/*.ts",
  "apps/control-api/src/session/**/*.ts",
  "apps/control-api/src/authz/**/*.ts",
  "apps/control-api/src/roles/**/*.ts",
  // console 邏輯核心（PM 裁示；純 view 的 *.tsx 不納入，見 docs/ci/coverage.md）
  "apps/console/src/api.ts", // API client 錯誤處理（401/404/429）
  "apps/console/src/roles.ts", // 權限／路由閘門（accessFor 等）
  "apps/console/src/theme/theme.ts", // 主題 localStorage＋預設值
  "apps/console/src/auth/idleTimer.ts", // 客戶端閒置自動登出計時
  "apps/console/src/auth/session.ts", // session／login outcome 純邏輯
  "apps/console/src/routing/guards.ts", // 路由 probe／API 閘門
  "apps/console/src/theme/roving.ts", // ThemeSwitch 鍵盤 roving
  "apps/console/src/review/**/*.ts", // 第 3 階段黑白名單審核決策邏輯（自動納入）
  "apps/console/src/review/whitelistActions.ts", // C1：白名單頁載入／送出／錯誤對應（上一行已涵蓋，明列以便審查）
  "apps/console/src/review/thresholdActions.ts", // C1：判定設定門檻載入／儲存（同上）
];
// E2E（Playwright）不在 vitest 內跑
const E2E = ["**/e2e/**", "**/*.e2e.*", "**/node_modules/**", "**/dist/**"];
export default defineConfig({
  test: {
    execArgv: ["--require", GUARD_REAL_KILL],
    passWithNoTests: false,
    projects: [
      { extends: true, test: { name: "node", environment: "node", exclude: [...E2E, "packages/flow-store/**"], testTimeout: 60_000, hookTimeout: 60_000, // 與 apps/control-api/vitest.config.ts 一致（Postgres 啟動）
        include: ["packages/*/{src,test}/**/*.test.ts", "scripts/test/**/*.test.ts"] } },
      // flow-store 的 CREATE INDEX CONCURRENTLY 會等資料庫內所有交易；檔案間不並行以免與持鎖測試死結
      { extends: true, test: { name: "flow-store", environment: "node", exclude: E2E, testTimeout: 60_000, hookTimeout: 60_000,
        fileParallelism: false, maxWorkers: 1, include: ["packages/flow-store/{src,test}/**/*.test.ts"] } },
      // control-api 測試共用同一個拋棄式 Postgres（DATABASE_URL），檔案間不並行以免互相污染
      { extends: true, test: { name: "control-api", environment: "node", exclude: E2E, testTimeout: 60_000, hookTimeout: 60_000,
        fileParallelism: false, include: ["apps/control-api/{src,test}/**/*.test.ts"] } },
      // sensor-ingest 測試用獨立 schema（sensor_ingest_test），與 control-api 共用同一 DATABASE_URL 但不互相清表
      { extends: true, test: { name: "sensor-ingest", environment: "node", exclude: E2E, testTimeout: 60_000, hookTimeout: 60_000,
        fileParallelism: false, include: ["apps/sensor-ingest/{src,test}/**/*.test.ts"] } },
      { extends: true, test: { name: "console", environment: "jsdom", exclude: E2E,
        include: ["apps/console/{src,test}/**/*.test.{ts,tsx}"] } },
    ],
    coverage: {
      provider: "v8",
      include: CORE_COVERAGE_INCLUDE,
      exclude: ["**/*.test.*", "**/*.d.ts"],
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: process.env.SD_COVERAGE_DIR || "reports/coverage",
      reportOnFailure: true,
      thresholds: { lines: 70, branches: 70, functions: 70, statements: 70 },
    },
  },
});
