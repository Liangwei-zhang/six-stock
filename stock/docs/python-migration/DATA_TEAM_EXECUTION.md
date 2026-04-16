# 數據組執行手冊

## 1. 目標

數據組負責建立 300 萬 DAU 所需的分析數據平面，讓 admin 報表、策略分析、投遞統計、AI 審計不再壓主業務庫。

## 2. 範圍邊界

數據組負責：

- ClickHouse schema 與 client
- Kafka / outbox 到 ClickHouse 的 sink
- analytics read model
- 冷存與歸檔輸出
- admin 大盤與運營報表所需聚合數據

數據組不負責：

- public API 業務命令邏輯
- push/email provider 調用
- scanner 策略本身

## 3. 開發順序

1. ClickHouse client 與 schema
2. outbox / topic sink worker
3. signal analytics sink
4. notification analytics sink
5. TradingAgents analytics sink
6. admin read model service
7. cold storage / archive export

## 4. 必建文件

```text
infra/analytics/clickhouse_client.py
domains/analytics/schemas.py
domains/analytics/repository.py
domains/analytics/overview_read_model_service.py
domains/analytics/distribution_read_model_service.py
domains/analytics/strategy_read_model_service.py
domains/analytics/tradingagents_read_model_service.py
domains/analytics/sinks/signal_sink.py
domains/analytics/sinks/notification_sink.py
domains/analytics/sinks/tradingagents_sink.py
domains/analytics/archive/export_service.py
apps/workers/analytics_sink/worker.py
apps/workers/cold_storage/worker.py
tests/unit/analytics/
tests/integration/analytics/
```

## 5. 類與函數清單

| 文件 | 類 / 函數 | 必須實作的方法 |
|---|---|---|
| `infra/analytics/clickhouse_client.py` | `ClickHouseClient` | `execute()`, `insert_rows()`, `query_rows()` |
| `domains/analytics/schemas.py` | `OverviewMetricsResponse` | overview 指標輸出 |
| `domains/analytics/schemas.py` | `DistributionMetricsResponse` | 分發與回執匯總輸出 |
| `domains/analytics/schemas.py` | `StrategyHealthResponse` | strategy ranking / degradation 匯總輸出 |
| `domains/analytics/schemas.py` | `TradingAgentsMetricsResponse` | AI 成功率 / 延遲 / provider 匯總輸出 |
| `domains/analytics/repository.py` | `AnalyticsRepository` | `query_overview()`, `query_distribution()`, `query_strategy_health()`, `query_tradingagents_metrics()` |
| `domains/analytics/overview_read_model_service.py` | `OverviewReadModelService` | `build_dashboard()` |
| `domains/analytics/distribution_read_model_service.py` | `DistributionReadModelService` | `build_distribution_view()` |
| `domains/analytics/strategy_read_model_service.py` | `StrategyReadModelService` | `build_strategy_health_view()` |
| `domains/analytics/tradingagents_read_model_service.py` | `TradingAgentsReadModelService` | `build_tradingagents_view()` |
| `domains/analytics/sinks/signal_sink.py` | `SignalAnalyticsSink` | `handle_signal_generated()`, `handle_scanner_decision()` |
| `domains/analytics/sinks/notification_sink.py` | `NotificationAnalyticsSink` | `handle_notification_requested()`, `handle_notification_delivered()`, `handle_notification_acknowledged()` |
| `domains/analytics/sinks/tradingagents_sink.py` | `TradingAgentsAnalyticsSink` | `handle_tradingagents_requested()`, `handle_tradingagents_terminal()` |
| `domains/analytics/archive/export_service.py` | `ArchiveExportService` | `export_partition()`, `upload_to_object_storage()` |
| `apps/workers/analytics_sink/worker.py` | `AnalyticsSinkWorker` | `run_forever()`, `handle_event()` |
| `apps/workers/cold_storage/worker.py` | `ColdStorageWorker` | `run_forever()`, `archive_old_partitions()` |

## 6. 要落的數據主題

數據組至少要吃進這些事件：

- `account.subscription.started`
- `watchlist.changed`
- `portfolio.changed`
- `signal.generated`
- `notification.requested`
- `notification.delivered`
- `notification.acknowledged`
- `trade.action.recorded`
- `tradingagents.requested`
- `tradingagents.terminal`

## 7. ClickHouse 表建議

至少建立：

- `signal_events`
- `scanner_decision_events`
- `notification_events`
- `receipt_events`
- `trade_events`
- `tradingagents_events`
- `subscription_events`

## 8. 實作要求

### 8.1 Sink Worker

`AnalyticsSinkWorker` 必須做到：

- 從 Kafka 批量消費
- 依事件類型路由到各 sink class
- 失敗記錄 DLQ 或重試狀態

### 8.2 Read Model Service

四個 read model service 都必須做到：

- 只讀 ClickHouse，不直接打 OLTP 主庫
- 輸出穩定的 admin 聚合結構
- 支援時間窗查詢

### 8.3 Archive

`ArchiveExportService` 必須做到：

- 將舊分區壓縮後輸出到 S3 / MinIO
- 保留 manifest
- 支援回查與重建

## 9. 驗收標準

數據組完成的判準：

- admin 大盤、distribution、strategy health、TradingAgents 指標都能在不壓主庫的情況下查詢
- analytics sink 可穩定消費事件流
- 冷資料可匯出且可回查

## 10. 不要做的事情

- 不要直接從 admin router 打 PostgreSQL 長查詢做報表
- 不要在 sink worker 裡實作業務規則
- 不要讓 ClickHouse 成為寫路徑事實源