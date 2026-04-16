# Stock 訂閱系統

Stock 是一個由訂閱端、管理端、桌面端共同構成的股票訂閱與預警系統。當前產品口徑不再是「單一桌面預警工具」，而是以桌面端作為訊號與監控核心，訂閱端作為低交互、離線優先的用戶輸入面，管理端負責訂閱用戶營運與管理：

- `/app`：對外的訂閱端 H5，讓使用者用郵箱驗證碼登入、錄入訂閱股票、已持倉股票與現金，並在完成資料後以「開始訂閱」做關鍵同步。
- `/platform`：專案核心桌面端，承擔監控清單、訊號判定、歷史數據利用、通知內容組裝，以及推送優先、郵件兜底的預警分發。
- `/admin`：內部營運 / 風控 / 驗收後台，對應獨立的 `admin_api` 服務，用來管理訂閱用戶與任務流。

## 專案定位

目前整體產品由三個面向共同組成：

- 桌面端是監控與訊號核心，決定何時發送買入、賣出、分批買入、分批賣出等預警。
- 訂閱端是資料採集與訂閱啟動入口，盡量離線可用，只在最關鍵節點與服務端交互。
- 管理端是管理訂閱用戶的平台，用於營運、驗收、人工介入與追蹤。

幾 GB 的歷史資料是策略資產，不只是存檔；它應持續用於回測、策略排序、regime 分析、signal evidence 與個人化推薦。

## 產品目標

### 1. 訂閱端目標

- 使用者以郵箱驗證碼登入。
- 使用者只需要錄入三類核心資料：訂閱股票、已持倉股票、現金。
- 系統以這三類資料作為推薦與通知的最小閉環輸入。
- 訂閱端採離線優先設計，讓大多數操作在本地完成。
- 使用者完成資料錄入後，透過「開始訂閱」按鈕與服務端做一次關鍵同步，降低服務端壓力。
- 整體交互模型以單機支撐 300 萬日活為目標，前提是將非必要交互留在本地端處理。

### 2. 管理端目標

- 管理訂閱用戶資料、啟用狀態、任務流與營運介面。
- 提供驗收、審計、人工處理、任務回補與觀測能力。
- 作為訂閱平台的控制面，而不是訊號生成面。

### 3. 桌面端目標

- 桌面端是專案核心，承擔即時監控與預警判定。
- 訂閱端用戶所訂閱的股票，應能即時載入到桌面端監控列表。
- 當某檔股票觸發訊號時，桌面端以模板組裝通知內容，優先分發到站內 / 客戶端推送，並保留郵件兜底與摘要能力。
- 核心訊號至少包含：買入、賣出、分批買入、分批賣出，以及後續可擴展的其他策略信號。

### 4. 歷史資料目標

- 既有的數 GB 歷史資料要被充分利用，而不是只作為查詢快取。
- 歷史資料需持續支撐回測、策略排名、regime 判定、歷史 evidence 與個人化推薦。
- 未來推薦邏輯要盡量建立在歷史統計與真實結果資料上，而不是只靠單次即時訊號。

## 目前能力

### 使用者閉環

- 郵箱驗證碼登入與 session 管理。
- 帳戶資金、幣別、語言、時區設定。
- 關注清單與持倉管理。
- 通知中心與交易確認 / 忽略流程。
- 推送裝置註冊 / 停用接口與 H5 設定頁入口已就位，可作為後續客戶端推送主通道的接入點。
- localhost 未配置 SES / Resend 時可回傳 `devCode` 供本機驗證登入流程。

### 訊號與策略

- 定時掃描 active symbols。
- 依 `strategy_rankings`、市場 regime、歷史 `signal_stats` 證據與 degradation penalty 綜合選策略。
- 買入 / 賣出任務生成與交易建議鏈接。
- OHLCV 匯入與異常資料隔離表 `ohlcv_anomalies`。

### 管理與營運

- 獨立 `admin_api` 進程與 `/admin-api/*` 路由。
- 管理總覽、任務面板、操作員、審計、驗收狀態頁。
- Scanner 最近週期與 recent decisions 快取觀測。
- Backtest refresh scheduler 已掛載於 `admin_api`。

### 部署與運行

- Docker Compose 生產堆疊：PostgreSQL、PgBouncer、Redis、API、Admin API、Scanner、message worker、receipt escalation worker、Nginx。
- 前端三入口共用同一 Vite build。
- Nginx 對 `/api`、`/admin-api`、`/app`、`/platform`、`/admin` 做統一路由。

## 系統結構

```text
stock/
├── src/                     # React 前端（三個入口共用）
│   ├── main.tsx             # 路由分流入口
│   ├── App.tsx              # /platform 桌面研究台
│   ├── MobileApp.tsx        # /app 訂閱端 H5
│   ├── AdminApp.tsx         # /admin 管理端
│   ├── pages/               # 各端頁面
│   ├── components/          # 共用元件
│   ├── hooks/               # Auth / API / 圖表等 Hook
│   └── tests/               # 前端與邊界測試
├── server/                  # Node / Express 後端
│   ├── api.ts               # 使用者 API
│   ├── admin-api.ts         # 管理 API
│   ├── email-worker.ts      # 郵件隊列 worker
│   ├── scanner/             # 買賣訊號掃描器
│   ├── routes/              # API routes
│   ├── services/            # 策略、通知、回測、郵件等服務
│   ├── db/                  # schema 與資料庫腳本
│   └── tests/               # 後端測試
├── tests/                   # 部署 / 跨層測試
├── ops/                     # 部署與運維配置
│   ├── Dockerfile
│   ├── Dockerfile.nginx
│   ├── docker-compose.yml
│   ├── nginx.conf
│   ├── ecosystem.config.js
│   └── postgresql.conf.tuning
└── dist-server/             # 後端編譯輸出
```

## 文檔索引

- `README.md`：目前產品定位、架構與開發入口。
- `SUBSCRIPTION_SYSTEM_DESIGN.md`：訂閱產品設計基線與資料模型。
- `ONE_MILLION_DAU_ARCHITECTURE_PLAN.md`：從目前倉庫升到 100 萬 DAU 的分階段架構圖與改造清單。
- `todo.md`：當前仍待完成的工程缺口。
- `WSL_DEPLOY_CHECKLIST.md`：WSL + Docker 的部署流程。
- `update.md`：目前專案近況與文檔對齊摘要。

## 開發與驗證

### 常用命令

```bash
# 安裝依賴
npm ci

# 執行測試
npm test

# 建置前後端
npm run build

# 關鍵讀路徑基線壓測
READPATH_BASE_URL=http://127.0.0.1:3000 \
READPATH_USER_TOKEN=... \
READPATH_ADMIN_TOKEN=... \
npm run benchmark:read-paths

# 生成 Web Push VAPID 金鑰
npm run push:vapid

# 啟動本機前端 / 後端開發
npm run dev
npm run dev:server
npm run dev:admin-server
npm run dev:scanner
npm run dev:email-worker
npm run dev:message-worker
```

### WSL / Docker 部署

```bash
cd /home/nico/.openclaw/workspace-main/stock
docker compose -f ops/docker-compose.yml up -d postgres pgbouncer
docker compose -f ops/docker-compose.yml exec -T postgres psql -U stockuser -d stockdb -f /dev/stdin < server/db/migrate_2026_04_distribution_foundation.sql
docker compose -f ops/docker-compose.yml exec -T postgres psql -U stockuser -d stockdb -f /dev/stdin < server/db/migrate_2026_04_message_receipts_archive_partitioning.sql
npm run build
docker compose -f ops/docker-compose.yml up -d --build
```

如果只更新前端樣式或靜態資源，請先重新建置前端再重建 Nginx：

```bash
npm run build
docker compose -f ops/docker-compose.yml build nginx
docker compose -f ops/docker-compose.yml up -d --force-recreate nginx
```

### 關鍵讀路徑基線壓測

可用來量化目前通知首頁、Task Center、Distribution Console 讀路徑的延遲基線：

```bash
READPATH_BASE_URL=http://127.0.0.1:3000 \
READPATH_USER_TOKEN=<一般使用者 Bearer Token> \
READPATH_ADMIN_TOKEN=<管理員 Bearer Token> \
npm run benchmark:read-paths
```

- `READPATH_BASE_URL`：目標站點，預設 `http://127.0.0.1:3000`
- `READPATH_USER_TOKEN`：給 `/api/notifications` 使用
- `READPATH_ADMIN_TOKEN`：給 `/admin-api/tasks`、`/admin-api/tasks/outbox`、`/admin-api/tasks/receipts`、`/admin-api/distribution` 使用
- 可加上 `READPATH_ITERATIONS`、`READPATH_CONCURRENCY`、`READPATH_WARMUP`、`READPATH_SCENARIOS` 調整壓測規模
- 報告會輸出到 `logs/benchmarks/`，同時生成 `.json` 與 `.md`

## 目前仍在補強的重點

- 強化策略治理與 rolling window 比較，讓 live selection 更可解釋。
- 將 admin 權限從 email whitelist 過渡到更一致的角色 / scope 模型。
- 補齊更完整的 end-to-end 與部署驗證。
- 持續清理舊桌面預警時期留下的命名與文件殘留。

## 通知分發現況

- `notifications` 仍是站內通知事實源。
- `message_outbox` 已接入統一分發入口，可透過 `MESSAGE_OUTBOX_MODE=shadow|active` 控制是否只鏡像、或改走異步分發。
- `push_subscriptions` 與 `/api/notifications/push-subscriptions` 已就位，`/app` 的設定頁可管理目前裝置的推送綁定。
- `/app` 設定頁現在可直接對目前裝置發送測試推送，用來驗證 Web Push 金鑰、Service Worker 與瀏覽器通知權限是否都已就緒。
- `message-worker` 會在 `active` 模式下優先做 Web Push 分發，失敗或無裝置時再把內容回退到 `email_queue`。
- `message_receipts` 已包含人工跟進欄位，逾期未確認的關鍵回執會進入 admin 人工跟進隊列，可被認領、記錄備註與結案。
- `/admin/distribution` 提供完整分發控制台，依賴 `push_subscriptions`、`message_outbox`、`message_receipts` 三張表；舊資料庫部署前需先跑 foundation migration。
- 正式部署若要讓訂閱端 watchlist / portfolio 的標的自動進入掃描 universe，必須啟動獨立 `scanner` 進程；單靠 `/platform` 手動加的桌面監控標的不足以覆蓋全部訂閱用戶。

### Web Push Smoke Test

1. 執行 `npm run push:vapid` 產生一組 VAPID 金鑰。
2. 將 public key 同時填入 `WEB_PUSH_PUBLIC_KEY` 與 `VITE_WEB_PUSH_PUBLIC_KEY`，private key 填入 `WEB_PUSH_PRIVATE_KEY`，並設定 `WEB_PUSH_SUBJECT`。
3. 重新 build 或重啟前後端，確保 `/app` 設定頁拿到最新公鑰。
4. 登入 `/app/settings`，先啟用這台裝置的推送，再點「發送測試推送」。
5. 若要驗證正式訊號分發，再把 `MESSAGE_OUTBOX_MODE=active` 並啟動 `message-worker`。

## 資料庫變更

- 若目標環境是舊版資料庫，部署通知分發與 `/admin/distribution` 前請先執行 [server/db/migrate_2026_04_distribution_foundation.sql](server/db/migrate_2026_04_distribution_foundation.sql)。

```bash
docker compose -f ops/docker-compose.yml up -d postgres pgbouncer
docker compose -f ops/docker-compose.yml exec -T postgres psql -U stockuser -d stockdb -f /dev/stdin < server/db/migrate_2026_04_distribution_foundation.sql
docker compose -f ops/docker-compose.yml exec -T postgres psql -U stockuser -d stockdb -f /dev/stdin < server/db/migrate_2026_04_message_receipts_archive_partitioning.sql
```

- 若環境已開始使用 `message_receipts_archive`，再執行一次 [server/db/migrate_2026_04_message_receipts_archive_partitioning.sql](server/db/migrate_2026_04_message_receipts_archive_partitioning.sql)，把既有 archive 表轉成按月分區，並回填舊資料到對應月份分區。

- 若環境只缺 `message_receipts` 的人工跟進欄位，也可以單獨執行 [server/db/migrate_2026_04_receipt_follow_up.sql](server/db/migrate_2026_04_receipt_follow_up.sql)。

- 若是全新環境，直接套用 [server/db/schema.sql](server/db/schema.sql) 即可，不需要額外再跑 migration。

## 參考說明

- 本倉庫使用 `docker compose -f ops/docker-compose.yml`，不要依賴未安裝的 `docker-compose` 二進位。
- `README` 描述的是「當前倉庫現況」。若要看完整資料模型與產品流程，請以 `SUBSCRIPTION_SYSTEM_DESIGN.md` 為設計基線。





# 從當前倉庫出發，升到 100 萬 DAU 的分階段架構圖與改造清單

> 版本：2026-04-02
>
> 目標：不是重寫一個新系統，而是從這個倉庫目前已存在的 `api / admin_api / scanner / worker / PostgreSQL / Redis / Nginx` 出發，逐階段升級到可承接 100 萬 DAU 的訂閱平台。

## 1. 範圍與前提

- 本文以目前倉庫中的部署與程式結構為基線：`ops/docker-compose.yml`、`server/api.ts`、`server/admin-api.ts`、`server/scanner/index.ts`、`server/message-worker.ts`、`server/receipt-escalation-worker.ts`。
- 核心產品面仍維持三端：`/app` 訂閱端、`/platform` 桌面端、`/admin` 管理端。
- 100 萬 DAU 的壓力主要來自訂閱端；管理端流量通常小得多，但權限更高、查詢更重；桌面端更像訊號控制台與研究面，不應再承擔正式生產掃描主體。
- 升級原則是：先拆運行單元，再拆資料熱點，最後才拆服務邊界；避免過早把現有倉庫打碎成過度微服務。

## 2. 當前基線

### 2.1 目前真實運行架構

```mermaid
flowchart LR
    user[訂閱端 /app]
    admin[管理端 /admin]
    platform[桌面端 /platform]
    nginx[Nginx]
    api[api\nserver/api.ts]
    adminApi[admin_api\nserver/admin-api.ts]
    scanner[scanner\nserver/scanner/index.ts]
    msgWorker[message_worker]
    receiptWorker[receipt_escalation_worker]
    pg[(PostgreSQL + PgBouncer)]
    redis[(Redis)]
    push[Web Push / Email]

    user --> nginx
    admin --> nginx
    platform --> nginx
    nginx --> api
    nginx --> adminApi

    api --> pg
    api --> redis
    adminApi --> pg
    adminApi --> redis
    scanner --> pg
    scanner --> redis
    msgWorker --> pg
    msgWorker --> redis
    receiptWorker --> pg
    receiptWorker --> redis
    msgWorker --> push
```

### 2.2 當前程式與部署特徵

| 區塊 | 當前實作 | 目前優點 | 目前瓶頸 |
| --- | --- | --- | --- |
| Edge | `ops/nginx.conf` + `ops/docker-compose.yml` | 簡單、好部署 | 單入口、無 CDN / WAF / 邊緣限流 |
| User API | `server/api.ts` | 單倉庫、改動快 | 認證、帳戶、watchlist、portfolio、notification 都在同一個 HTTP 進程 |
| Admin API | `server/admin-api.ts` | 已獨立進程 | 仍共用主庫與 Redis，重查詢會搶資源 |
| Signal Engine | `server/scanner/index.ts` | 已有獨立 scanner | 仍是單實例、未做 symbol shard / market-data 隔離 |
| Notification | `server/message-worker.ts`、`message_outbox` | 已有 outbox 模式 | 還沒有獨立事件總線，delivery 狀態和主業務共庫 |
| Data | PostgreSQL + PgBouncer + Redis | 對現在的複雜度剛好 | 主庫混合 OLTP、通知、報表、策略資料，擴展邊界不清楚 |
| Cache / Rate Limit | `server/core/cache.ts`、`server/middleware/rateLimiter.ts` | 已有 Redis 版限流與快取 | Redis 仍是單點，且存在記憶體 fallback，不能當成 1M DAU 的正式容量方案 |

### 2.3 升到 100 萬 DAU 前，必須先承認的事

- 現在這個倉庫不是「不能擴」，而是「還處於單區單主庫單 Redis 的產品驗證架構」。
- 真正的壓力不會先打爆管理端，而會先打在：登入 / session、watchlist 同步、通知查詢、push fanout、scanner 讀行情與寫 signal。
- 100 萬 DAU 的核心不是把 Express 換掉，而是把「同步路徑變短、非同步路徑變穩、熱資料與冷資料分層」。

## 3. 分階段總覽

| 階段 | 建議容量帶 | 目標 | 關鍵手段 |
| --- | --- | --- | --- |
| Phase 0 | 現況到 1 萬 DAU | 產品正確性、把 server-side 掃描鏈跑順 | Compose 單區、單主庫、獨立 scanner / worker |
| Phase 1 | 1 萬到 5 萬 DAU | 單區高可用 | stateless API、託管 PostgreSQL / Redis、CDN、全鏈路觀測 |
| Phase 2 | 5 萬到 20 萬 DAU | 讀寫熱點拆分 | 讀寫分離、通知資料拆庫、scanner shard、正式事件流 |
| Phase 3 | 20 萬到 50 萬 DAU | 事件化擴展 | Signal Bus、Notification Orchestrator、搜尋與分析存儲拆開 |
| Phase 4 | 50 萬到 100 萬 DAU | 區域級高可用 | 多 AZ、熱點隔離、跨區備援、容量治理與演練 |

## 4. Phase 0：把目前倉庫變成「可放大」的基線

### 4.1 目標

- 保持單倉庫、單語言、單主資料模型。
- 先把生產正式訊號來源固定為 server-side scanner，而不是靠 `/platform` 在線桌面頁面撐正式掃描。
- 讓所有正式通知都走 `notifications -> message_outbox -> message_worker` 這條主鏈。

### 4.2 架構圖

```mermaid
flowchart LR
    subgraph SingleRegion[單區 Compose / VM]
        nginx[Nginx]
        api[User API]
        adminApi[Admin API]
        scanner[Scanner]
        msgWorker[Message Worker]
        receiptWorker[Receipt Worker]
        pg[(PostgreSQL + PgBouncer)]
        redis[(Redis)]
    end

    app[訂閱端]
    admin[管理端]
    platform[桌面端]
    provider[Push / Email Provider]

    app --> nginx
    admin --> nginx
    platform --> nginx
    nginx --> api
    nginx --> adminApi
    api --> pg
    api --> redis
    adminApi --> pg
    adminApi --> redis
    scanner --> pg
    scanner --> redis
    msgWorker --> pg
    msgWorker --> redis
    receiptWorker --> pg
    receiptWorker --> redis
    msgWorker --> provider
```

### 4.3 改造清單

- [ ] 正式環境固定啟動 `api`、`admin_api`、`scanner`、`message_worker`、`receipt_escalation_worker`，不再依賴桌面端在線狀態補掃描。
- [ ] 把 `MESSAGE_OUTBOX_MODE` 固定為 `active`，只保留管理端手動測試走同步直發。
- [ ] 清掉任何會讓正式鏈路繞過 outbox 的隱性特例。
- [ ] 為 `scanner`、`message_worker`、`admin_api` 補健康檢查與最近一次 heartbeat 指標。
- [ ] 對登入、watchlist、portfolio、notifications 首頁查詢建立基線壓測數據。
- [ ] 對 `notifications`、`message_outbox`、`message_receipts` 補時間分區或至少月度分區計劃。
- [ ] 確保所有 in-memory fallback 只作為降級，不作為正式容量設計。

### 4.4 退出條件

- 有穩定的 server-side scanner cycle。
- 所有正式訊號都可從 DB / outbox / receipt 追蹤閉環。
- 可以回答「某條 push 為何發出、發給誰、在哪一步失敗」。

## 5. Phase 1：1 萬到 5 萬 DAU，先做單區高可用，不急著微服務

### 5.1 目標

- 保持單區部署，但不能再是單機單容器思路。
- 讓 API 層完全無狀態化，前端靜態資源出 Edge，資料庫與 Redis 改為託管方案。

### 5.2 架構圖

```mermaid
flowchart LR
    user[訂閱端 / 管理端 / 桌面端] --> edge[CDN + WAF + TLS]
    edge --> lb[ALB / API Gateway]

    lb --> apiPool[User API Pods]
    lb --> adminPool[Admin API Pods]

    apiPool --> redis[(Managed Redis)]
    adminPool --> redis
    apiPool --> pgPrimary[(PostgreSQL Primary)]
    adminPool --> pgReplica[(PostgreSQL Read Replica)]
    pgPrimary --> pgReplica

    scannerPool[Scanner Pods] --> pgReplica
    scannerPool --> redis
    msgPool[Message Workers] --> pgPrimary
    msgPool --> redis
    receiptPool[Receipt Workers] --> pgPrimary
    receiptPool --> redis
    msgPool --> push[Web Push / Email]
```

### 5.3 改造清單

- [ ] 把 `dist` 靜態資源移到 CDN，Nginx 只保留 API reverse proxy 或直接退場到 ALB / ingress。
- [ ] `api`、`admin_api`、`scanner`、`message_worker`、`receipt_escalation_worker` 改成可獨立水平擴容的部署單元。
- [ ] PostgreSQL 換到託管主從架構，scanner / admin 類重讀場景先打 read replica。
- [ ] Redis 換到託管實例，session、rate limit、cache 統一收斂到 Redis，不再依賴 Node 記憶體當容量方案。
- [ ] 為登入、watchlist 同步、notification inbox 補 API 級 idempotency key。
- [ ] 補 OpenTelemetry、Prometheus 指標、集中日誌、告警規則。
- [ ] 為 `scanner` 加 symbol 數量、單輪耗時、行情失敗率、signal 產出率的 metrics。
- [ ] 對高頻查詢頁面引入明確 cache key / TTL，而不是讓每個頁面都直接打主庫。

### 5.4 這一階段不要做的事

- [ ] 不要急著把 `server/api.ts` 拆成十幾個小服務。
- [ ] 不要在沒有流量數據前就上多區多活。
- [ ] 不要把 PostgreSQL 過早替換成一套全新主資料庫。

### 5.5 退出條件

- API 可以做多副本滾動發布。
- 單個 API pod 掛掉不影響登入與通知查詢。
- scanner / worker 可獨立重啟與擴容。
- 主庫壓力主要來自寫入，而不是被報表與掃描讀流量拖垮。

## 6. Phase 2：5 萬到 20 萬 DAU，先拆熱點，不先拆組織圖

### 6.1 目標

- 把現在共庫裡最重的兩種壓力拆開：核心用戶資料壓力，和通知 / signal / delivery 壓力。
- scanner 不再是單一循環，而是可分片的工作池。

### 6.2 架構圖

```mermaid
flowchart LR
    edge[CDN + WAF] --> gateway[API Gateway]

    gateway --> userApi[User API]
    gateway --> adminApi[Admin API]
    gateway --> ingestApi[Signal Ingest API]

    userApi --> coreDb[(Core PostgreSQL)]
    userApi --> redis[(Redis Cluster)]
    adminApi --> readDb[(Read Replica / Reporting Replica)]
    adminApi --> redis

    ingestApi --> bus[(Redis Streams / Kafka-Compatible Bus)]
    scannerShardA[Scanner Shard A] --> bus
    scannerShardB[Scanner Shard B] --> bus
    marketData[Market Data Fetcher] --> scannerShardA
    marketData --> scannerShardB

    bus --> notifOrch[Notification Orchestrator]
    notifOrch --> notifDb[(Notification PostgreSQL)]
    notifOrch --> fanout[Push / Email Workers]
```

### 6.3 改造清單

- [ ] 把 `users / sessions / user_watchlist / user_portfolio / user_account` 保留在 Core PostgreSQL。
- [ ] 把 `notifications / message_outbox / message_receipts` 拆到 Notification PostgreSQL，避免通知寫入把主交易資料拖慢。
- [ ] 把 scanner 改成 shard 模式：可按 symbol hash、交易所、市場時段分片。
- [ ] 引入正式事件流，至少先支撐 `signal-generated`、`notification-enqueued`、`delivery-failed` 三類事件。
- [ ] 把行情抓取從 scanner 主邏輯中抽出成 market-data fetcher / cache，避免每個 scanner shard 重複打外部行情源。
- [ ] 對 `/api/search`、管理端列表、通知查詢建立 read model 或快取層。
- [ ] 全面梳理 idempotency：同一 signal 不應重複 fanout、同一 receipt 不應重複升級。
- [ ] 為通知鏈增加 DLQ 與 replay 能力。

### 6.4 退出條件

- 通知洪峰不再直接衝擊核心用戶庫。
- scanner 可按 symbol 規模水平擴展，而不是只靠單進程跑更久。
- 任何一個 delivery worker 掛掉，只會造成 backlog，不會造成資料丟失。

## 7. Phase 3：20 萬到 50 萬 DAU，進入事件化與資料分層

### 7.1 目標

- 將查詢、分析、通知、策略評估各自落到適合的資料層。
- 把「對外查詢」和「內部策略 / 分析」完全解耦。

### 7.2 架構圖

```mermaid
flowchart LR
    edge[Global Edge] --> gateway[API Gateway]

    gateway --> bffUser[User BFF]
    gateway --> bffAdmin[Admin BFF]

    bffUser --> coreDb[(Core PostgreSQL)]
    bffUser --> inboxRead[(Inbox Read Model)]
    bffAdmin --> search[(OpenSearch / Search Index)]
    bffAdmin --> report[(Reporting Read Model)]

    signalBus[(Signal Bus)] --> signalEngine[Scanner / Signal Engine Cluster]
    signalBus --> notifOrch[Notification Orchestrator]
    signalBus --> analytics[ClickHouse / Analytics]

    marketStore[(OHLCV / Object Storage + Warm Cache)] --> signalEngine
    notifOrch --> notifDb[(Notification PostgreSQL)]
    notifOrch --> fanout[Push / Email Fanout Cluster]
    fanout --> provider[Push Provider / Email Provider]
```

### 7.3 改造清單

- [ ] 對通知首頁、歷史訊息、管理端列表建立明確的 read model，不再每次臨時 join 大表。
- [ ] 對搜尋類場景導入搜尋索引，而不是讓 PostgreSQL 同時承擔 OLTP 與高維搜尋。
- [ ] 將歷史 OHLCV、回測結果、signal evidence 遷到物件儲存 + 分析型資料庫，避免與主業務 IOPS 搶資源。
- [ ] 把 `strategy_rankings`、`signal_stats`、regime 計算改成可獨立調度的批處理 / 流處理作業。
- [ ] 讓 `scanner` 從「跑一次大 for-loop」升級為「從市場資料與策略任務池取工作」。
- [ ] 讓通知編排成為獨立職責：模板、渠道選擇、頻控、靜默時段、重試策略全部收斂到 Orchestrator。
- [ ] 讓管理端只讀 read model，不直接壓主庫做運營大查詢。

### 7.4 退出條件

- 主庫只承擔核心交易式資料。
- 管理端與分析查詢已基本不壓主庫。
- 通知與分析都能獨立擴容，不綁死在 API 進程生命周期裡。

## 8. Phase 4：50 萬到 100 萬 DAU，做區域級高可用與容量治理

### 8.1 目標

- 不是再加更多服務名，而是讓單區故障、單個供應商故障、通知洪峰、行情異常都能被吸收。
- 100 萬 DAU 必須把「可恢復能力」當成功能，而不是運維補救。

### 8.2 目標架構圖

```mermaid
flowchart LR
    client[訂閱端 / 管理端 / 桌面端] --> edge[CDN + WAF + Bot Protection]
    edge --> gateway[Global API Gateway]

    gateway --> userPlane[User API Plane]
    gateway --> adminPlane[Admin API Plane]
    gateway --> ingestPlane[Signal Ingest Plane]

    userPlane --> coreDb[(Core PostgreSQL Cluster)]
    userPlane --> redis[(Redis Cluster)]
    adminPlane --> search[(Search + Reporting)]

    ingestPlane --> signalBus[(Kafka / Redpanda)]
    signalBus --> scannerCluster[Signal Engine Cluster]
    signalBus --> notifOrch[Notification Orchestrator Cluster]
    signalBus --> analytics[Analytics / ClickHouse]

    scannerCluster --> marketCache[(Market Data Cache)]
    notifOrch --> notifDb[(Notification PostgreSQL Cluster)]
    notifOrch --> fanout[Regional Fanout Workers]
    fanout --> webpush[Web Push Provider]
    fanout --> email[Email Provider]

    backup[Cross-Region Warm Standby] -.dr sync.-> coreDb
    backup -.dr sync.-> notifDb
```

### 8.3 改造清單

- [ ] 全站進入多 AZ 部署，User API、Admin API、Signal Ingest、Worker 各自有最少副本數與自動擴縮。
- [ ] 對核心 PostgreSQL 與 Notification PostgreSQL 分別做備份、只讀副本、故障切換演練。
- [ ] 對 Web Push / Email 建立 provider 級熔斷與降級，不讓單一供應商把整個通知鏈拖死。
- [ ] 建立跨區 warm standby，至少做到 RPO / RTO 可量化。
- [ ] 對 scanner、fanout、notification orchestration 做容量預估與回壓機制。
- [ ] 對市場資料源建立多供應商或冷熱備策略，避免 Yahoo / 單來源成為平台級單點。
- [ ] 補齊 GameDay：DB failover、Redis failover、push provider outage、notification backlog、scanner bus 堵塞。
- [ ] 補齊成本治理：按 symbol 熱度、用戶活躍度、通知優先級做分層，不要讓所有人都用同一個最貴鏈路。

### 8.4 退出條件

- 單 AZ 故障不致全站不可用。
- 單個通知供應商故障不致所有通知靜默。
- 單個 scanner shard 堵塞不致整體 signal 停擺。
- 故障恢復已不是人工臨場處置，而是有預案與演練記錄。

## 9. 直接對應到當前倉庫的拆分映射

| 當前文件 / 模組 | 近期角色 | 中期角色 | 100 萬 DAU 時的建議定位 |
| --- | --- | --- | --- |
| `server/api.ts` | User API 單體入口 | User API / BFF | User Plane，專注帳戶、watchlist、portfolio、notification query |
| `server/admin-api.ts` | 獨立 admin 入口 | Admin API | Admin Plane，只讀 read model 與運營流程 |
| `server/scanner/index.ts` | 單實例 scanner | Sharded signal worker | Signal Engine Cluster |
| `server/routes/signalIngest.ts` | 桌面 / 外部 signal ingest | Ingest API | Ingest Plane，接入內外部 signal source |
| `server/message-worker.ts` | 單 worker fanout | Fanout worker pool | Regional Fanout Workers |
| `server/services/messageDistribution.ts` | 通知編排邏輯核心 | Notification Orchestrator 核心 | 可獨立為通知編排服務 |
| `server/services/backtestRefreshScheduler.ts` | 定時刷新 | Batch job | 策略離線計算 / 排名任務 |
| `server/db/pool.ts` | 單 pool | 分庫後多 pool | 每個 plane / service 自有 pool 與連線預算 |
| `server/core/cache.ts` | Redis + L1 cache | Managed Redis + read model | Clustered cache + event-driven invalidation |

## 10. 最小必做清單

如果你的目標不是寫一份漂亮藍圖，而是真的要往 100 萬 DAU 走，下面這 10 項是最不能跳過的：

- [ ] 把正式 signal source 完全 server-side 化，桌面端只作研究 / 驗證 / 補充來源。
- [ ] 把所有正式通知流量收斂到 outbox + worker，不要 API 同步直發。
- [ ] 對 `notifications` / `outbox` / `receipts` 做獨立資料層規劃。
- [ ] 讓 API 無狀態化，可水平擴容。
- [ ] 讓 scanner 可按 symbol shard 水平擴容。
- [ ] 讓市場資料抓取與 signal 計算解耦。
- [ ] 讓管理端改讀 read model，不再重壓主庫。
- [ ] 對推送、郵件、重試、失敗回補建立 DLQ 與 replay。
- [ ] 對容量、成本、可用性建立觀測與告警，不再只靠人工看日誌。
- [ ] 在 30 萬 DAU 之前就做故障演練，不要等到 100 萬 DAU 才第一次 failover。

## 11. 明確不建議的路線

- 不建議直接把現有倉庫改造成十幾個獨立 repo。
- 不建議在 Phase 1 就上多區多活寫入。
- 不建議在沒有事件總線前先做大量服務拆分。
- 不建議讓 `/platform` 的前端執行時繼續承擔正式訊號引擎。
- 不建議讓 PostgreSQL 同時做主交易庫、全文搜尋、分析倉、通知洪峰寫入池。

## 12. 建議執行順序

1. 先把 Phase 0 做紮實：正式 scanner、正式 outbox、正式 worker、正式追蹤閉環。
2. 再做 Phase 1：Edge、託管 DB/Redis、多副本 API、觀測。
3. 再做 Phase 2：通知拆庫、scanner shard、正式事件流。
4. 接著做 Phase 3：read model、search、analytics、OHLCV 分層。
5. 最後做 Phase 4：多 AZ、跨區備援、GameDay、成本治理。

如果只能先做三件事，我會優先做這三件：

1. 讓 `scanner`、`message_worker`、`receipt_escalation_worker` 成為可觀測、可擴容、可重放的正式後台鏈路。
2. 把通知資料從核心用戶資料中拆開。
3. 把市場資料抓取、signal 計算、通知 fanout 三條路徑分離。










# 📈 Stock 訂閱系統 — 產品設計基線

> **版本**: v1.1.0 | **日期**: 2026-04-01 | **狀態**: 產品方向已定，實作持續迭代中
>
> 本文檔定義 stock 專案的對外產品方向、資料模型與主要流程。
> `README.md` 用於說明目前倉庫現況、模組分工與開發 / 部署方式；
> 本文檔聚焦訂閱產品設計，不再單獨承擔所有實作狀態說明。

## 文檔對齊說明

- 對外用戶入口是 `/app` 訂閱端 H5，但整體產品核心在 `/platform` 的監控與訊號引擎。
- `/app` 負責低交互、離線優先的資料錄入與訂閱啟動。
- `/platform` 負責監控、預警判定、通知內容組裝與歷史資料利用。
- `/admin` 為營運、風控與驗收後台，對應獨立 `admin_api` 服務。
- 本文資料模型與流程仍是主要設計基線；若與當前倉庫實作狀態有差異，請以 `README.md` 的現況說明與 `todo.md` 的缺口清單為補充。

---

## 目录

1. [项目概述](#1-项目概述)
2. [系统架构](#2-系统架构)
3. [数据库完整 Schema](#3-数据库完整-schemapostgresql)
4. [资金闭环模型](#4-资金闭环模型)
5. [用户全流程](#5-用户全流程步骤--到-)
6. [邮件内容模板](#6-邮件内容模板)
7. [手机端 H5 页面设计](#7-手机端-h5-页面设计)
8. [API 接口清单](#8-api-接口清单)
9. [技术栈与依赖](#9-技术栈与依赖)
10. [目录结构](#10-目录结构)
11. [开发计划 PR 路线](#11-开发计划pr-路线)
12. [成本估算](#12-成本估算)
13. [安全设计](#13-安全设计)
14. [SmartClean Framework 提取方案](#14-smartclean-framework-提取方案)

---

## 1. 项目概述

### 1.1 产品定位

將原始股票分析工具擴展為**由訂閱端、桌面端、管理端組成的訂閱與預警系統**，
其中桌面端是監控與訊號核心，訂閱端是資料採集與訂閱啟動入口，管理端是控制面。
整體系統幫助普通用戶解決兩個核心痛點：

| 模块 | 痛点 | 解决方案 |
|------|------|---------|
| **模块 1 — 买入时机** | 用户不知道什么时候该买 | 系统扫描信号 → 生成结构化通知与精确买入股数 / 金额建议 |
| **模块 2 — 卖出时机** | 用户不知道什么时候该卖 | 系统按用户成本逐人计算 → 分批止盈 / 止损建议，并按渠道分发 |

### 1.2 核心设计原则

- **郵箱驗證碼登入**：無密碼，零門檻
- **訂閱端離線優先**：網頁盡量在本地完成資料錄入與可用性，僅在關鍵節點與服務端同步
- **站內通知是事實源**：所有提醒先落站內通知，保證可追蹤、可補發
- **客戶端推送是主喚醒渠道**：即時喚醒以推送為主，網頁仍以設定、確認與查閱為主
- **郵件作為兜底與摘要渠道**：關鍵提醒、冷用戶回補與摘要通知保留郵件能力
- **倉位管理閉環**：系統建議精確到股數和金額，使用者可確認 / 調整 / 忽略
- **桌面端是訊號核心**：監控、預警、模板郵件與實時清單同步以桌面端為中心
- **管理端是控制面**：營運、驗收、人工介入與稽核能力集中在管理端
- **歷史資料是核心資產**：已累積的數 GB 歷史資料需持續用於回測、排序、證據與推薦
- **一步到位**：PostgreSQL 資料模型面向大規模日活設計，不做第二套資料遷移規劃

### 1.3 當前產品目標

#### 目標 1 — 訂閱端

- 使用者透過郵箱驗證碼登入。
- 使用者錄入三類關鍵資料：訂閱股票、已持倉股票、現金。
- 系統以這三類資料形成推薦與通知的最小輸入閉環。
- 訂閱端功能以離線可用為目標，本地先完成操作與保存。
- 使用者在錄入完成後，透過「開始訂閱」做一次關鍵上行同步，盡量減少服務端壓力。
- 設計目標是讓訂閱端交互模式可支撐單機 300 萬日活等級的壓力模型。

#### 目標 2 — 後台管理

- 管理訂閱用戶、營運任務、人工處理、驗收與審計。
- 作為訂閱平台的控制面與營運面，不承擔核心即時訊號生成。

#### 目標 3 — 桌面端

- 桌面端是專案核心，負責實時監控與預警判定。
- 訂閱端用戶選擇的股票，應能即時載入桌面端監控列表。
- 當股票觸發預警訊號時，桌面端以模板組裝通知內容，優先走推送 / 站內提醒，郵件保留作為兜底與摘要渠道。
- 主要訊號類型包含買入、賣出、分批買入、分批賣出，以及後續擴展的其他策略訊號。

#### 目標 4 — 歷史資料利用

- 既有數 GB 歷史資料要被充分利用。
- 歷史資料需持續支撐回測、策略排名、regime 判定、signal evidence 與個人化推薦。

### 1.4 目标规模

| 指标 | 数值 |
|------|------|
| 目标日活 | 300 万 |
| 注册用户 | 5000 万 |
| 关注记录 | 2.5 亿条 |
| 持仓记录 | 1 亿条 |
| 每日主动触达 | 以站內通知 / 客戶端推送為主，郵件僅承擔兜底與摘要 |
| 通知记录 | 数十亿（按月分区）|

---

## 2. 系统架构

### 2.1 架构图

```
                         ┌─────────────────────┐
                         │     用户手机端        │
                         │  ① H5 网页（设置）    │
                         │  ② 邮箱（收通知）     │
                         └──────────┬──────────┘
                                    │
                         ┌──────────▼──────────┐
                         │       Nginx          │
                         │  SSL / gzip / 静态   │
                         │  HTTP/3 + 零拷贝     │
                         └──────────┬──────────┘
                                    │
                    ┌───────────────┼───────────────┐
                    │               │               │
           ┌────────▼──────┐ ┌─────▼──────┐ ┌──────▼───────┐
             │  Express API  │ │  Scanner   │ │ Message/     │
             │  (HTTP 服务)   │ │ (定时扫描)  │ │ Email Worker │
             │  端口 3000     │ │ 每5分钟     │ │ 持续运行     │
             └───────┬───────┘ └─────┬──────┘ └──────┬───────┘
               │               │               │
             ┌───────┴───────────────┴───────────────┴───────┐
           │                                               │
    ┌──────▼──────┐                              ┌─────────▼─────────┐
    │  PostgreSQL  │                              │      Redis        │
    │  + PgBouncer │                              │  L1+L2 缓存       │
    │  持久化存储   │                              │  Session / 限流   │
    └─────────────┘                              └───────────────────┘
```

### 2.2 五个进程

| 进程 | 职责 | 运行方式 |
|------|------|---------|
| **API** | HTTP 接口，处理登录/设置/确认 | Express，PM2 管理 |
| **Scanner** | 定时扫描 symbol，生成买卖信号 | 独立 Node 进程，每 5 分钟一轮 |
| **Message Worker** | 消費 `message_outbox`，優先做推送分發，必要時回退到郵件 | 獨立 Node 進程，持續輪詢 |
| **Email Worker** | 消费 `email_queue`，发送邮件 | 独立 Node 进程，持续轮询 |
| **Scheduler** | cron 任务：分区维护、物化视图刷新 | 复用 Scanner 进程的定时器 |

### 2.3 容量估算

| 资源 | 估算 |
|------|------|
| API QPS | 極低頻交互為目標，訂閱端以離線優先 + 關鍵節點單次同步降低壓力 |
| Scanner 每轮 | 5000 unique symbols × 5ms = **25 秒**，远小于 5 分钟间隔 |
| 邮件峰值 | 热门 symbol 触发 → 50 万封，Amazon SES 10K/秒 = **50 秒** |
| PostgreSQL | 连接池 40（PgBouncer），pool_mode=transaction |
| Redis | 2GB 内存，allkeys-lru |

---

## 3. 数据库完整 Schema（PostgreSQL）

### 3.0 扩展与全局设置

```sql
-- ═══ 扩展 ═══
CREATE EXTENSION IF NOT EXISTS pgcrypto;     -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pg_trgm;      -- 模糊搜索

-- ═══ 枚举类型 ═══
CREATE TYPE user_plan     AS ENUM ('free','pro','premium');
CREATE TYPE signal_type   AS ENUM ('buy','sell','add','stop_loss');
CREATE TYPE trade_action  AS ENUM ('buy','sell','add');
CREATE TYPE trade_status  AS ENUM ('pending','confirmed','adjusted','ignored','expired');
CREATE TYPE email_status  AS ENUM ('pending','sending','sent','failed');
CREATE TYPE order_status  AS ENUM ('pending','paid','refunded','cancelled');
```

### 3.1 users — 用户表

```sql
CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL,
  name          TEXT,
  plan          user_plan NOT NULL DEFAULT 'free',
  locale        TEXT NOT NULL DEFAULT 'zh-CN',
  timezone      TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  is_active     BOOLEAN NOT NULL DEFAULT true,
  last_login_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra         JSONB DEFAULT '{}'::jsonb
);

CREATE UNIQUE INDEX idx_users_email ON users (lower(email));
CREATE INDEX idx_users_active ON users (is_active) WHERE is_active = true;
CREATE INDEX idx_users_plan ON users (plan);
```

### 3.2 email_codes — 邮箱验证码

```sql
CREATE TABLE email_codes (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email      TEXT NOT NULL,
  code       TEXT NOT NULL,
  purpose    TEXT NOT NULL DEFAULT 'login',
  ip         INET,
  used_at    TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_email_codes_lookup ON email_codes (lower(email), code)
  WHERE used_at IS NULL;
CREATE INDEX idx_email_codes_expire ON email_codes (expires_at)
  WHERE used_at IS NULL;
```

### 3.3 sessions — 会话

```sql
CREATE TABLE sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  TEXT NOT NULL UNIQUE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_info JSONB DEFAULT '{}'::jsonb,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expire ON sessions (expires_at);
```

### 3.4 symbols — 标的基础信息

```sql
CREATE TABLE symbols (
  symbol      TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  name_zh     TEXT,
  asset_type  TEXT NOT NULL DEFAULT 'equity',
  exchange    TEXT,
  sector      TEXT,
  market_cap  BIGINT,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra       JSONB DEFAULT '{}'::jsonb
);

CREATE INDEX idx_symbols_trgm_name ON symbols
  USING gin (name gin_trgm_ops);
CREATE INDEX idx_symbols_trgm_symbol ON symbols
  USING gin (symbol gin_trgm_ops);
CREATE INDEX idx_symbols_type ON symbols (asset_type);
```

### 3.5 ohlcv — K 线缓存

```sql
CREATE TABLE ohlcv (
  symbol  TEXT NOT NULL REFERENCES symbols(symbol),
  ts      TIMESTAMPTZ NOT NULL,
  tf      TEXT NOT NULL DEFAULT '1d',
  o       NUMERIC(18,6) NOT NULL,
  h       NUMERIC(18,6) NOT NULL,
  l       NUMERIC(18,6) NOT NULL,
  c       NUMERIC(18,6) NOT NULL,
  v       BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (symbol, tf, ts)
);

CREATE INDEX idx_ohlcv_recent ON ohlcv (symbol, tf, ts DESC);
```

### 3.6 user_account — 用户资金账户

```sql
CREATE TABLE user_account (
  user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  total_capital NUMERIC(18,2) NOT NULL,
  currency      TEXT NOT NULL DEFAULT 'USD',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra         JSONB DEFAULT '{}'::jsonb
);
```

### 3.7 user_watchlist — 关注清单（模块 1）

```sql
CREATE TABLE user_watchlist (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol    TEXT NOT NULL REFERENCES symbols(symbol),
  notify    BOOLEAN NOT NULL DEFAULT true,
  min_score SMALLINT NOT NULL DEFAULT 65
            CHECK (min_score BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra      JSONB DEFAULT '{}'::jsonb,
  UNIQUE (user_id, symbol)
);

CREATE INDEX idx_watchlist_symbol ON user_watchlist (symbol)
  WHERE notify = true;
CREATE INDEX idx_watchlist_user ON user_watchlist (user_id);
```

### 3.8 user_portfolio — 持仓管理（模块 2）

```sql
CREATE TABLE user_portfolio (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol        TEXT NOT NULL REFERENCES symbols(symbol),
  shares        NUMERIC(18,6) NOT NULL,
  avg_cost      NUMERIC(18,6) NOT NULL,
  total_capital NUMERIC(18,2) NOT NULL,
  target_profit NUMERIC(5,4) NOT NULL DEFAULT 0.15,
  stop_loss     NUMERIC(5,4) NOT NULL DEFAULT 0.08,
  notify        BOOLEAN NOT NULL DEFAULT true,
  notes         TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra         JSONB DEFAULT '{}'::jsonb,
  UNIQUE (user_id, symbol)
);

CREATE INDEX idx_portfolio_symbol ON user_portfolio (symbol)
  WHERE notify = true;
CREATE INDEX idx_portfolio_user ON user_portfolio (user_id);
```

### 3.9 signals — 信号记录

```sql
CREATE TABLE signals (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol     TEXT NOT NULL,
  type       signal_type NOT NULL,
  score      SMALLINT NOT NULL CHECK (score BETWEEN 0 AND 100),
  price      NUMERIC(18,6) NOT NULL,
  reasons    TEXT[] NOT NULL DEFAULT '{}',
  analysis   JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_signals_symbol ON signals (symbol, created_at DESC);
CREATE INDEX idx_signals_type ON signals (type, created_at DESC);
```

### 3.10 trade_log — 交易建议记录

```sql
CREATE TABLE trade_log (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id),
  symbol           TEXT NOT NULL,
  action           trade_action NOT NULL,

  -- 系统建议
  suggested_shares NUMERIC(18,6) NOT NULL,
  suggested_price  NUMERIC(18,6) NOT NULL,
  suggested_amount NUMERIC(18,2) NOT NULL,

  -- 用户实际（确认后填入）
  actual_shares    NUMERIC(18,6),
  actual_price     NUMERIC(18,6),
  actual_amount    NUMERIC(18,2),

  -- 状态与安全
  signal_id        UUID REFERENCES signals(id),
  status           trade_status NOT NULL DEFAULT 'pending',
  link_token       TEXT NOT NULL,
  link_sig         TEXT NOT NULL,
  confirmed_at     TIMESTAMPTZ,
  expires_at       TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra            JSONB DEFAULT '{}'::jsonb
);

CREATE INDEX idx_trade_user ON trade_log (user_id, created_at DESC);
CREATE INDEX idx_trade_pending ON trade_log (status, expires_at)
  WHERE status = 'pending';
```

### 3.11 notifications — 通知记录（按月分区）

```sql
CREATE TABLE notifications (
  id         UUID NOT NULL DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL,
  signal_id  UUID,
  trade_id   UUID,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT,
  is_read    BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

-- 分区
CREATE TABLE notifications_2026_03 PARTITION OF notifications
  FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
CREATE TABLE notifications_2026_04 PARTITION OF notifications
  FOR VALUES FROM ('2026-04-01') TO ('2026-05-01');
CREATE TABLE notifications_2026_05 PARTITION OF notifications
  FOR VALUES FROM ('2026-05-01') TO ('2026-06-01');
CREATE TABLE notifications_2026_06 PARTITION OF notifications
  FOR VALUES FROM ('2026-06-01') TO ('2026-07-01');
CREATE TABLE notifications_default PARTITION OF notifications DEFAULT;

CREATE INDEX idx_notif_user ON notifications (user_id, created_at DESC);
```

### 3.12 email_queue — 邮件队列

```sql
CREATE TABLE email_queue (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID NOT NULL,
  email      TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body_html  TEXT NOT NULL,
  priority   SMALLINT NOT NULL DEFAULT 5,
  status     email_status NOT NULL DEFAULT 'pending',
  attempts   SMALLINT NOT NULL DEFAULT 0,
  max_attempts SMALLINT NOT NULL DEFAULT 3,
  locked_by  TEXT,
  locked_at  TIMESTAMPTZ,
  error      TEXT,
  sent_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_email_pending ON email_queue (priority, created_at)
  WHERE status = 'pending';
CREATE INDEX idx_email_locked ON email_queue (locked_by, locked_at)
  WHERE status = 'sending';
```

### 3.13 user_events — 用户行为日志（按月分区）

```sql
CREATE TABLE user_events (
  id         UUID NOT NULL DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL,
  event      TEXT NOT NULL,
  payload    JSONB DEFAULT '{}'::jsonb,
  ip         INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE user_events_2026_03 PARTITION OF user_events
  FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
CREATE TABLE user_events_2026_04 PARTITION OF user_events
  FOR VALUES FROM ('2026-04-01') TO ('2026-05-01');
CREATE TABLE user_events_default PARTITION OF user_events DEFAULT;

CREATE INDEX idx_events_user ON user_events (user_id, created_at DESC);
```

### 3.14 sys_config — 系统配置

```sql
CREATE TABLE sys_config (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  note       TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO sys_config (key, value, note) VALUES
  ('max_watchlist_free',  '10',    'free 用户最多关注数'),
  ('max_portfolio_free',  '5',     'free 用户最多持仓数'),
  ('max_watchlist_pro',   '50',    'pro 用户最多关注数'),
  ('max_portfolio_pro',   '20',    'pro 用户最多持仓数'),
  ('scanner_interval',    '300',   'Scanner 扫描间隔（秒）'),
  ('email_merge_window',  '300',   '邮件合并窗口（秒）'),
  ('trade_expires_hours', '24',    '交易建议过期时间（小时）');
```

### 3.15 预留表

```sql
-- 付费订单（预留）
CREATE TABLE orders (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id),
  plan           user_plan NOT NULL,
  amount         NUMERIC(10,2) NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'USD',
  payment_method TEXT,
  status         order_status NOT NULL DEFAULT 'pending',
  paid_at        TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra          JSONB DEFAULT '{}'::jsonb
);

-- 社区帖子（预留）
CREATE TABLE posts (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id),
  title      TEXT NOT NULL,
  content    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  extra      JSONB DEFAULT '{}'::jsonb
);

-- 信号准确率追踪（预留）
CREATE TABLE signal_outcomes (
  signal_id    UUID NOT NULL REFERENCES signals(id),
  check_days   INT NOT NULL,
  price_then   NUMERIC(18,6) NOT NULL,
  price_now    NUMERIC(18,6) NOT NULL,
  pnl_pct      NUMERIC(8,4) NOT NULL,
  checked_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (signal_id, check_days)
);
```

### 3.16 物化视图 — active_symbols

```sql
CREATE MATERIALIZED VIEW active_symbols AS
  SELECT DISTINCT symbol FROM (
    SELECT symbol FROM user_watchlist WHERE notify = true
    UNION
    SELECT symbol FROM user_portfolio WHERE notify = true
  ) sub;

CREATE UNIQUE INDEX idx_active_symbols ON active_symbols (symbol);

-- 刷新（Scanner 每轮开始前执行）
-- REFRESH MATERIALIZED VIEW CONCURRENTLY active_symbols;
```

### 3.17 维护备注

```sql
-- 每月自动创建下月分区（cron 任务）
-- 每季度清理 3 个月前的 email_queue (status IN ('sent','failed'))
-- 每天清理过期的 email_codes (expires_at < now() - interval '1 day')
-- 每天清理过期的 sessions (expires_at < now())
-- 每天过期未操作的 trade_log (status='pending' AND expires_at < now())
```

---

## 4. 资金闭环模型

### 4.1 资金流向

```
┌─────────────────────────────────────────────────────────┐
│                    用户账户总览                           │
│                                                         │
│   总资产 = 总资金（user_account.total_capital）           │
│                                                         │
│   ┌──────────┐    买入确认        ┌──────────────────┐  │
│   │          │  ──────────────→   │                  │  │
│   │  可用现金  │   现金 → 持仓      │   持仓（多支）     │  │
│   │  动态计算  │                    │  AAPL $10,000    │  │
│   │          │  ←──────────────   │  NVDA $20,000    │  │
│   │          │   卖出确认          │  TSLA $15,000    │  │
│   │          │   持仓 → 现金      │                  │  │
│   └──────────┘                    └──────────────────┘  │
│                                                         │
│   可用现金 = total_capital - Σ(portfolio.total_capital)   │
│   ★ 动态计算，永远不存字段                                │
└─────────────────────────────────────────────────────────┘
```

### 4.2 买入头寸计算

| 信号强度 | 目标仓位占比 |
|---------|------------|
| Score 60-70（弱） | 总资金的 5% |
| Score 70-80（中） | 总资金的 10% |
| Score 80-90（强） | 总资金的 15% |
| Score 90+（极强） | 总资金的 20% |

**约束条件**：
- 单支不超过总资金 30%
- 保留 10% 现金缓冲（极强信号放宽到 5%）
- 可用现金不足时按比例缩减
- 向下取整到整股

### 4.3 卖出分批策略

| 条件 | 卖出比例 | 说明 |
|------|---------|------|
| 盈利 ≥ target_profit（默认15%）且 < 25% | 卖 50% | 锁定一半利润 |
| 盈利 ≥ 25% 且 < 40% | 卖 75% | 锁定大部分 |
| 盈利 ≥ 40% | 卖 100% | 全部清仓 |
| SMC 顶部概率 > 70% | 至少卖 50% | 无论盈利多少 |
| 止损触发 (亏损 ≥ stop_loss) | 卖 100% | 全部止损 |

### 4.4 确认流程（三按钮）

```
邮件到达
   │
   ├─ [按建议确认] → 一键更新持仓（免登录，一次性 token）
   │
   ├─ [我调整了]   → 打开 H5 调整页面，填实际股数/价格（免登录）
   │
   └─ [忽略]       → 标记 ignored，不改持仓
```

**状态机**：

```
                    邮件发出
                       │
                       ▼
                   ┌────────┐
                   │ pending │
                   └────┬───┘
                        │
           ┌────────────┼────────────┐──────────┐
           │            │            │          │
    [按建议确认]    [我调整了]     [忽略]     24h 超时
           │            │            │          │
           ▼            ▼            ▼          ▼
     ┌───────────┐ ┌──────────┐ ┌─────────┐ ┌────────┐
     │ confirmed │ │ adjusted │ │ ignored │ │expired │
     └───────────┘ └──────────┘ └─────────┘ └────────┘
```

### 4.5 持仓更新逻辑

**买入确认后**：
```
已有持仓 → 加权平均成本
  new_total_shares = old_shares + actual_shares
  new_avg_cost = (old_shares × old_avg_cost + actual_shares × actual_price) / new_total_shares
  new_total_capital = new_total_shares × new_avg_cost

无持仓 → 新建
  INSERT (symbol, shares=actual_shares, avg_cost=actual_price, total_capital=shares×price)
```

**卖出确认后**：
```
部分卖出 → 减少股数（成本不变）
  remain = old_shares - actual_shares
  total_capital = remain × avg_cost

全部卖出 → DELETE 持仓行
```

---

## 5. 用户全流程（步骤 ① 到 ㉛）

### Phase 1：注册 / 登录（①-⑦）

| 步骤 | 用户操作 | 系统行为 | 数据库变化 |
|------|---------|---------|-----------|
| ① | 手机打开 `stock.xxx.com` | Nginx 返回 H5 页面 | 无 |
| ② | 看到登录页，输入邮箱 | 前端渲染 LoginPage | 无 |
| ③ | 点击「发送验证码」| 限流检查(60s/次) → 生成6位码 → 写DB + Redis(TTL 5min) → 发邮件 | INSERT email_codes |
| ④ | 查邮箱，收到验证码 | SES 已发出 | 无 |
| ⑤ | 填入验证码，点击登录 | — | — |
| ⑥ | — | 校验验证码 → 查 users → 不存在则自动注册 → 生成 JWT | INSERT/UPDATE users, INSERT sessions |
| ⑦ | 前端存 token，跳转首页 | 后续请求带 Authorization header | 无 |

**首次用户引导**：跳转到「设置总资金」页面。

### Phase 2：设置关注 — 模块 1（⑧-⑭）

| 步骤 | 用户操作 | 系统行为 |
|------|---------|---------|
| ⑧ | 进入首页 | 展示账户总览 |
| ⑨ | 点击「关注」tab | GET /api/watchlist（首次为空）|
| ⑩ | 点击「+ 添加关注」| 弹出搜索框 |
| ⑪ | 搜索 "AAPL" | GET /api/search?q=AAPL → pg_trgm 模糊匹配 |
| ⑫ | 选择 AAPL，设灵敏度 65 | POST /api/watchlist → INSERT user_watchlist |
| ⑬ | 继续添加 TSLA、BTC | 重复 ⑪⑫ |
| ⑭ | 查看关注列表 | 纯设置页面，**不展示实时价格** |

**约束**：free 用户最多 10 个关注。

### Phase 3：设置持仓 — 模块 2（⑮-⑱）

| 步骤 | 用户操作 | 系统行为 |
|------|---------|---------|
| ⑮ | 点击「持仓」tab | GET /api/portfolio |
| ⑯ | 点击「+ 新增持仓」| 弹出表单 |
| ⑰ | 填写：NVDA / $20,000 / 100股 / 止盈15% / 止损8% | POST /api/portfolio → INSERT user_portfolio |
| ⑱ | 查看持仓列表 | 展示仓位占比，**不展示当前价格和盈亏** |

**约束**：free 用户最多 5 个持仓。

### Phase 4：Scanner 后台扫描（⑲-㉕）

| 步骤 | 系统行为 |
|------|---------|
| ⑲ | Scheduler 每 5 分钟触发 Scanner |
| ⑳ | REFRESH MATERIALIZED VIEW active_symbols → 得到 ~5000 unique symbol |
| ㉑ | 批量更新行情：Redis L1(5s) → Redis L2(60s) → ohlcv 表 → Yahoo API 兜底 |
| ㉒ | 对每个 symbol 跑 SMC Gen 3.0 分析（复用 indicatorService.analyzeStock）|
| ㉓ | **买入信号检测**：score ≥ 用户 min_score → 调 PositionEngine 算头寸 → INSERT signals → 批量 INSERT email_queue |
| ㉔ | **卖出信号检测**：逐用户算盈亏 → 匹配分批止盈/止损条件 → 调 PositionEngine → INSERT email_queue |
| ㉕ | 扫描完成，日志记录耗时 |

### Phase 5：邮件发送（㉖-㉙）

| 步骤 | 系统行为 |
|------|---------|
| ㉖ | Email Worker 轮询 `SELECT ... FROM email_queue WHERE status='pending' ORDER BY priority, created_at LIMIT 100 FOR UPDATE SKIP LOCKED` |
| ㉗ | 同用户 5 分钟内多信号 → 合并为一封 |
| ㉘ | 调用 Amazon SES 发送 HTML 邮件 |
| ㉙ | 成功 → status='sent'；失败 → attempts+1，3 次后 status='failed' |

### Phase 6：用户收到邮件（㉚-㉛）

| 步骤 | 说明 |
|------|------|
| ㉚ | 用户手机收到邮件（买入/加仓/卖出/止损），包含 3 个按钮链接 |
| ㉛ | 用户去券商 APP 操作后，回邮件点确认/调整/忽略 |

### Phase 7：交易确认

邮件中 3 个按钮的链接：
```
[按建议确认] → GET /api/trade/:id/confirm?action=accept&t=one_time_token&sig=hmac
[我调整了]   → GET /trade/adjust?id=xxx&t=one_time_token&sig=hmac  → 打开 H5 表单
[忽略]       → GET /api/trade/:id/confirm?action=ignore&t=one_time_token&sig=hmac
```

**全程免登录**，一次性 token + HMAC 签名认证。

### Phase 8：稳态

- 用户极少打开网页（只改设置）
- 绝大多数时间只看邮件
- 没信号不打扰

---

## 6. 邮件内容模板

### 6.1 验证码邮件

```
Subject: 您的登录验证码 382716

您正在登录 Stock Signal 系统，验证码为：

382716

5 分钟内有效，请勿泄露给他人。

如非本人操作，请忽略此邮件。
```

### 6.2 买入建议邮件

```
Subject: 📈 买入建议 | AAPL  Apple Inc.

🎯 信号强度：强买入（Score: 82/100）
💰 当前价格：$178.52

── 建议操作 ──────────────────
买入 28 股 × $178.52
投入金额：$4,998.56

── 您的账户 ──────────────────
总资金：    $50,000
当前持仓：  $32,000 (64%)
可用现金：  $18,000 (36%)
  ↓ 买入后 ↓
AAPL 仓位：$4,998 (10%)
可用现金：  $13,001 (26%)

📊 信号依据：
  • SFP 底部确认
  • CHOCH 结构转换
  • FVG 公允价值缺口

⚠️ 以上为系统算法建议，不构成投资建议

[按建议确认]  [我调整了]  [忽略]
```

### 6.3 加仓建议邮件

```
Subject: 📈 加仓建议 | AAPL  Apple Inc.

🎯 信号强度：极强买入（Score: 92/100）
💰 当前价格：$172.30（较成本 $178.52 下跌 3.5%）

── 建议操作 ──────────────────
加仓 29 股 × $172.30
追加金额：$4,996.70

── 您的持仓变化 ──────────────
         加仓前        →    加仓后
股数：    28 股              57 股
成本：    $178.52            $175.47（摊低）
仓位：    10%                20%

── 您的账户 ──────────────────
可用现金：$13,001 → $8,004

📊 加仓理由：极强买入信号，价格在支撑区间

⚠️ 以上为系统算法建议，不构成投资建议

[按建议确认]  [我调整了]  [忽略]
```

### 6.4 卖出/止盈建议邮件

```
Subject: 🔔 止盈建议 | NVDA  NVIDIA Corp

📊 您的持仓：
  100 股 × 成本 $200.00
  当前价格：$234.00
  盈亏：+$3,400 (+17.0%)

── 建议操作 ──────────────────
卖出 50 股 × $234.00
回收金额：$11,700
锁定利润：+$1,700

── 卖出后持仓 ──────────────
剩余：50 股 × 成本 $200.00

── 您的账户 ──────────────────
可用现金：$8,004 → $19,704
总持仓：  64% → 41%

✅ 已达目标 15%（当前 +17%），建议卖出 50% 锁定利润

⚠️ 以上为系统算法建议，不构成投资建议

[按建议确认]  [我调整了]  [忽略]
```

### 6.5 止损建议邮件

```
Subject: ⛔ 止损提醒 | TSLA  Tesla Inc.

📊 您的持仓：
  40 股 × 成本 $175.00
  当前价格：$159.25
  盈亏：-$630 (-9.0%)

── 建议操作 ──────────────────
全部卖出 40 股 × $159.25
回收金额：$6,370
止损金额：-$630

⛔ 已触发止损线 8%（当前 -9.0%），建议全部卖出止损

⚠️ 以上为系统算法建议，不构成投资建议

[按建议确认]  [我调整了]  [忽略]
```

### 6.6 合并通知邮件

```
Subject: 📊 3 个信号提醒

您有 3 个新的交易建议：

1. 📈 买入 AAPL — 28 股 × $178.52 [查看详情]
2. 🔔 止盈 NVDA — 卖出 50 股 × $234.00 [查看详情]
3. ⛔ 止损 TSLA — 卖出 40 股 × $159.25 [查看详情]

请点击各项查看详情并确认操作。

── 管理订阅 ──
[修改关注] [取消订阅]
```

---

## 7. 手机端 H5 页面设计

### 7.1 页面清单

| 页面 | 路由 | 说明 |
|------|------|------|
| 登录页 | `/login` | 邮箱 + 验证码 |
| 引导页 | `/onboard` | 首次设置总资金 |
| 首页 | `/` | 账户总览 |
| 关注页 | `/watchlist` | 关注 CRUD + 搜索 |
| 持仓页 | `/portfolio` | 持仓列表 + 分配柱状图 |
| 通知记录 | `/notifications` | 通知历史 |
| 设置页 | `/settings` | 总资金 / 语言 / 时区 / 注销 |
| 确认成功页 | `/trade/success` | 邮件链接确认后落地 |
| 调整表单页 | `/trade/adjust` | 邮件链接调整操作 |

底部导航：**首页 | 关注 | 持仓 | 设置**

### 7.2 首页账户总览

```
┌─────────────────────────────────────────────┐
│  💰 我的账户                                 │
│ ─────────────────────────────────────────── │
│   总资金        $50,000                      │
│   ┌─────────────────────────────────────┐   │
│   │██████████████████░░░░░░░░░░░░░░░░│   │
│   └─────────────────────────────────────┘   │
│   持仓 $32,000 (64%)    现金 $18,000 (36%)   │
│                                             │
│   持仓明细：                                 │
│   AAPL  28股  $178.52   $4,998    (10%)     │
│   NVDA 100股  $200.00  $20,000    (40%)     │
│   TSLA  40股  $175.00   $7,000    (14%)     │
│                                             │
│   [修改总资金]                                │
└─────────────────────────────────────────────┘
```

---

## 8. API 接口清单

### Auth

| Method | Path | 说明 |
|--------|------|------|
| POST | `/api/auth/send-code` | 发送验证码 |
| POST | `/api/auth/verify` | 验证码登录 |
| POST | `/api/auth/logout` | 登出 |

### Account

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/account` | 获取账户信息（含可用现金计算）|
| PUT | `/api/account` | 更新总资金 / 语言 / 时区 |

### Watchlist

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/watchlist` | 获取关注列表 |
| POST | `/api/watchlist` | 添加关注 |
| PUT | `/api/watchlist/:id` | 修改灵敏度 |
| DELETE | `/api/watchlist/:id` | 删除关注 |

### Portfolio

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/portfolio` | 获取持仓列表 |
| POST | `/api/portfolio` | 手动添加持仓 |
| PUT | `/api/portfolio/:id` | 修改持仓参数 |
| DELETE | `/api/portfolio/:id` | 删除持仓 |

### Search

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/search?q=xxx` | 搜索标的（pg_trgm）|

### Trade

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/trade/:id/confirm` | 确认/忽略（邮件链接）|
| POST | `/api/trade/:id/adjust` | 提交实际操作（调整页面）|

### Notifications

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/notifications` | 通知历史 |
| PUT | `/api/notifications/:id/read` | 标记已读 |

### Health

| Method | Path | 说明 |
|--------|------|------|
| GET | `/health` | 健康检查 |

---

## 9. 技术栈与依赖

| 层 | 技术 |
|----|------|
| 前端 | React + TypeScript + Vite（现有）+ 新增 H5 页面 |
| 后端 | Express.js（重构现有 server.ts）|
| 数据库 | PostgreSQL 16 + PgBouncer |
| 缓存 | Redis 7 (ioredis) |
| 邮件 | Amazon SES / Resend |
| 部署 | Docker Compose + PM2 + Nginx |
| 从 SmartClean 复用 | 见第 14 章 |

---

## 10. 目录结构

```
stock/
├── server/
│   ├── api.ts                   # Express 入口
│   ├── scanner.ts               # Scanner 引擎入口
│   ├── email-worker.ts          # Email Worker 入口
│   ├── routes/
│   │   ├── auth.ts
│   │   ├── account.ts
│   │   ├── watchlist.ts
│   │   ├── portfolio.ts
│   │   ├── search.ts
│   │   ├── trade.ts
│   │   ├── notification.ts
│   │   └── health.ts
│   ├── middleware/
│   │   ├── authMiddleware.ts    # JWT 验证
│   │   ├── rateLimiter.ts       # 限流
│   │   └── validate.ts          # 参数校验
│   ├── services/
│   │   ├── userService.ts
│   │   ├── emailService.ts
│   │   ├── cacheService.ts
│   │   └── marketDataService.ts
│   ├── scanner/
│   │   ├── index.ts
│   │   ├── buyScanner.ts
│   │   ├── sellScanner.ts
│   │   ├── positionEngine.ts
│   │   └── notifier.ts
│   └── db/
│       ├── pool.ts
│       ├── schema.sql
│       └── migrations/
├── src/                          # 前端
│   ├── shared/algorithms/        # 从现有 services 提取
│   │   ├── indicators.ts
│   │   ├── prediction.ts
│   │   ├── signals.ts
│   │   └── sellTiming.ts
│   ├── pages/                    # 新增 H5 页面
│   └── components/mobile/
├── ops/docker-compose.yml
├── ops/nginx.conf
├── ops/ecosystem.config.js       # PM2 配置
├── SUBSCRIPTION_SYSTEM_DESIGN.md # ← 本文件
└── package.json
```

---

## 11. 开发计划（PR 路线）

| PR | 内容 | 依赖 |
|----|------|------|
| **PR 1** | 基础设施：PostgreSQL schema + Docker Compose + PgBouncer + Redis + 连接池 + env 配置 | 无 |
| **PR 2** | 认证系统：邮箱验证 + JWT + 登录页 + 中间件 + user_account 设置 | PR 1 |
| **PR 3** | 模块 1 — 买入时机：watchlist CRUD + 搜索 + Scanner 买入检测 + positionEngine + H5 页面 | PR 2 |
| **PR 4** | 模块 2 — 卖出时机：portfolio CRUD + sellTiming + Scanner 卖出检测 + H5 页面 | PR 3 |
| **PR 5** | 邮件系统：email_queue + Worker + 交易确认流程（3 按钮）+ 调整页面 + 邮件模板 | PR 4 |
| **PR 6** | 生产就绪：PM2 cluster + Nginx + 限流 + 监控 + 压测 | PR 5 |

---

## 12. 成本估算

| 项目 | 初期（1000 用户）| 规模期（100 万用户）| 目标（1000 万日活）|
|------|----------------|-------------------|-------------------|
| 服务器 | 4C16G $50/月 | 16C64G $300/月 | 64C128G $1,500/月 |
| 数据库 | 同服务器 | 独立实例 $200/月 | RDS $800/月 |
| Redis | 同服务器 | 独立 $50/月 | ElastiCache $300/月 |
| 邮件 SES | $0（免费层）| $300/月 | $3,000/月 |
| 域名+SSL | $15/年 | $15/年 | $15/年 |
| **月总计** | **~$50** | **~$850** | **~$5,600** |

**收入模型**：1% 付费用户 × $5/月 = $50,000/月 @ 100 万用户

---

## 13. 安全设计

| 风险 | 措施 |
|------|------|
| 暴力破解验证码 | 同邮箱 60 秒一次，同 IP 10 次/分钟 |
| JWT 泄露 | token_hash 存储（SHA256），不存明文 |
| 邮件链接伪造 | HMAC 签名 + 随机 link_token |
| 邮件链接重放 | 一次性使用，status 检查 |
| 链接过期 | 24 小时自动过期 |
| 连接池耗尽 | PgBouncer transaction pooling |
| Redis 缓存穿透 | L1+L2 两级缓存 + 防击穿锁 |
| 邮件轰炸 | 5 分钟窗口合并同用户通知 |
| 合规 | 每封邮件含取消订阅链接 + 免责声明 |

---

## 14. SmartClean Framework 提取方案

> 目标：从 `Liangwei-zhang/SmartClean` 提取可复用的基础设施框架，
> 做成可快速迁移的 template，后期开发新的中心化应用可直接 fork 使用，
> 支撑 1000 万日活。

### 14.1 SmartClean 核心文件审计

| 文件 | 行数 | 能力 | 复用价值 | 迁移方式 |
|------|------|------|---------|---------|
| `app/core/database.py` | 48 | PostgreSQL async + PgBouncer | ⭐⭐⭐⭐⭐ | 改写为 Node.js `pg` Pool |
| `app/core/cache.py` | 125 | L1 内存 + L2 Redis 两级缓存 + 防击穿 | ⭐⭐⭐⭐⭐ | 用 `ioredis` + `Map` 重写 |
| `app/core/rate_limit.py` | 138 | Redis 限流 + 黑名单 | ⭐⭐⭐⭐⭐ | 升级为滑动窗口算法 |
| `app/core/idempotency.py` | 101 | 幂等性 Key + Redis 分布式锁 | ⭐⭐⭐⭐ | 直接��译为 TS |
| `app/core/config.py` | 55 | Pydantic Settings + lru_cache | ⭐⭐⭐⭐ | 用 Zod + dotenv 替代 |
| `app/core/monitoring.py` | 131 | 内存指标收集 + 结构化日志 | ⭐⭐⭐⭐ | 翻译为 TS |
| `app/core/response.py` | 26 | 统一响应格式 (ORJSON) | ⭐⭐⭐ | Express 中间件版 |
| `app/core/websocket.py` | 295 | Redis Pub/Sub + WebSocket 管理 | ⭐⭐⭐ | 后期实时推送时用 |
| `app/core/s3.py` | 164 | S3 / MinIO 对象存储 | ⭐⭐⭐ | 按需引入 |
| `app/services/notifications.py` | 139 | 通知服务接口 | ⭐⭐⭐ | 改为邮件队列适配器 |
| `app/main.py` | 196 | FastAPI 启动 + CORS + 中间件链 | ⭐⭐⭐⭐ | 模式参考 |
| `docker-compose.prod.yml` | 108 | PG + PgBouncer + Redis + Nginx | ⭐⭐⭐⭐⭐ | 直接搬 |

### 14.2 七层 Framework 架构

```
┌─────────────────────────────────────────────────────────────┐
│  Layer 7: 部署编排层                                         │
│  ops/docker-compose.yml + ops/nginx.conf + ops/ecosystem.config.js │
│  来源: SmartClean docker-compose.prod.yml                   │
├─────────────────────────────────────────────────────────────┤
│  Layer 6: 监控观测层                                         │
│  Metrics + 结构化日志 + Health Check                         │
│  来源: SmartClean monitoring.py                             │
├─────────────────────────────────────────────────────────────┤
│  Layer 5: 安全防护层                                         │
│  限流 + 黑名单 + 幂等性 + HMAC 签名                          │
│  来源: SmartClean rate_limit.py + idempotency.py            │
├─────────────────────────────────────────────────────────────┤
│  Layer 4: 缓存层                                            │
│  L1 内存(5s) + L2 Redis(60-300s) + 防击穿分布式锁            │
│  来源: SmartClean cache.py（修复内存锁 → Redis SETNX）       │
├─────────────────────────────────────────────────────────────┤
│  Layer 3: 消息 / 推送层                                      │
│  邮件队列 + Redis Pub/Sub + WebSocket（可选）                │
│  来源: SmartClean websocket.py + notifications.py           │
├─────────────────────────────────────────────────────────────┤
│  Layer 2: 数据访问层                                         │
│  PostgreSQL Pool + PgBouncer + 事务管理                      │
│  来源: SmartClean database.py                               │
├─────────────────────────────────────────────────────────────┤
│  Layer 1: 配置基础层                                         │
��  环境变量 + 统一响应 + CORS                                  │
│  来源: SmartClean config.py + response.py + main.py         │
└─────────────────────────────────────────────────────────────┘
```

### 14.3 SmartClean 已知 Bug — 迁移时必须修复

| # | Bug | SmartClean 现状 | Framework 修复方案 |
|---|-----|----------------|-------------------|
| 1 | 防击穿锁是内存 dict | `_lock_cache = {}` 多进程无效 | 改用 Redis `SET key NX EX 10` |
| 2 | 限流 memory_limits 内存泄漏 | `defaultdict(list)` 无上限 | 改用 Redis `INCR + EXPIRE` |
| 3 | rate_limit 裸 except | `except: pass` 吞异常 | `except Exception as e: logger.warn(e)` |
| 4 | idempotency import 顺序 | `import asyncio` 在末尾 | 规范化 import 顺序 |
| 5 | PgBouncer 密码明文 | `USERS: nico/password` 在 yml | 改用 `.env` + Docker secrets |
| 6 | Cleaner model 重复字段 | `code` 定义了两次 | 删除重复 |
| 7 | get_rate_limit_stats 用同步锁 | `with lock` 应该是 `async with lock` | 修复为 async |
| 8 | Nginx 和 API 端口冲突 | 都用 80 端口 | API 改为 3000，Nginx 代理 |
| 9 | Settings 类体内执行逻辑 | `if not SECRET_KEY` 在类定义体内 | 移到 `@validator` |
| 10 | monitoring `_data` 是类变量 | 跨实例共享但非线程安全 | 改为实例变量 + asyncio.Lock |

### 14.4 每层的 Node.js 等价实现

#### Layer 1 — 配置（SmartClean `config.py` → `config.ts`）

```typescript
// server/core/config.ts
import { z } from 'zod';
import dotenv from 'dotenv';
dotenv.config();

const envSchema = z.object({
  NODE_ENV:        z.enum(['development', 'production', 'test']).default('development'),
  PORT:            z.coerce.number().default(3000),
  DATABASE_URL:    z.string(),
  REDIS_URL:       z.string().default('redis://localhost:6379/0'),
  JWT_SECRET:      z.string().min(32),
  TRADE_LINK_SECRET: z.string().min(16),
  SES_REGION:      z.string().default('us-east-1'),
  SES_ACCESS_KEY:  z.string().optional(),
  SES_SECRET_KEY:  z.string().optional(),
  APP_URL:         z.string().default('http://localhost:3000'),
  CORS_ORIGINS:    z.string().default(''),
});

export const config = envSchema.parse(process.env);
```

#### Layer 2 — 数据库（SmartClean `database.py` → `pool.ts`）

```typescript
// server/db/pool.ts
import { Pool } from 'pg';
import { config } from '../core/config';

export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  max: 40,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

pool.on('error', (err) => {
  console.error('Unexpected PG error', err);
});

export async function query<T = any>(text: string, params?: any[]): Promise<T[]> {
  const { rows } = await pool.query(text, params);
  return rows as T[];
}

export async function transaction<T>(fn: (client: any) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
```

#### Layer 4 — 缓存（SmartClean `cache.py` → `cache.ts`，修复防击穿锁）

```typescript
// server/core/cache.ts
import Redis from 'ioredis';
import crypto from 'crypto';
import { config } from './config';

export const redis = new Redis(config.REDIS_URL);

// L1 内存缓存
const l1 = new Map<string, { data: any; exp: number }>();
const L1_TTL = 5_000; // 5 秒

export function cacheKey(prefix: string, params: Record<string, any>): string {
  const hash = crypto.createHash('md5')
    .update(JSON.stringify(params))
    .digest('hex').slice(0, 12);
  return `${prefix}:${hash}`;
}

export async function getCache(key: string): Promise<any | null> {
  // L1
  const l1Entry = l1.get(key);
  if (l1Entry && l1Entry.exp > Date.now()) return l1Entry.data;
  l1.delete(key);

  // L2
  const raw = await redis.get(key);
  if (raw) {
    const data = JSON.parse(raw);
    l1.set(key, { data, exp: Date.now() + L1_TTL });
    return data;
  }
  return null;
}

export async function setCache(key: string, value: any, ttlSec = 300) {
  l1.set(key, { data: value, exp: Date.now() + L1_TTL });
  await redis.setex(key, ttlSec, JSON.stringify(value));
}

export async function delCache(key: string) {
  l1.delete(key);
  await redis.del(key);
}

// ★ 修复 SmartClean 的内存锁 → 改用 Redis SETNX 分布式锁
export async function cacheWithLock<T>(
  key: string,
  fetchFn: () => Promise<T>,
  ttlSec = 300
): Promise<T> {
  const cached = await getCache(key);
  if (cached !== null) return cached;

  const lockKey = `lock:${key}`;
  const locked = await redis.set(lockKey, '1', 'EX', 10, 'NX');

  if (!locked) {
    // 等待其他请求完成
    for (let i = 0; i < 50; i++) {
      await new Promise(r => setTimeout(r, 100));
      const result = await getCache(key);
      if (result !== null) return result;
    }
    // 超时兜底
    return fetchFn();
  }

  try {
    const data = await fetchFn();
    await setCache(key, data, ttlSec);
    return data;
  } finally {
    await redis.del(lockKey);
  }
}
```

#### Layer 5 — 限流（SmartClean `rate_limit.py` → `rateLimiter.ts`）

```typescript
// server/middleware/rateLimiter.ts
import { Request, Response, NextFunction } from 'express';
import { redis } from '../core/cache';

export function rateLimiter(limit: number, windowSec = 60) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || 'unknown';
    const key = `rl:${ip}:${req.path}`;

    const current = await redis.incr(key);
    if (current === 1) await redis.expire(key, windowSec);

    if (current > limit) {
      return res.status(429).json({ error: '请求过于频繁，请稍后再试' });
    }
    next();
  };
}

// 黑名单检查
export async function checkBlacklist(ip: string): Promise<boolean> {
  const blocked = await redis.get(`blacklist:${ip}`);
  return blocked !== null;
}
```

### 14.5 Docker Compose — Framework 基础模板

```yaml
# docker-compose.yml — 通用 Framework 模板
# 新项目只需改 container_name 和 env 即可使用

services:
  postgres:
    image: postgres:16-alpine
    container_name: ${APP_NAME}_db
    environment:
      POSTGRES_USER: ${DB_USER}
      POSTGRES_PASSWORD: ${DB_PASSWORD}
      POSTGRES_DB: ${DB_NAME}
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - ./server/db/schema.sql:/docker-entrypoint-initdb.d/01-schema.sql
    ports:
      - "5432:5432"
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${DB_USER}"]
      interval: 10s
      timeout: 5s
      retries: 5
    command: >
      postgres
        -c shared_buffers=4GB
        -c effective_cache_size=12GB
        -c work_mem=64MB
        -c maintenance_work_mem=512MB
        -c max_connections=200

  pgbouncer:
    image: edoburu/pgbouncer:latest
    container_name: ${APP_NAME}_pgbouncer
    environment:
      DATABASE: ${DB_NAME}
      POOL_MODE: transaction
      MAX_CLIENT_CONN: 500
      DEFAULT_POOL_SIZE: 40
      MIN_POOL_SIZE: 10
      RESERVE_POOL_SIZE: 15
      USERS: ${DB_USER}/${DB_PASSWORD}
    ports:
      - "6432:5432"
    depends_on:
      postgres:
        condition: service_healthy

  redis:
    image: redis:7-alpine
    container_name: ${APP_NAME}_redis
    command: >
      redis-server
        --appendonly yes
        --maxmemory 2gb
        --maxmemory-policy allkeys-lru
        --save 60 1000
    volumes:
      - redis_data:/data
    ports:
      - "6379:6379"
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

  api:
    build: .
    container_name: ${APP_NAME}_api
    environment:
      DATABASE_URL: postgresql://${DB_USER}:${DB_PASSWORD}@pgbouncer:6432/${DB_NAME}
      REDIS_URL: redis://redis:6379/0
      JWT_SECRET: ${JWT_SECRET}
      NODE_ENV: production
    ports:
      - "3000:3000"
    depends_on:
      pgbouncer:
        condition: service_healthy
      redis:
        condition: service_healthy
    restart: unless-stopped

  nginx:
    image: nginx:alpine
    container_name: ${APP_NAME}_nginx
    ports:
      - "443:443"
      - "80:80"
    volumes:
      - ./ops/nginx.conf:/etc/nginx/nginx.conf:ro
      - ./ssl:/etc/nginx/ssl:ro
      - ./dist/client:/app/static:ro
    depends_on:
      - api
    restart: unless-stopped

volumes:
  postgres_data:
  redis_data:
```

### 14.6 新项目 Fork 使用方式

```bash
# 1. Fork framework-template 仓库
git clone https://github.com/Liangwei-zhang/framework-template my-new-app
cd my-new-app

# 2. 修改 .env
APP_NAME=my_new_app
DB_NAME=my_new_app
DB_USER=admin
DB_PASSWORD=xxx
JWT_SECRET=xxx

# 3. 编写业务 Schema
vim server/db/schema.sql

# 4. 编写业务路由
vim server/routes/xxx.ts

# 5. 启动
docker-compose up -d

# 6. 基础设施全部就绪：
#    ✅ PostgreSQL + PgBouncer（40 连接池）
#    ✅ Redis（2GB，L1+L2 缓存）
#    ✅ 限流 + 黑名单
#    ✅ 幂等性 Key
#    ✅ 防击穿分布式锁
#    ✅ 结构化日志 + Metrics
#    ✅ Nginx SSL + gzip
#    ✅ Docker 一键部署
```

### 14.7 Framework 与 stock 项目的关系

```
SmartClean (Python)        Framework (Node.js)         stock 项目
─────────────────        ──────────────────         ──────────────
    源代码                                              第一个落地
         ↘                                           ↗
           提取 + 翻译 + 修 Bug → framework-template
         ↗                                           ↘
    经验教训                                            验证后抽取

时间线：
  Phase 1: stock 开发中直接使用 Framework 代码（在 server/core/ 下）
  Phase 2: stock v1.0 发布后，抽取到独立 framework-template 仓库
  Phase 3: 新项目直接 fork framework-template
```

### 14.8 SmartClean → Framework 完整对照表

```
SmartClean 已验证的技术栈             Framework (Node.js 版)
────────────────────────────       ─────────────────────────────
PostgreSQL + asyncpg           →   PostgreSQL + pg Pool
PgBouncer transaction pool     →   PgBouncer（配置直接搬）
Redis L1+L2 两级缓存            →   ioredis + Map（修复分布式锁）
防击穿 cache_with_lock          →   cacheWithLock + Redis SETNX
Redis 限流 + 黑名单             →   rateLimiter middleware
幂等性 Key                     →   idempotencyMiddleware
ORJSON 统一响应                 →   Express res.json wrapper
Pydantic Settings              →   Zod schema + dotenv
内存 Metrics + 结构化日志        →   Metrics class + pino
WebSocket + Pub/Sub            →   Socket.IO + ioredis（后期）
S3 对象存储                     →   @aws-sdk/client-s3（按需）
Docker Compose 全家桶           →   直接搬 + 参数化
Nginx HTTP/3 + 零拷贝           →   直接搬

SmartClean 不需要的              stock + Framework 新增的
──────────────────────         ─────────────────────────
PostGIS 空间索引                Scanner 定时扫描引擎
Arq (Python) 任务队列           BullMQ / 自建 email_queue
清潔工 WebSocket 派單            邮件交易确认（一次性 token）
                               仓位计算引擎（PositionEngine）
                               分区表（亿级通知）
```

---

> **文档结束** — 所有后续开发 PR 以本文档为唯一依据。








# WSL 部署檢查清單

本文件記錄目前 `stock` 專案在 WSL + Docker 環境中的建議部署流程。

- 專案路徑：`/home/nico/.openclaw/workspace-main/stock`
- 主要對外入口：`/app`
- 內部支撐入口：`/platform`、`/admin`
- 目標：以 Docker Compose 啟動完整生產堆疊
- 避免：直接用 `tsx server/dev-server.ts` 或其他手動 Node 進程占用 `3000`

## 1. 進入專案

```bash
cd /home/nico/.openclaw/workspace-main/stock
```

## 2. 更新程式碼

```bash
git pull origin main
```

## 3. 清掉舊的手動進程

這些手動進程可能占用 `3000`，導致靜態資源被 Express 回退成 `index.html`。

```bash
pkill -f "tsx server/dev-server.ts" || true
pkill -f "dist-server/server/api.js" || true
pkill -f "dist-server/server/admin-api.js" || true
pkill -f "vite --host --port 3000" || true
```

## 4. 準備環境變數

如果 `.env` 尚未存在：

```bash
cp .env.example .env
nano .env
```

至少確認以下欄位：

```env
APP_URL=http://localhost:3000
JWT_SECRET=replace-with-a-random-string-longer-than-32-chars
TRADE_LINK_SECRET=replace-with-a-random-string-longer-than-16-chars
EMAIL_FROM=noreply@yourdomain.com
CORS_ORIGINS=http://localhost:3000
INTERNAL_TOKEN=replace-with-a-random-secret
ADMIN_EMAILS=admin@example.com
```

本機 Docker 部署時，Compose 預設的 PostgreSQL / Redis 連線值通常可直接沿用。

## 5. 先建置前端

Nginx 映像會直接複製本地 `dist`，所以前端變更後要先建置再重建 Nginx。

如果這次更新包含通知分發相關資料表變更，先執行對應 migration；舊資料庫至少要先補齊分發基礎表：

```bash
docker compose -f ops/docker-compose.yml up -d postgres pgbouncer
docker compose -f ops/docker-compose.yml exec -T postgres psql -U stockuser -d stockdb -f /dev/stdin < server/db/migrate_2026_04_distribution_foundation.sql
docker compose -f ops/docker-compose.yml exec -T postgres psql -U stockuser -d stockdb -f /dev/stdin < server/db/migrate_2026_04_message_receipts_archive_partitioning.sql
```

```bash
npm run build
```

## 6. 啟動 Docker 服務

請使用 `docker compose -f ops/docker-compose.yml`，不要使用本機不存在的 `docker-compose`。

```bash
docker compose -f ops/docker-compose.yml up -d --build
```

## 7. 檢查容器狀態

```bash
docker compose -f ops/docker-compose.yml ps
```

預期中的主要服務：

- `stock_api`
- `stock_admin_api`
- `stock_scanner`
- `stock_message_worker`
- `stock_receipt_escalation_worker`
- `stock_db`
- `stock_pgbouncer`
- `stock_redis`
- `stock_nginx`

## 8. 驗證路由與健康檢查

```bash
curl -I http://localhost:3000
curl http://localhost:3000/health
curl -I http://localhost:3000/app
curl -I http://localhost:3000/platform
curl -I http://localhost:3000/admin
```

## 9. 驗證靜態資源

```bash
curl -I http://localhost:3000/assets/index-Dn4NgCBg.js
```

理想結果：

- `HTTP/1.1 200 OK`
- `Content-Type: application/javascript` 或其他 JS MIME type

如果你看到：

- `X-Powered-By: Express`
- `Content-Type: text/html`

通常代表 `3000` 仍被手動啟動的 Node / Express 進程占用，而不是 Docker Nginx。

## 10. 驗證登入流程

在 `localhost` 且未配置 SES / Resend 的情況下，`/api/auth/send-code` 會回傳 `devCode`，方便本機驗證登入閉環。

建議檢查：

1. 打開 `http://localhost:3000/app/login`
2. 輸入全新 email
3. 確認 `/api/auth/send-code` 回傳 `200`
4. 確認可用回傳的 `devCode` 完成登入

### Web Push smoke

若要在部署後直接驗證 Web Push：

1. 執行 `npm run push:vapid` 產生一組 VAPID 金鑰。
2. 將 public key 同時寫入 `.env` 的 `WEB_PUSH_PUBLIC_KEY` 與 `VITE_WEB_PUSH_PUBLIC_KEY`。
3. 將 private key 寫入 `WEB_PUSH_PRIVATE_KEY`，並設定 `WEB_PUSH_SUBJECT=mailto:...`。
4. 重新執行 `npm run build`，再 `docker compose -f ops/docker-compose.yml up -d --build`，確保前端帶到最新公鑰。
5. 登入 `http://localhost:3000/app/settings`，啟用目前裝置的推送，然後點「發送測試推送」。
6. 若只驗證測試推送，這一步不需要 `message_worker`；若要驗證正式訊號異步分發，再把 `MESSAGE_OUTBOX_MODE=active` 並檢查 `message_worker` 日誌。

## 11. 驗證管理端

部署完成後：

1. 使用 `.env` 中允許的管理員 email 登入
2. 打開設定頁確認管理端入口存在
3. 進入 `/admin` 檢查總覽、任務與驗收頁是否可讀取
4. 進入任務中心確認回執任務可看到「人工跟進待處理 / 已認領」計數
5. 進入 `/admin/distribution` 確認分發平台頁面可讀取，不會出現 `message_outbox` / `message_receipts` / `push_subscriptions` 缺表錯誤

## 12. 驗證 Worker 狀態

確認新 worker 已正常啟動：

```bash
docker compose -f ops/docker-compose.yml logs --tail=50 scanner
docker compose -f ops/docker-compose.yml logs --tail=50 message_worker
docker compose -f ops/docker-compose.yml logs --tail=50 receipt_escalation_worker
```

理想情況：

- `scanner` 會週期輸出 active symbols 數量與最新 cycle 摘要，不應長時間缺席
- `message_worker` 可持續輪詢，沒有重複崩潰
- `receipt_escalation_worker` 可正常啟動，沒有 `receipt_follow_up_status` 或欄位不存在錯誤

## 一條命令版本

```bash
cd /home/nico/.openclaw/workspace-main/stock && \
git pull origin main && \
pkill -f "tsx server/dev-server.ts" || true && \
pkill -f "dist-server/server/api.js" || true && \
pkill -f "dist-server/server/admin-api.js" || true && \
pkill -f "vite --host --port 3000" || true && \
[ -f .env ] || cp .env.example .env && \
docker compose -f ops/docker-compose.yml up -d postgres pgbouncer && \
docker compose -f ops/docker-compose.yml exec -T postgres psql -U stockuser -d stockdb -f /dev/stdin < server/db/migrate_2026_04_distribution_foundation.sql && \
npm run build && \
docker compose -f ops/docker-compose.yml up -d --build && \
docker compose -f ops/docker-compose.yml ps
```

## 常見問題

### 靜態資源被回成 `index.html`

通常是因為 `3000` 被手動啟動的 Node / Express 進程占用。重新執行第 3 步，再重啟 Docker Compose。

### 後端重建後出現 `502 Bad Gateway`

如果 `api` / `admin_api` 容器已重建，但 Nginx 仍然打到舊 upstream：

```bash
docker compose -f ops/docker-compose.yml up -d --force-recreate nginx
```

### 前端改了但畫面沒更新

通常是忘了先跑前端 build 就重建 Nginx。請依序執行：

```bash
npm run build
docker compose -f ops/docker-compose.yml build nginx
docker compose -f ops/docker-compose.yml up -d --force-recreate nginx
```

