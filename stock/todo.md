# TODO

本文件只保留「目前尚未完成」的缺口，已經落地的項目不再重複列入。

## 訊號引擎與策略治理

- 把幾 GB 歷史資料進一步接進推薦主鏈路，而不只停留在回測與排名使用，讓推薦更依賴歷史 evidence 與實際結果資料。
- 將 `liveStrategyEngine` 目前的 ranking / regime / evidence / degradation 第一版評分，擴展到更完整的 rolling 30 / 90 / 180 / 365 天比較。
- 將 scanner 的決策原因、策略選擇、抑制原因輸出為更穩定的結構化觀測資料，而不只依賴 console 與快取摘要。
- 把 `ohlcv_anomalies` 從匯入期異常隔離，擴展到更完整的 symbol 級別品質監控與告警。

## 回測與評估

- 讓管理端可直接查看 strategy degradation、symbol-level best strategy 變化與不同 window 的比較結果。
- 補齊 backtest run 寫入各結果表的整合驗證，避免「回測完成但 live ranking 未刷新」的落差。
- 進一步說明與驗證 scheduler 刷新的新鮮度指標，讓 ranking freshness 更容易判讀。

## 訂閱端

- 在既有離線優先草稿層之上，補齊更細的 queue 治理能力，例如查看待補送項目內容、單筆放棄與更明確的補送歷史。
- 持續清理共用元件中殘留的 desktop / admin 假設，降低三端樣式與資料流互相污染的風險。
- 整理使用者端郵件模板與頁面文案，讓產品敘事完全對齊「郵件優先的訂閱服務」。

## 管理與權限

- 將 admin 存取從目前的 email whitelist + route scope，逐步收斂為更一致的角色 / scope 模型。
- 補強 bulk operations、task retry / claim / expire 的流程驗證與操作回饋。
- 統一 `premium` / `max` plan 映射與相關文件說明，避免 API、資料庫與管理端口徑不一致。

## 可靠性與部署

- 補強「訂閱端提交一次關鍵同步、桌面端承擔主監控壓力」這種架構下的容量驗證與壓力模型。
- 補強 `/api`、`/admin-api`、`/app`、`/platform`、`/admin` 的部署驗證，避免 Nginx / backend 分流在重建後產生灰色故障。
- 增加 scanner、email queue、trade workflow 的健康度與 backlog 觀測。
- 把目前已知的 WSL / Docker 例外情況整理成更明確的 runbook，而不是散落在對話或臨時紀錄中。
