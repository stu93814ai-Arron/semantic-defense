# NVIDIA DGX Spark 安裝說明

本文件說明如何在 NVIDIA DGX Spark 上安裝並啟動「應用語意防禦」。步驟依目前 `main` 的程式碼、套件腳本與環境變數撰寫，沒有倉庫裡不存在的啟動指令。

裝完後請依 [Spark 逐項測試需求](./TEST-REQUIREMENTS-SPARK.md) 一項一項驗收。部署前另見 [部署前檢查](./deploy-checklist.md)。

本輪撰寫時，實際走通過的環境是 Ubuntu 24.04.5 **x86_64**（Node v22.24.0、pnpm 10.33.4），用來核對指令是否真的能啟動服務。DGX Spark 是 **ARM64（aarch64）**，同一套指令應可沿用，但本輪沒有在 Spark 實機上重跑。

## 1. 這套系統現在做到哪裡

| 階段 | 內容 | 狀態 |
| --- | --- | --- |
| 1 | 流量中繼資料、黑白名單等契約 | 已完成 |
| 2 | 登入、三種角色、空狀態頁 | 已完成 |
| 3 | 旁路流量接收、規則判定、待審／黑名單／白名單 | 已完成 |
| 4 | AI 意圖建議（本機模型為主，Grok 選配） | 已完成 |
| 5 | EDL 黑名單網址、監看／串接模式切換 | **尚未實作** |

階段編號依 `PLAN-ADDENDUM-MONITOR.md` 第 8 節與 `docs/PLAN-ADDENDUM-V2-DECISIONS.md`，與 `PLAN.md` 最初的八階段編號不同。

目前程式的實際限制（安裝時就要知道）：

- 倉庫**沒有** control-api 的正式 `start` 腳本，也沒有正式環境的 `main.ts`。管理 API 以 `buildApp` 啟動。
- `apps/sensor-ingest` 的 `pnpm start` 使用 `node --experimental-strip-types`。在 Node 22 會因無法解析 `.js` 對應的 `.ts`、以及參數屬性語法而失敗。
- 主控台正式建置後只提供靜態檔，請求打到**同源** `/api`。倉庫沒有反向代理，也沒有 Vite proxy。`pnpm --filter @semantic-defense/console dev` 會走開發用假 API，**不能**拿來驗真正的 control-api。
- 沒有新增使用者的 HTTP API。`GET /api/admin/users` 只能列出人員。正式環境不可使用測試種子。
- 自動上榜預設關閉。三向交握佐證尚未上線（`HANDSHAKE_EVIDENCE_READY = false`），正式環境無法把自動上榜打開。
- 意圖模型預設關閉。Grok 預設關閉。
- 第 5 階段的 EDL 與模式切換尚未提供。主控台會顯示「模式：尚未接線」。

## 2. 機器與軟體需求

DGX Spark 為 ARM64 Grace CPU、DGX OS（Ubuntu 24.04 系）、128 GB 統一記憶體。

請先確認：

```bash
uname -m          # Spark 應為 aarch64
node -v           # 使用 Node 22。CI 固定 22.23.4
pnpm -v           # 使用 pnpm 10.33.4
psql --version    # PostgreSQL 16
```

需要的套件：

- Git
- Node.js 22
- pnpm 10.33.4（可用 `corepack enable` 後 `corepack prepare pnpm@10.33.4 --activate`）
- PostgreSQL 16，且本機可用 TCP 連到 `127.0.0.1:5432`
- 建置工具：`build-essential`、`python3`（若原生模組沒有對應預編譯檔）
- `openssl`（產生 sensor-ingest 用的本機 TLS 憑證）
- `curl`

套件來源只使用官方 npm registry `https://registry.npmjs.org/`。不要改用鏡像，也不要設定中國大陸的套件源。

`pnpm-workspace.yaml` 的 `onlyBuiltDependencies` 目前只列 `@embedded-postgres/linux-x64`。正式執行改連自己的 PostgreSQL，不依賴 embedded-postgres。在 Spark 上跑 `pnpm test:once` 或 `pnpm run ci` 時，embedded-postgres 與 `scripts/secrets.sh` 下載的 gitleaks `linux_x64` 可能無法使用。安裝與功能驗收以本文件的服務啟動與 [測試需求](./TEST-REQUIREMENTS-SPARK.md) 為準。

`argon2` 與 `esbuild` 在 `pnpm install` 時可能出現 ignored builds 警告。本輪在 x86_64 上，argon2 預編譯檔與主控台建置仍可使用。Spark 若載入失敗，再補裝 ARM64 對應的建置工具後重裝。

## 3. 取得程式與安裝依賴

```bash
git clone <本倉庫網址> semantic-defense
cd semantic-defense
git checkout main
pnpm install --frozen-lockfile
```

請做完整安裝，不要加 `--prod`。主控台建置需要 Vite 等開發依賴。

## 4. 資料庫

建立專用角色與資料庫。密碼請自行產生，不要寫進版本庫或聊天紀錄。

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE sd_app LOGIN PASSWORD '請換成資料庫密碼';
CREATE DATABASE semantic_defense OWNER sd_app;
SQL
```

確認可用 TCP 連線（`pg_hba.conf` 需允許本機密碼或 scram 認證）：

```bash
PGPASSWORD='請換成資料庫密碼' psql -h 127.0.0.1 -U sd_app -d semantic_defense -c 'SELECT 1'
```

之後所有服務使用：

```bash
export DATABASE_URL='postgres://sd_app:請換成資料庫密碼@127.0.0.1:5432/semantic_defense'
```

control-api 啟動時會自動建立或升級管理面資料表。sensor-ingest 啟動時會建立或升級 `flow_events`。不必手動跑 migration 腳本。

## 5. 環境變數

只列名稱與用途。值由部署環境注入，不要把真實密碼、token、金鑰寫進文件或提交。

### 5.1 兩個服務都要

| 名稱 | 用途 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 連線字串。未設定時 control-api 與 sensor-ingest 都拒絕啟動。 |

### 5.2 sensor-ingest（流量平面）

範例檔：`deploy/sensor/sensor-ingest.env.example`。

| 名稱 | 用途 |
| --- | --- |
| `SENSOR_INGEST_TLS_KEY` | TLS 私鑰 PEM 路徑。必填。 |
| `SENSOR_INGEST_TLS_CERT` | TLS 憑證 PEM 路徑。必填。 |
| `SENSOR_INGEST_HOST` | 監聽位址。省略時為 `0.0.0.0`。 |
| `SENSOR_INGEST_PORT` | 監聽埠。省略時為 `8443`。 |

sensor-ingest 只接受 HTTPS。明文請求回 426。

### 5.3 意圖模型（control-api，預設關閉）

未設定 `INTENT_MODEL_PROVIDER`，或設為 `off`，模型關閉。`GET /api/intent/status` 回 `{"enabled":false}`。

啟用本機模型時：

| 名稱 | 用途 |
| --- | --- |
| `INTENT_MODEL_PROVIDER` | `local` 啟用本機模型。 |
| `INTENT_MODEL_URL` | 本機 OpenAI 相容端點。只允許 loopback（`127.0.0.0/8`、`::1` 或 `localhost`）。不可含帳密、查詢字串或非根路徑。 |
| `INTENT_MODEL_NAME` | 模型名稱。正規化後須以 `gemma`、`llama` 或 `mistral` 開頭，字元限 `a-z0-9._-`。 |
| `INTENT_MODEL_VERSION` | 可省略，省略時為 `1`。 |

本機推論程式（例如在 Spark 上跑的相容伺服器）必須聽在 loopback，並提供 `POST /v1/chat/completions`。control-api 會把整理過的案件摘要送給該端點，不送封包內容。

**名稱限制（Spark 特別注意）：** 拒絕清單含 `spark` 等字樣。`INTENT_MODEL_NAME` 不可出現 `spark`、`qwen`、`deepseek`、`glm`、`kimi`、`yi-` 等中國大陸來源或清單內字樣。機器叫 DGX Spark，不代表模型名稱可以帶 `spark`。允許的權重來源見 [ALLOWED-MODELS.md](./provenance/ALLOWED-MODELS.md)。

選配 Grok（預設不要設）：

| 名稱 | 用途 |
| --- | --- |
| `INTENT_MODEL_PROVIDER` | 設為 `grok` 才走雲端配接器。 |
| `INTENT_GROK_ENABLED` | 必須為 `1` 或 `true`，否則拒絕啟動。 |
| `GROK_API_KEY` 或 `XAI_API_KEY` | Grok 金鑰。只放在 control-api 行程環境。 |
| `INTENT_GROK_MODEL` | 須以 `grok-` 開頭，且仍先套用拒絕清單。 |

通道數可省略。若要自訂，`INTENT_CHANNELS_TOTAL`、`INTENT_CHANNELS_CHAT`、`INTENT_CHANNELS_ANALYSIS` 必須三個一起設，且聊天加分析等於總數。都省略時預設 8／2／6。只設其中一兩個會拒絕啟動。

CI 禁止設定上述模型相關變數。正式 Spark 部署與 CI 分開。

### 5.4 其他可選變數

| 名稱 | 用途 |
| --- | --- |
| `SD_CRITICAL_ALLOWLIST` | 安裝時同步的關鍵基礎設施白名單 CIDR，逗號分隔。未設定則不動既有種子。 |
| `SD_APPROVE_PER_HOUR` | 每位值班每小時人工核准上限，預設 50。 |
| `SD_APPROVE_INTERNAL_SCOPE` | 內網是否允許人工核准。預設 `all`。 |
| `SD_FLOW_INDEX_TIMEOUT_MS` | sensor-ingest 建流量索引的逾時。 |
| `SD_JUDGE_TICK_FAIL_ALERT_N` | 判定連續失敗告警門檻。 |
| `SD_JUDGE_CURSOR_LAG_MS` | 判定游標落後告警門檻。 |
| `SD_ALERT_*` | 可選的 email／webhook／syslog 告警通道。未設定則不送告警。 |

不要設定 `NODE_ENV=test` 來跑正式服務。測試種子只在 `NODE_ENV` 正好是 `test`，且資料庫名稱符合測試命名時才會執行。

## 6. 建置主控台

```bash
pnpm --filter @semantic-defense/console build
```

產物在 `apps/console/dist/`。這一步只產生靜態檔。

## 7. 啟動順序

先資料庫，再 control-api（會建立 `sensor_tokens` 等管理表），再建立第一批帳號，再 sensor-ingest，最後才把主控台與 `/api` 放到同一個來源。

判定程式在 control-api 內，預設每 5 秒跑一次。sensor-ingest 尚未建 `flow_events` 時，判定會略過，不會讓管理 API 掛掉。

### 7.1 啟動 control-api

在倉庫根目錄。下面這段是目前能在 Node 22 載入 TypeScript 原始碼的方式：使用 `--experimental-transform-types`，並掛上測試用的 `.js`→`.ts` 解析器。`--experimental-strip-types` 在 Node 22 無法啟動本倉庫的原始碼。

```bash
export DATABASE_URL='postgres://sd_app:請換成資料庫密碼@127.0.0.1:5432/semantic_defense'
# 預設不要設定任何 INTENT_* 變數，模型維持關閉。

node --experimental-transform-types \
  --import ./apps/control-api/test/helpers/register-ts.mjs \
  --input-type=module \
  -e 'import { buildApp } from "./apps/control-api/src/app.ts";
      await buildApp({ management: { host: "127.0.0.1", port: 8787 } });'
```

看到 `Server listening at http://127.0.0.1:8787` 即表示管理 API 已起來。請讓這個行程保持執行。

未登入時：

```bash
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/api/health
# 預期 401

curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/
# 預期 404。管理平面不提供主控台頁面，也不做轉發。
```

### 7.2 建立第一批帳號

正式庫是空的。測試種子會被拒絕，也不該在正式庫執行。人員頁沒有新增按鈕。

帳號正規化後須符合 `^[a-z0-9_.:-]+$`，且不可用 `system:` 開頭。角色只能是 `operator`、`app_owner`、`platform_admin`。

在 `apps/control-api` 目錄產生 argon2 雜湊（密碼只放在目前 shell）：

```bash
cd apps/control-api
read -r -s -p '平台管理員密碼: ' ADMIN_PASS; echo
export ADMIN_PASS
HASH=$(node --input-type=module -e 'import argon2 from "argon2"; process.stdout.write(await argon2.hash(process.env.ADMIN_PASS));')
unset ADMIN_PASS
```

寫入資料庫（雜湊含 `$`，請用變數傳入，不要手貼到可被記錄的指令歷史以外的地方）：

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -c "INSERT INTO users (username, password_hash, role) VALUES ('sparkadmin', '$HASH', 'platform_admin');"
```

至少再建立一個值班帳號 `operator`，驗收三種角色時再建立 `app_owner`。應用負責人若要讀自己的應用，`apps` 表需要對應列；目前沒有應用接入 API，`/apps/new` 仍是空狀態頁。

### 7.3 登入並做健康檢查

Cookie 名稱是 `sd_session`，屬性為 `HttpOnly; Secure; SameSite=Strict`。`curl` 在 HTTP 上仍可保存此 Cookie。瀏覽器請用 `http://127.0.0.1` 這類本機來源開啟主控台。

```bash
curl -sS -c /tmp/sd-admin.cookie -D - \
  -X POST http://127.0.0.1:8787/api/session/login \
  -H 'content-type: application/json' \
  -d '{"username":"sparkadmin","password":"請換成平台管理員密碼"}'
# 預期 HTTP 200，本文 {"ok":true}

curl -sS -b /tmp/sd-admin.cookie http://127.0.0.1:8787/api/health
# 預期 HTTP 200，且 status 為 ok
```

只有 `platform_admin` 能讀 `/api/health`。值班與應用負責人會得到 403。

### 7.4 發放感測器 token 並啟動 sensor-ingest

以平台管理員登入後發放 token。`allowed_cidrs` 必須通過白名單 CIDR 規則：IPv4 前綴至少 `/8`，且不可使用 loopback 等保留範圍。`127.0.0.1/32` 會得到 400。

請填 sensor-ingest **實際看到的來源位址**所在網段，不要填 `127.0.0.0/8`。

```bash
curl -sS -b /tmp/sd-admin.cookie \
  -X POST http://127.0.0.1:8787/api/sensors/tokens \
  -H 'content-type: application/json' \
  -d '{"allowed_cidrs":["請換成感測器來源網段"],"allowed_app_ids":["app-spark"]}'
```

成功時 HTTP 201，本文含 `sensor_id` 與只出現一次的 `token`（格式 `sdst_<sensor_id>.<secret>`）。請立刻存到權限受限的檔案，不要寫進文件。

本機驗收可產生短期自簽憑證：

```bash
mkdir -p /tmp/sd-tls
openssl req -x509 -newkey rsa:2048 -sha256 -days 2 -nodes \
  -keyout /tmp/sd-tls/sensor.key -out /tmp/sd-tls/sensor.crt \
  -subj '/CN=sd-sensor-local'
chmod 600 /tmp/sd-tls/sensor.key
```

啟動 sensor-ingest（同樣使用 transform-types 與既有解析器；不要用套件內建的 `pnpm start`）：

```bash
export DATABASE_URL='postgres://sd_app:請換成資料庫密碼@127.0.0.1:5432/semantic_defense'
export SENSOR_INGEST_HOST='請換成這台機器的非 loopback 位址'
export SENSOR_INGEST_PORT=8443
export SENSOR_INGEST_TLS_KEY=/tmp/sd-tls/sensor.key
export SENSOR_INGEST_TLS_CERT=/tmp/sd-tls/sensor.crt

node --experimental-transform-types \
  --import ./apps/control-api/test/helpers/register-ts.mjs \
  apps/sensor-ingest/src/main.ts
```

健康檢查必須走 HTTPS、帶 Bearer token，並且來源位址落在 `allowed_cidrs`：

```bash
curl -skS -H "Authorization: Bearer 請換成感測器token" \
  "https://請換成SENSOR_INGEST_HOST:8443/v1/health"
# 預期 HTTP 200，本文含 "ok":true
```

自簽憑證在本機可用 `curl -k`。正式環境請換成正式憑證，並拿掉 `-k`。

### 7.5 同源提供主控台

主控台會向同源 `/api` 送請求，並帶 Cookie。control-api 只聽管理埠，路徑 `/` 回 404。因此需要一個反向代理：靜態檔來自 `apps/console/dist`，`/api` 轉到 `http://127.0.0.1:8787`。

倉庫沒有這支代理。下面是本輪用來核對同源登入的最小作法，只綁本機：

```bash
# 將下列內容存成僅本機使用的暫存檔，不要提交進倉庫。
node --input-type=module -e '
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const root = path.resolve("apps/console/dist");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
http.createServer((req, res) => {
  if (req.url?.startsWith("/api")) {
    const p = http.request({ hostname: "127.0.0.1", port: 8787, path: req.url, method: req.method, headers: req.headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    p.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(p);
    return;
  }
  const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
  let file = path.join(root, urlPath === "/" ? "index.html" : urlPath);
  if (!file.startsWith(root)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, "index.html");
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}).listen(8080, "127.0.0.1");
'
```

瀏覽器開啟 `http://127.0.0.1:8080/login`。登入頁標題為「應用語意防禦」，表單標題為「值勤登入」。

不要用 `pnpm --filter @semantic-defense/console dev` 做正式驗收。開發伺服器的 `phase2ApiPlugin` 會攔截 `/api`，登入的是假帳號，不是資料庫裡的帳號。

## 8. 啟用本機模型

預設保持關閉。要啟用時，先在 Spark 本機準備允許清單內的模型，並讓 OpenAI 相容服務聽在 loopback，例如 `http://127.0.0.1:11434`。

停止原本的 control-api 後，帶上下列變數再啟動：

```bash
export INTENT_MODEL_PROVIDER=local
export INTENT_MODEL_URL=http://127.0.0.1:11434
export INTENT_MODEL_NAME=llama-3.1-8b
export INTENT_MODEL_VERSION=1
```

`INTENT_MODEL_NAME` 請改成實際載入、且符合允許前綴的名稱。不要使用含 `spark` 的名稱。

值班登入後：

```bash
curl -sS -b /tmp/sd-ops.cookie http://127.0.0.1:8787/api/intent/status
# 預期 {"enabled":true,"model":{"id":"llama-3.1-8b","version":"1","kind":"local"}}
```

關閉模型：拿掉上述 `INTENT_*` 變數，或設 `INTENT_MODEL_PROVIDER=off`，再重啟 control-api。狀態應回到 `{"enabled":false}`。

Grok 維持不設定。若只設 `INTENT_MODEL_PROVIDER=grok` 而沒有 `INTENT_GROK_ENABLED=1` 或 `true`，control-api 會拒絕啟動。

若名稱或端點不合法，行程會在聽埠前結束，錯誤只點名環境變數，例如 `INTENT_MODEL_NAME is invalid`、`INTENT_MODEL_URL is invalid`、`INTENT_GROK_ENABLED is invalid`。

## 9. 怎樣算安裝成功

下面各項都成立，才進入 [逐項測試需求](./TEST-REQUIREMENTS-SPARK.md)：

1. `pnpm install --frozen-lockfile` 完成。
2. PostgreSQL 可用 `DATABASE_URL` 連上。
3. control-api 聽在管理埠；未登入 `GET /api/health` 為 401；`GET /` 為 404。
4. 平台管理員登入後 `GET /api/health` 為 200，且 `status` 為 `ok`。
5. 主控台已建置；經同源代理可打開登入頁。
6. sensor-ingest 以 TLS 聽在獨立埠；帶 token 的 `GET /v1/health` 為 200。
7. 未設定模型變數時，值班讀到的 `GET /api/intent/status` 為 `{"enabled":false}`。
8. 第 5 階段功能仍不存在：沒有 EDL 拉取網址，也沒有可用的模式切換。

可選的契約測試（不需模型、不需 embedded-postgres）：

```bash
pnpm exec vitest run packages/contracts/test/flow-metadata-event.test.ts \
  packages/contracts/test/flow-verdict.test.ts \
  packages/contracts/test/intent-advice.test.ts
```

## 10. 常見失敗

| 現象 | 原因與處理 |
| --- | --- |
| `DATABASE_URL` 未設定，行程立刻結束 | 兩個服務都必填此變數。 |
| `node --experimental-strip-types` 出現 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` 或找不到 `.js` | Node 22 請改用本文件的 `--experimental-transform-types` 與 `register-ts.mjs`。 |
| `pnpm --filter @semantic-defense/sensor-ingest start` 失敗 | 該腳本走 strip-types，目前不能當 Node 22 的啟動方式。 |
| 登入成功但瀏覽器後續請求變未登入 | Cookie 為 `Secure` 且 `SameSite=Strict`。請用同源的 `http://127.0.0.1` 開啟，並確認代理有轉送 `Set-Cookie`。 |
| 用 `console dev` 登入後資料與資料庫不一致 | 開發伺服器使用假 API。請改建置後的靜態檔加同源代理。 |
| `POST /api/sensors/tokens` 回 400 | CIDR 不合法，或使用了 loopback 等保留範圍。 |
| sensor-ingest `GET /v1/health` 回 401 | 缺少或錯誤的 Bearer token。 |
| sensor-ingest 回 403「來源 IP 不在允許清單」 | 請求來源不在該 token 的 `allowed_cidrs`。從 `127.0.0.1` 探測時，來源通常是 loopback，而 loopback 不能寫進允許清單。請改連這台機器的非 loopback 位址，並把該來源網段列入。 |
| sensor-ingest 回 426 | 用了 HTTP。必須 HTTPS。 |
| 流量已送入，待審仍是空的 | 判定每 5 秒一次，請稍候再查。規則分數未達 0.50 且模型未開案時，本來就不會成案。`src_ip` 不可為保留位址。 |
| 設定 `qwen`、`deepseek` 或名稱含 `spark` 後無法啟動 | 模型名稱被拒絕。改用允許前綴，且不要含拒絕清單字樣。 |
| `INTENT_MODEL_URL` 指向非 loopback | 本機模型只允許 loopback。 |
| `PUT /api/settings/auto-list` 且 `enabled:true` 回 409 | 三向交握佐證尚未上線，自動上榜維持關閉。這是目前的正確行為。 |
| 找不到新增使用者的畫面或 API | 目前只能列出人員。請用第 7.2 節寫入資料庫。 |
| 在 Spark 上 `pnpm run ci` 失敗於 embedded-postgres 或 gitleaks | 見第 2 節的架構限制。功能驗收改走測試需求文件。 |

## 11. 第 5 階段尚未提供

下列能力現在不能安裝，也不能當成已完成來驗收：

- 給 FortiGate／Palo Alto 拉取的黑名單 EDL 網址
- 管理面停止後仍提供最後一份有效清單
- 監看／串接模式切換，以及 `/mode` 頁

主控台的「模式：尚未接線」、健康頁的「EDL 發布」「運作模式」顯示「尚未接線」，都表示這些還沒接上。

## 12. 本輪核對範圍

已在 Ubuntu 24.04 x86_64 核對：依賴安裝、PostgreSQL、control-api 啟動、手動建立管理員與值班帳號、登入與健康檢查、主控台建置、同源代理登入、感測器 token、TLS 健康檢查、流量寫入、規則成案、模型關閉與以 loopback 端點啟用本機配接器、拒絕中國大陸來源名稱、Grok 未開開關時拒絕啟動。

尚未在 DGX Spark ARM64 實機重跑。尚未安裝真正的 Gemma／Llama／Mistral 權重；模型啟用核對使用的是本機 loopback 上符合契約的相容端點。7 天流量保留與完整 `pnpm run ci` 未在這次安裝核對裡重跑。
