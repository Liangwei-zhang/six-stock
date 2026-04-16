# stock 專案技術架構整理

## 結論

這個專案不是典型的「前端一個 repo、後端一個 repo」模式，也不是完全微服務化。更準確的定位是：

一個單一倉庫的全端 TypeScript 系統，採用「模組化單體 + 多進程 worker 拆分」的架構。

從產品入口來看，三個產品面共用同一套前端工程與部分後端能力：

- `/app`：訂閱端 H5，提供一般使用者登入、維護 watchlist、portfolio、通知與設定。
- `/platform`：桌面研究與監控端，偏向訊號觀察、分析與操作台。
- `/admin`：內部管理後台，負責營運、驗收、審計、任務追蹤與人工介入。

## 一、整體技術架構

- 架構型態是單倉庫全端應用。前端、API、管理 API、掃描器與各種 worker 都放在同一個 repo 內。
- 運行型態不是單一 Node 行程，而是拆成多個獨立進程與容器。正式環境至少包含 `api`、`admin_api`、`scanner`、`message_worker`、`email_worker`、`receipt_escalation_worker`、`retention_worker`、`tradingagents_polling_worker`、`postgres`、`pgbouncer`、`redis`、`nginx`。
- 因此它更像「模組化單體的進程拆分」：業務邏輯仍集中在同一份程式碼，但把不同工作負載拆成不同服務執行，避免互相拖垮。
- 使用者 API 與管理 API 是兩個獨立的 Express 服務，分別對外服務不同角色與流量。
- 掃描任務不是由 API 同步處理，而是由獨立掃描器週期性執行，避免把重計算塞進請求路徑。
- 通知分發也採非同步 worker 模式。訊息先進入 outbox，再由 worker 執行 push、email fallback 與 receipt 更新。
- TradingAgents 整合同樣是獨立非同步鏈路，不把 AI 分析塞進同步 API 請求；結果透過 webhook 或 polling 回填。

如果用一句話概括這個系統的後端設計，就是：

主交易與訂閱資料走 PostgreSQL，短期快取與狀態走 Redis，重工作走 worker，對外入口由 Nginx 反向代理到 API 與 Admin API。

## 二、技術棧

- 語言與模組系統：TypeScript 5 + Node.js ESM。
- 前端框架：React 18。
- 路由：React Router 6。
- UI 元件：Ant Design 5。
- 建置工具：Vite 5。
- 後端框架：Express 4。
- 資料驗證：Zod。
- 認證：JWT。
- 資料庫：PostgreSQL 16。
- 連線池代理：PgBouncer。
- 快取與執行期狀態：Redis 7。
- PostgreSQL Driver：`pg`。
- Redis Client：`ioredis`。
- 安全中介層：`helmet`、`cors`、rate limiting、request logging。
- 推送與郵件：`web-push`、AWS SES SDK、Resend。
- 圖表：`lightweight-charts`。
- 市場資料整合：Yahoo Finance、Binance，並已安裝 Polygon SDK。
- 測試：Vitest + jsdom。
- 開發啟動：`tsx`。
- 部署方式：Docker Compose 為主，PM2 為備選。

有一個值得特別說明的細節：正式資料層主線是 PostgreSQL，但 `dev-server.ts` 仍保留一段本機單機模式的 SQLite 相容初始化邏輯。這比較像歷史兼容或本地開發輔助，不是正式部署的主資料庫方案。

## 三、分層與資料流

### 1. 展示層

三個前端入口共用一套 React 工程，但按產品面拆為 subscriber、platform、admin 模組，由主入口依路由分流。

### 2. API 層

對外使用者 API 與管理 API 分離。這層負責認證、路由、資料讀寫與對外整合入口。

### 3. 業務服務層

真正的策略、通知、回測、TradingAgents 等邏輯主要放在 `server/services` 與 `server/scanner`。策略分析與訊號產生不是直接寫死在 route handler 內，而是獨立服務化。

### 4. 背景任務層

`message_worker`、`email_worker`、`receipt_escalation_worker`、`retention_worker`、`tradingagents_polling_worker` 負責非同步任務。這代表系統已經把「使用者請求」和「背景處理」清楚拆開。

### 5. 資料層

PostgreSQL 是事實資料源，Redis 是快取與狀態輔助。資料庫連線池集中管理，環境配置也統一收斂。

### 6. 反向代理與入口層

Nginx 放在最外層，負責把 `/api`、`/admin-api` 以及前端入口路徑導到對應服務，整體編排由 Docker Compose 管理。

### 核心業務鏈路

1. 使用者在 `/app` 維護 watchlist、portfolio、資金與設定，資料進入 PostgreSQL。
2. `scanner` 週期性載入 active symbols，抓 OHLCV、挑選策略，產生買賣分析。
3. 訊號或通知不直接同步發送，而是先進入 outbox，再由 `message-worker` 做 push 分發、email fallback 與回執更新。
4. 管理端透過 `admin-api` 與後台頁面查看營運、驗收、審計、任務與 TradingAgents 結果。
5. 若需要更深的 AI 分析，系統會透過 TradingAgents 的非同步 jobs 鏈路送出，再由 webhook 或 polling 回填。

## 四、對這個架構的判斷

- 它的成熟度已經超過一般 CRUD 專案，因為有明確的控制面、工作面、背景處理面與運維面。
- 它目前不是微服務，但已經具備向更大規模演進的雛形。PgBouncer、worker 拆分、Nginx、Redis、獨立 `admin_api` 都在為更高流量鋪路。
- 最貼切的架構名稱是：面向訂閱與訊號分發的全端模組化單體系統。
- 如果未來再往上擴，最自然的演進方向不是先拆更多 repo，而是先把高負載讀路徑、通知分發、策略計算與 AI 分析鏈路進一步獨立與水平擴展。

## 五、實際運行架構圖

```mermaid
flowchart LR
	User[一般使用者]
	Ops[營運與管理人員]

	App[/app 訂閱端 H5]
	Platform[/platform 桌面研究端]
	Admin[/admin 管理後台]

	Nginx[Nginx 入口層]
	API[api Express]
	AdminAPI[admin_api Express]

	Scanner[scanner 排程掃描器]
	MsgWorker[message_worker]
	EmailWorker[email_worker]
	ReceiptWorker[receipt_escalation_worker]
	RetentionWorker[retention_worker]
	TAPoll[tradingagents_polling_worker]

	Market[Yahoo Finance / Binance / 其他市場資料源]
	TradingAgents[TradingAgents 服務]
	Redis[(Redis)]
	PgBouncer[(PgBouncer)]
	Postgres[(PostgreSQL)]
	Push[Web Push 通道]
	Mail[SES / Resend]

	User --> App
	User --> Platform
	Ops --> Admin

	App --> Nginx
	Platform --> Nginx
	Admin --> Nginx

	Nginx --> API
	Nginx --> AdminAPI

	API --> PgBouncer
	AdminAPI --> PgBouncer
	Scanner --> PgBouncer
	MsgWorker --> PgBouncer
	EmailWorker --> PgBouncer
	ReceiptWorker --> PgBouncer
	RetentionWorker --> PgBouncer
	TAPoll --> PgBouncer
	PgBouncer --> Postgres

	API --> Redis
	AdminAPI --> Redis
	Scanner --> Redis
	MsgWorker --> Redis
	ReceiptWorker --> Redis
	RetentionWorker --> Redis
	TAPoll --> Redis

	API --> Market
	Scanner --> Market

	API --> TradingAgents
	AdminAPI --> TradingAgents
	TAPoll --> TradingAgents
	TradingAgents --> API

	MsgWorker --> Push
	EmailWorker --> Mail
```

這張圖反映的是實際運行時的主資料流：

- 三個前端入口都先經過 Nginx，再分流到對應後端能力。
- `api` 承接一般使用者請求與部分整合入口，`admin_api` 承接後台操作與治理面流量。
- 重工作不留在 request path，而是交給 scanner 與各種 worker。
- 所有主要服務都共享 PostgreSQL 這個事實資料源，並透過 Redis 協調快取、狀態與部分執行期資訊。
- TradingAgents 屬於外部 AI 分析鏈路，stock 端只負責提交、輪詢與結果回填。

## 六、目錄與責任對照

如果要從 repo 角度快速理解這個系統，可以把主要目錄分成下面幾塊：

- `src/`：前端主程式，包含 `/app`、`/platform`、`/admin` 三個產品面的 React UI、路由、hooks 與共用元件。
- `server/`：TypeScript 後端主程式，包含 API 入口、admin API、worker、scanner、services、middleware 與資料庫邏輯。
- `server/routes/`：Express route 層，負責把 HTTP 請求轉給對應業務服務。
- `server/services/`：核心業務服務層，像通知、TradingAgents、回測、策略引擎、分發支持等主要都在這裡。
- `server/scanner/`：盤中掃描與訊號選擇主線，負責 active symbols、策略挑選與分析節奏。
- `server/db/`：資料庫 schema、pool 與 SQL 相關能力。
- `ops/`：部署與容器編排，包括 Dockerfile、docker-compose、nginx、PM2 與資料庫調校設定。
- `config/`：TypeScript、Vite、Vitest 等建置與工具配置。
- `tests/` 與 `server/tests/`、`src/tests/`：前後端測試，前端偏 UI 與服務邏輯，後端偏 API、worker 與整合鏈路。
- `dist-server/`：編譯後輸出，用於正式執行，不是主要維護入口。

再往下看，這個 repo 可以用「入口檔」來快速定位：

- 前端總入口：`src/main.tsx`
- 訂閱端路由基底：`/app`
- 桌面端路由基底：`/platform`
- 管理端路由基底：`/admin`
- 使用者 API 入口：`server/api.ts`
- 管理 API 入口：`server/admin-api.ts`
- 掃描器入口：`server/scanner/index.ts`
- TradingAgents 輪詢 worker：`server/tradingagents-polling-worker.ts`
- 訊息分發 worker：`server/message-worker.ts`

## 七、可延伸的下一步

1. 再往下拆成「前端架構、後端架構、資料庫設計、部署架構」四份更細的技術說明。
2. 補一份「核心事件鏈路」說明，把訊號生成、outbox 分發、回執治理、TradingAgents 回填各自拆開。
3. 補一份「本機開發與正式部署差異」清單，明確標出 dev server、Docker Compose、Nginx 與 worker 的啟動關係。