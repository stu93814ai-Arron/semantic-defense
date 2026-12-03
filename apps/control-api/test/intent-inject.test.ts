import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp, type BuildAppOptions } from "./helpers/app.js";
import { requireDatabaseUrl } from "./helpers/pg.js";

/**
 * S2：intentModel 只供測試注入，沿用 autoListEnabled 的 NODE_ENV=test 閘門。
 * 省略則停用。不改既有路由與既有 expect。
 */

const REFUSE = "意圖模型的測試注入（intentModel）只能在 NODE_ENV=test 使用，拒絕啟動";

function readModel(app: object): unknown {
  if (!("intentModel" in app)) return undefined;
  return (app as { intentModel?: unknown }).intentModel;
}

function withModel(model: object | undefined): BuildAppOptions {
  const opts: BuildAppOptions = { databaseUrl: requireDatabaseUrl() };
  if (model) Object.assign(opts, { intentModel: model });
  return opts;
}

async function boot(model: object | undefined): Promise<string> {
  try {
    const app = await buildApp(withModel(model));
    await app.close();
    return "started";
  } catch (err: unknown) {
    return err instanceof Error ? err.message : "unknown";
  }
}

describe("buildApp intentModel 注入", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("不傳 intentModel 時，NODE_ENV=production 仍啟動", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await boot(undefined)).toBe("started");
  });

  it.fails("省略 intentModel 時為 null", async () => {
    const app = await buildApp(withModel(undefined));
    try {
      expect(readModel(app)).toBeNull();
    } finally {
      await app.close();
    }
  });

  it.fails("NODE_ENV=test 注入同一個實例，啟動過程不呼叫模型", async () => {
    vi.stubEnv("NODE_ENV", "test");
    let calls = 0;
    const model = { advise() { calls += 1; return Promise.resolve({}); } };
    const app = await buildApp(withModel(model));
    try {
      expect(calls).toBe(0);
      expect(readModel(app)).toBe(model);
    } finally {
      await app.close();
    }
  });

  it.fails("NODE_ENV 不是 test 時傳入 intentModel 就拒絕啟動", async () => {
    const model = { advise: () => Promise.resolve({}) };
    for (const env of ["production", "development", "", undefined] as const) {
      vi.stubEnv("NODE_ENV", env);
      expect(await boot(model), String(env)).toBe(REFUSE);
    }
  });
});
