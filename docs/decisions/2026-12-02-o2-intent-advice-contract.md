# 2026-12-02 O2 意圖建議輸出契約（Asia/Taipei）

- 標示：**總召裁示**（2026-12-02 14:00）。
- 假模型能否啟動，以同日 **14:02** 裁示為準，取代 14:00 對這件事的條件。
- 說明文字的 URL／IP 收緊：資安提出，**總召已同意**。
- `intent_class` 中文顯示名：A 組領航員定，記入本裁示。
- 本檔不改 `PLAN.md` 的階段順序。O5 已定案（總召 2026-12-02 15:02 裁示，依使用者 12/2 14:57 指示，取代 15:00 的憑證、模型輸入與計分；tcp_hs 仍延後）見 `2026-12-02-o5-sni-cert.md`。

## 範圍

- 新檔 `packages/contracts/src/intent-advice.ts`。核心契約（請求事件、案件摘要、限制草案、流量中繼資料、黑白名單、快照、`MonitorCaseSummary`）不改。
- `admin-api.ts` 只加 `ADMIN_API_PATHS.caseAdvice = "/api/cases/:caseId/advice"` 與 `CaseAdviceResponseSchema`。
- 不做合併分數（O1）。回應裡 `rule_score` 與 `model_score` 並列，沒有第三個總分欄。
- 本片不寫 DB migration、不實作這條路由、不改 `apps/console`、不改 `roles.ts`／`guards.ts`／`app.ts`。
- fixtures 由 `packages/contracts` 匯出，供 console 匯入；只有 A 組維護。本片不改 console。

## IntentModelOutputSchema

模型回傳，**不受信**。`strictObject`：多欄、缺欄、型別錯，整份作廢。

| 欄位 | 規則 |
| --- | --- |
| `model_score` | 有限數，0–1（含兩端） |
| `intent_class` | `port_scan`｜`connection_flood`｜`repeated_probe`｜`periodic_beacon`｜`benign`｜`unknown` |
| `recommend_list` | boolean |
| `suggested_ttl_hours` | 整數 1–24，或 `null` |
| `explanation` | 字串陣列 1–4 條，或 `null`。每條 1–120 個 Unicode code point |

跨欄：

- `intent_class = benign` → `recommend_list = false`。
- `recommend_list = false` ⇔ `suggested_ttl_hours = null`。要上榜就必須有 1–24 的小時數；不上榜就必須是 `null`。

### 中文顯示名

匯出 `INTENT_CLASS_LABELS`（凍結）：

| 值 | 顯示名 |
| --- | --- |
| `port_scan` | 連接埠掃描 |
| `connection_flood` | 連線洪水 |
| `repeated_probe` | 重複探測 |
| `periodic_beacon` | 週期性信標 |
| `benign` | 疑似正常 |
| `unknown` | 無法判定 |

### 說明文字

任何一條不合，**整份作廢、不清洗**（不刪掉違規片段後收下，也不把 NFKC 折疊結果存下來）。

- 儲存值必須已是 NFC。不是 NFC 就作廢。
- URL／IP／無 scheme 網域／email 的偵測在 **NFKC 副本**上做（再轉小寫）。全形「ｈｔｔｐｓ：／／」與全形數字點分 IP（例如「１２３．４５．６７．８９」）因此擋得住。通過的字串仍以原 NFC 儲存，全形英數若不是定位資訊就保持全形。
- 拒絕帶 scheme 的 URL（`://`）、無 scheme 的網域（`evil.com`；末段 2–24 個英文字母、至少兩段）、email 形狀（`local@` 後面接這種網域）。
- 控制字元與格式字元（Cc／Cf／Zl／Zp，含零寬）整份作廢，避免把 URL 拆開。未配對 surrogate 同樣作廢。
- 每條至少一個漢字（Unicode Script=Han）。這只是粗檢，不是語種鑑定。
- 「12:30:45」這種時間會被寬鬆的 IPv6 冒號規則（同一段裡至少兩個 `:`，每組最多 4 個十六進位字）看成位址而整份作廢。這是安全方向，測試要釘住。只有一個冒號的「12:30」不因此被拒。

## CaseAdviceSchema（伺服端蓋章）

| 欄位 | 規則 |
| --- | --- |
| `status` | `ok`｜`timeout`｜`invalid`｜`unavailable` |
| `error_code` | 固定碼，不接受自由字串，不回顯模型原文。`ok` 時為 `null`；否則必須等於 `status`（`timeout`／`invalid`／`unavailable`） |
| `model` | `{ id, version, kind }`。`kind` 只准 `fake`｜`local`｜`grok`。`id` 1–64、`version` 1–32，字元集分別為 `[A-Za-z0-9._:-]` 與 `[A-Za-z0-9._+-]` |
| `summary_sha256` | 64 位小寫 hex |
| `latency_ms` | 非負整數 |
| `created_at` | RFC3339（沿用契約既有 offset 上限） |
| 模型輸出欄 | 與 `IntentModelOutput` 同名：`model_score`、`intent_class`、`recommend_list`、`suggested_ttl_hours`、`explanation` |

`status ≠ ok` 時，模型欄位全部為 `null`：`model`、`model_score`、`intent_class`、`recommend_list`、`suggested_ttl_hours`、`explanation`。`summary_sha256`、`latency_ms`、`created_at` 仍要在。`status = ok` 時 `model` 與前三個輸出欄不可為 `null`，`suggested_ttl_hours`／`explanation` 仍可為 `null`，並套用上一節的跨欄與說明文字規則。

## CaseAdviceResponseSchema

`CaseAdvice` 再加：

- `rule_score`：有限數 0–1，失敗時也要在（規則分數不靠模型）。
- `thresholds`：當時門檻的**唯讀快照**，形狀同 `ThresholdsSchema`（含上下限與 `case < auto`）。這條 GET 不寫門檻。

`rule_score` 與 `model_score` 並列。不設合併分數欄；多一個 `combined_score`／`final_score`／`score` 就整份拒絕。

## Fixtures

`packages/contracts` 匯出 `CASE_ADVICE_FIXTURES`（browser 入口與主入口同一個物件），供 console 匯入。只有 A 組維護。每筆都是 `CaseAdviceResponseSchema` 的形狀（含 `rule_score`、`thresholds`），測試逐筆 `safeParse` 必須成功。至少涵蓋：

- `status` 四種。
- `model.kind = fake`。
- `explanation` 為 `null`，以及滿 4 條。
- `suggested_ttl_hours` 為 `null`。

## 假模型（14:02 取代 14:00；本片只寫進決策）

只有 `NODE_ENV` **明確**為 `test` 或 `development` 才允許假模型。其他值，以及未設定，一律拒絕啟動。畫面必須全畫面標「假模型」，徽章不可隱藏。啟動閘與畫面留後續片，本片不實作。

## 第 3 階段收案

總召 14:00：第 3 階段**按準則收案**。(d) 三向交握佐證與「生產預設改 on」列為**上線前提**，另外追蹤，**不擋 4a**。真資料 E2E 放待辦。生產自動上榜在 O5 所記的時點之前維持關閉。

## 同日其他裁示（本片不實作）

- **Q1（S6）**：模型只評估規則分數落在 0.30 至成案門檻這個視窗內的對象，每 tick 最多 20 次。
- **聊天稽核**：`POST /api/chat/audit`。每分鐘 60、每對話每小時 600。`source` 為 `client_report`。
- **S1b 之前**先插一片：`GET /api/audit` 的筆數上限。
- 對話只存本機。`operator` 只看自己的，`platform_admin` 看全部。
- 設計稿改為兩個分數並列；拿掉「AI 自動」，改為「規則自動」。本片不改設計稿檔、不改 console。
- advice 路由已實作
