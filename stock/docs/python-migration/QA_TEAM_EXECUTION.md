# 測試組執行手冊

## 1. 目標

測試組負責把 Python 重構從「能跑」變成「可驗證、可灰度、可回滾」。

## 2. 範圍邊界

測試組負責：

- OpenAPI contract 測試
- integration 測試
- e2e 測試
- load 測試
- 灰度驗收 checklist

測試組不負責：

- 業務邏輯本身的設計
- provider 適配器的具體實作

## 3. 開發順序

1. contract 測試骨架
2. 公共 test helpers
3. account/auth e2e
4. notifications/trades e2e
5. scanner / TradingAgents e2e
6. load tests
7. 灰度與回滾驗收模板

## 4. 必建文件

```text
tests/helpers/app_client.py
tests/helpers/factories.py
tests/helpers/event_assertions.py
tests/contract/test_public_api_openapi.py
tests/contract/test_admin_api_openapi.py
tests/e2e/test_auth_flow.py
tests/e2e/test_subscription_flow.py
tests/e2e/test_notification_flow.py
tests/e2e/test_trade_flow.py
tests/e2e/test_scanner_flow.py
tests/e2e/test_tradingagents_flow.py
tests/load/locustfile.py
tests/load/scenarios/auth_read.py
tests/load/scenarios/dashboard_read.py
tests/load/scenarios/notification_read.py
tests/load/scenarios/trade_action.py
tests/load/scenarios/tradingagents_submit.py
ops/runbooks/qa-cutover-checklist.md
```

## 5. 類與函數清單

| 文件 | 類 / 函數 | 必須實作的方法 |
|---|---|---|
| `tests/helpers/app_client.py` | `PublicApiClient` | `get()`, `post()`, `put()`, `delete()`, `auth_as_user()` |
| `tests/helpers/app_client.py` | `AdminApiClient` | `get()`, `post()`, `put()`, `delete()`, `auth_as_admin()` |
| `tests/helpers/factories.py` | `UserFactory` | `create_user()`, `create_session()` |
| `tests/helpers/factories.py` | `WatchlistFactory` | `create_watchlist_item()` |
| `tests/helpers/factories.py` | `PortfolioFactory` | `create_portfolio_position()` |
| `tests/helpers/factories.py` | `NotificationFactory` | `create_notification_with_receipt()` |
| `tests/helpers/event_assertions.py` | `assert_outbox_event()` | 驗證 outbox 有指定事件 |
| `tests/helpers/event_assertions.py` | `assert_kafka_event()` | 驗證 Kafka 消息 |
| `tests/contract/test_public_api_openapi.py` | `test_public_api_openapi_snapshot()` | 比對 OpenAPI snapshot |
| `tests/contract/test_admin_api_openapi.py` | `test_admin_api_openapi_snapshot()` | 比對 admin OpenAPI snapshot |

## 6. 必測 e2e 場景

### 6.1 `test_auth_flow.py`

必須覆蓋：

- send-code
- verify
- logout
- refresh

### 6.2 `test_subscription_flow.py`

必須覆蓋：

- account dashboard
- watchlist create/update/delete
- portfolio create/update/delete
- start-subscription

### 6.3 `test_notification_flow.py`

必須覆蓋：

- notification list
- push device register / disable / test
- read-all
- mark read
- ack

### 6.4 `test_trade_flow.py`

必須覆蓋：

- public trade info
- app trade info
- confirm / ignore / adjust

### 6.5 `test_scanner_flow.py`

必須覆蓋：

- active symbol 更新
- scanner 產生 signal
- signal.generated 寫出

### 6.6 `test_tradingagents_flow.py`

必須覆蓋：

- submit accepted
- webhook terminal
- polling fallback

## 7. Load 測試要求

`tests/load/locustfile.py` 至少包含：

- `AuthReadUser`
- `DashboardReadUser`
- `NotificationReaderUser`
- `TradeActionUser`
- `TradingAgentsSubmitUser`

每個 user class 都必須有：

- 初始化 token
- 固定 scenario 權重
- request failure 統計

## 8. 驗收與灰度模板

`ops/runbooks/qa-cutover-checklist.md` 必須包含：

- 部署前檢查
- migration 檢查
- OpenAPI diff 檢查
- shadow read 檢查
- 雙寫比對檢查
- 回滾步驟
- 切流後 30 分鐘 / 2 小時 / 24 小時監控項

## 9. 驗收標準

測試組完成的判準：

- OpenAPI contract 可自動比對
- 主要業務 e2e 全覆蓋
- 至少有一套 auth、dashboard、notifications、trade、TradingAgents 的 load scenario
- 有正式灰度驗收 checklist

## 10. 不要做的事情

- 不要只測 happy path
- 不要只寫單元測試而沒有 integration / e2e
- 不要讓壓測直接打生產環境
- 不要讓 contract 測試依賴手工比對