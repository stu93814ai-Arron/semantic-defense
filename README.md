# 應用語意防禦

旁路監看 Palo Alto／Fortinet 鏡像流量的中繼資料，找出可疑來源，由值班人員審核黑名單。AI 意圖模型只提供建議，不會自行封鎖。

目前 `main` 已完成第 1～4 階段（契約、登入與權限、流量接收與判定、AI 意圖建議）。第 5 階段（給防火牆讀的黑名單網址 EDL、監看／串接模式切換）尚未實作。

## 文件

- [NVIDIA DGX Spark 安裝說明](docs/INSTALL-SPARK.md)：在 Spark（Linux ARM64）安裝、建庫、啟動服務與本機模型。
- [Spark 逐項測試需求](docs/TEST-REQUIREMENTS-SPARK.md)：裝完後依項目驗收第 1～4 階段；第 5 階段標為尚未提供。
- [部署前檢查](docs/deploy-checklist.md)：流量表遷移、判定告警與升級順序。
- [允許的意圖模型](docs/provenance/ALLOWED-MODELS.md)：本地模型限 Gemma、Llama、Mistral 官方原始權重；禁止中國大陸來源。

產品預設使用本機模型，且預設關閉。Grok 為選配，預設關閉。
