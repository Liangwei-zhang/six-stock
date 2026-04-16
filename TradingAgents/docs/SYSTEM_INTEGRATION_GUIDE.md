# TradingAgents 通用系统接入指南

Last updated: 2026-04-08

## 1. 文档目的

这份文档面向后续所有需要接入 TradingAgents 的系统，包括但不限于：

- 内部管理后台
- 事件驱动工作流系统
- 调度器 / Cron / Airflow / Dagster 一类任务系统
- 消息队列消费者
- 数据平台 / ETL / 报表归档系统
- 运营通知系统
- 需要展示 AI 研报的门户或业务中台
- `stock` 这类已有专项集成方

目标是提供一套统一、稳定、可扩展的接入方式，避免每个系统都从零摸索接口语义、轮询策略、Webhook 契约、报表访问方式和运维边界。

如果你只关心 `stock` 的专项对接，请继续阅读：

- `docs/STOCK_INTEGRATION_CONTRACT.md`
- `docs/STOCK_INTEGRATION_DESIGN.md`
- `docs/STOCK_LOCAL_MOCK_QUICKSTART.md`

如果你关心 worker 扩缩容、告警、死信和运维指标，请继续阅读：

- `docs/OPERATIONS_AUTOSCALING.md`

## 2. 一句话理解这个服务

TradingAgents 是一个“深度分析服务”，而不是实时交易链路里的同步强依赖。

它最适合做的事情是：

- 接收某个标的的一次分析请求
- 异步运行完整的多代理分析链
- 产出结构化 JSON 结果
- 产出可供人查看的研报页面 / Markdown 研报
- 在启用时通过 Webhook 推送终态结果

它不适合做的事情是：

- 放进毫秒级热路径
- 在下单、撮合、行情快照等实时链路中作为阻塞依赖
- 把 `/analyze` 当作通用生产接口到处同步调用

## 3. 接入模式总览

建议按系统类型选择模式，而不是所有系统都接同一条路径。

| 系统类型 | 推荐模式 | 主接口 | 说明 |
|---|---|---|---|
| 调试工具 / 管理员临时调用 | 同步 | `POST /analyze` | 只适合人工调试、小批量验证 |
| 业务后台 / 管理台 | 异步 + 轮询 | `POST /jobs` + `GET /jobs/by-request/{request_id}/stock-result` | 最稳妥的通用方案 |
| 工作流 / 调度器 / 队列消费者 | 异步 + Webhook + 轮询兜底 | `POST /jobs` + Webhook | 终态用 Webhook 加速，轮询做对账 |
| 人工查看研报的系统 | 异步 + 报表页 | `report_uri` | 直接打开 HTML 研报视图 |
| 数据归档 / ETL | 异步 + 紧凑投影 | `stock-result?include_full_result_payload=false` | 先落轻量元数据，需要时再拉原始结果 |
| 运营 / 告警 / 审计系统 | 异步 + 运维接口 | `/metrics` `/operations/advisory` `/jobs/{job_id}/inspection` | 管运行态，不参与正常业务流 |

默认推荐方案：

1. 调用 `POST /jobs` 提交分析。
2. 自己生成稳定的 `request_id`。
3. 用 `GET /jobs/by-request/{request_id}/stock-result` 轮询或 Webhook 收终态。
4. 用 `report_uri` 给人看，用 `result_uri` 给程序取完整结果。

## 4. 快速开始

### 4.1 本地直接启动

```bash
tradingagents-service
```

如果你需要独立 worker：

```bash
tradingagents-worker
```

新的 report-service 包路径也已经可用：

```bash
tradingagents-report-service
```

或者直接用 uvicorn：

```bash
uvicorn tradingagents.service.app:app --host 0.0.0.0 --port 8020
```

等价的新包入口为：

```bash
uvicorn tradingagents.report_service.app:app --host 0.0.0.0 --port 8020
```

### 4.2 Docker / Compose

```bash
docker compose up --build
```

默认 compose 会启 Redis、API、Worker，适合作为“接近生产”的本地联调环境。

### 4.3 联调检查

```bash
curl http://127.0.0.1:8020/health
```

如果你想直接浏览服务控制台：

- `/`
- `/admin`
- `/docs`

## 5. 系统接入前的必备约定

### 5.1 `request_id` 由调用方生成

不要把 `request_id` 交给服务随机生成后再反向适配。接入系统应该自己生成稳定的业务主键，并把它作为幂等键传给 TradingAgents。

推荐格式：

```text
<source>:<trigger-type>:<business-key>:<analysis-date>:<run-id>
```

示例：

```text
scanner:candidate:nvda:2026-04-08:scanner-run-1842
manual:analyst-review:tsla:2026-04-08:user-9981
cron:watchlist:orcl:2026-04-08:nightly-01
```

规则：

- 同一业务意图重试时，复用同一个 `request_id`
- 业务意图发生变化时，生成新的 `request_id`
- 不要只用 `ticker + date`，否则不同来源会撞单

### 5.2 默认把 TradingAgents 当异步服务

除非是人工调试，否则不要在正式链路里默认接 `/analyze`。

### 5.3 终态读取优先按 `request_id`

多数业务系统天然持有自己的 `request_id`，因此推荐优先使用：

- `GET /jobs/by-request/{request_id}`
- `GET /jobs/by-request/{request_id}/result`
- `GET /jobs/by-request/{request_id}/stock-result`
- `GET /jobs/by-request/{request_id}/report`

## 6. 接口地图

### 6.1 系统与健康检查

| 接口 | 用途 |
|---|---|
| `GET /health` | 最基础健康检查 |
| `GET /metrics` | JSON 形式服务指标 |
| `GET /metrics/prometheus` | Prometheus 抓取入口 |
| `GET /operations/advisory` | worker 扩缩容与告警建议 |
| `GET /` | HTML 管理入口 |
| `GET /admin` | HTML 管理入口 |

### 6.2 分析执行

| 接口 | 用途 | 推荐程度 |
|---|---|---|
| `POST /analyze` | 同步直接执行分析 | 仅调试 / 小流量 |
| `POST /jobs` | 异步提交分析任务 | 强烈推荐 |

### 6.3 任务查询

| 接口 | 用途 |
|---|---|
| `GET /jobs` | 列表查询任务 |
| `GET /jobs/{job_id}` | 按 job_id 读任务状态 |
| `GET /jobs/by-request/{request_id}` | 按 request_id 读任务状态 |
| `GET /jobs/{job_id}/result` | 按 job_id 读结果 |
| `GET /jobs/by-request/{request_id}/result` | 按 request_id 读结果 |
| `GET /jobs/by-request/{request_id}/stock-result` | 读紧凑投影结果 |
| `GET /jobs/by-request/{request_id}/report` | 读研报 HTML/Markdown |

### 6.4 任务控制与运维

| 接口 | 用途 | 备注 |
|---|---|---|
| `POST /jobs/{job_id}/cancel` | 取消任务 | 运行中是否可取消取决于执行后端 |
| `DELETE /jobs/{job_id}` | 删除终态任务 | 正常业务流一般不需要 |
| `DELETE /jobs/by-request/{request_id}` | 删除终态任务 | 正常业务流一般不需要 |
| `POST /jobs/prune` | 批量清理终态任务 | 建议仅运维使用 |
| `GET /jobs/{job_id}/inspection` | 深度查看 request/result/error | 运维排障用 |

### 6.5 死信相关（Redis dispatch）

仅在 Redis dispatch 模式下有意义：

- `GET /jobs/dead-letter`
- `GET /jobs/dead-letter/{job_id}`
- `POST /jobs/dead-letter/{job_id}/retry`
- `POST /jobs/dead-letter/retry`
- `DELETE /jobs/dead-letter/{job_id}`

## 7. 核心请求模型

### 7.1 `POST /jobs` 与 `POST /analyze` 的通用请求体

```json
{
  "request_id": "scanner:candidate:nvda:2026-04-08:scanner-run-1842",
  "ticker": "NVDA",
  "analysis_date": "2026-04-08",
  "selected_analysts": ["market", "social", "news", "fundamentals"],
  "debug": false,
  "config_overrides": {
    "llm_provider": "openai",
    "deep_think_llm": "gpt-5.4",
    "quick_think_llm": "gpt-5.4-mini",
    "output_language": "English"
  }
}
```

### 7.2 字段说明

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `request_id` | string | 否，但强烈建议传 | 幂等键；不传则服务端生成 |
| `ticker` | string | 是 | 标的代码；服务端会转大写 |
| `analysis_date` | `YYYY-MM-DD` | 是 | 分析对应交易日 |
| `selected_analysts` | string[] | 否 | 默认 `market/social/news/fundamentals` |
| `debug` | boolean | 否 | 调试标记 |
| `config_overrides` | object | 否 | 覆盖模型、语言、供应商等配置 |

### 7.3 `config_overrides` 支持内容

| 字段 | 说明 |
|---|---|
| `llm_provider` | `openai/google/anthropic/xai/openrouter/ollama/minimax` |
| `deep_think_llm` | 深度推理模型 |
| `quick_think_llm` | 轻量快速模型 |
| `backend_url` | 自定义模型接口地址 |
| `output_language` | 输出语言 |
| `max_debate_rounds` | 投资辩论轮数 |
| `max_risk_discuss_rounds` | 风险辩论轮数 |
| `data_vendors` | 数据源覆盖 |
| `tool_vendors` | 工具级 vendor 覆盖 |

### 7.4 扩展字段说明

当前公开 schema 中还暴露了以下可选字段：

- `publish_video`
- `video_privacy_status`

这些字段应视为“可选扩展能力入口”。

接入建议：

- 不要把它们当作所有部署都默认可用
- 如果你的部署环境没有接通视频生成 / YouTube 发布流水线，允许忽略它们
- 如果你计划长期依赖该能力，请在本地或预发环境里先做一次端到端验收，再把它纳入正式集成契约

## 8. 同步模式

### 8.1 适用场景

- 管理员调试
- 功能验收
- 低频内部工具
- 单次人工分析

### 8.2 请求示例

```bash
curl -X POST http://127.0.0.1:8020/analyze \
  -H "Content-Type: application/json" \
  -d '{
    "request_id": "manual:debug:msft:2026-04-08:001",
    "ticker": "MSFT",
    "analysis_date": "2026-04-08"
  }'
```

### 8.3 返回特征

- HTTP `200`
- 直接返回完整 `AnalyzeResponse`
- 不经过异步队列
- 受同步并发限制控制，过载时可能返回 `429`

### 8.4 不推荐场景

- 扫描器
- 定时批处理大盘分析
- 消息队列消费链路
- 任何不能接受同步阻塞的系统

## 9. 异步模式

### 9.1 推荐原因

这是最稳定、最通用、最适合多系统长期接入的模式。

### 9.2 提交任务

```bash
curl -X POST http://127.0.0.1:8020/jobs \
  -H "Content-Type: application/json" \
  -d '{
    "request_id": "cron:watchlist:orcl:2026-04-08:nightly-01",
    "ticker": "ORCL",
    "analysis_date": "2026-04-08",
    "selected_analysts": ["market", "social", "news", "fundamentals"]
  }'
```

返回：

```json
{
  "job_id": "8f6c2c4f7e1d4f8a9c6b7d2a1f4e9b13",
  "request_id": "cron:watchlist:orcl:2026-04-08:nightly-01",
  "status": "queued",
  "ticker": "ORCL",
  "analysis_date": "2026-04-08",
  "selected_analysts": ["market", "social", "news", "fundamentals"],
  "attempt_count": 0,
  "created_at": "2026-04-08T10:15:00+00:00",
  "started_at": null,
  "finished_at": null,
  "duration_ms": null,
  "error": null
}
```

### 9.3 轮询终态

最推荐轮询：

```text
GET /jobs/by-request/{request_id}/stock-result
```

为什么优先这个接口：

- 返回结构更扁平，适合大多数业务系统直接落库
- 带 `report_uri` / `result_uri`
- 支持紧凑模式
- 对人类界面和机器读取都更友好

### 9.4 状态语义

对于 `GET /jobs/by-request/{request_id}/stock-result`：

- `202`: 任务仍在 `queued` 或 `running`
- `200`: 任务 `succeeded`
- `409`: 任务已终态失败或取消
- `404`: 未找到 `request_id`

推荐调用方行为：

- `202`: 继续轮询
- `200`: 持久化结果，结束
- `409`: 持久化错误信息，结束
- `404`: 短时间内重试；若持续存在，标记为异常并人工排查

### 9.5 推荐轮询退避

- 第 1 分钟：每 2 到 5 秒一次
- 第 2 到 10 分钟：每 15 到 30 秒一次
- 第 10 分钟以后：每 1 到 2 分钟一次

不要在前端浏览器里对大量任务做高频轮询，建议让后端或调度 worker 负责对账。

## 10. 结果模型

### 10.1 原始结果 `AnalyzeResponse`

同步接口 `/analyze` 直接返回这个模型；异步接口可通过 `/result` 拿到。

关键字段：

| 字段 | 说明 |
|---|---|
| `request_id` | 调用方业务主键 |
| `status` | 成功时固定为 `succeeded` |
| `ticker` | 标的代码 |
| `analysis_date` | 分析日期 |
| `llm_provider` | 模型提供商 |
| `deep_model` / `quick_model` | 具体模型 |
| `final_action` | 最终动作 |
| `final_decision_text` | 执行层结论文本 |
| `market_summary` 等 | 各域摘要 |
| `reports` | 各章节正文 |
| `investment_debate` / `risk_debate` | 辩论详情 |
| `duration_ms` | 总耗时 |
| `token_usage` | token 统计 |

### 10.2 紧凑投影 `StockAnalysisProjection`

推荐大多数系统直接消费这个模型。

关键字段：

| 字段 | 说明 |
|---|---|
| `request_id` / `job_id` | 双主键关联 |
| `tradingagents_status` | `queued/running/succeeded/failed/canceled` |
| `final_action` | 最终动作 |
| `decision_summary` | 决策摘要 |
| `market_summary` 等 | 分域摘要 |
| `report_uri` | 研报入口 |
| `result_uri` | 完整 JSON 入口 |
| `error_code` / `error_message` | 失败信息 |
| `result_payload` | 完整嵌套结果，可选返回 |

### 10.3 紧凑模式

如果你不想每次都把完整嵌套结果带回来：

```text
GET /jobs/by-request/{request_id}/stock-result?include_full_result_payload=false
```

适合：

- 运营后台列表页
- 大量历史任务扫描
- Webhook 落库后的补拉逻辑
- ETL 元数据归档

## 11. 研报与结果访问

### 11.1 研报接口

```text
GET /jobs/by-request/{request_id}/report
```

支持查询参数：

- `format=auto|markdown|html`
- `lang=en|zh`

典型用法：

- 人看页面：直接打开 `report_uri`
- 程序取 Markdown：`?format=markdown`
- 强制 HTML：`?format=html`
- 中文版本：`?lang=zh`
- 中文 Markdown：`?lang=zh&format=markdown`

注意：

- 中文版本依赖 `TRADINGAGENTS_SERVICE_REPORT_TRANSLATION_ENABLED=true`
- 如果没有生成中文变体，会返回 `404 report_variant_not_found`

### 11.2 完整结果接口

```text
GET /jobs/by-request/{request_id}/result
```

返回结构：

```json
{
  "job": { ... },
  "result": { ... }
}
```

适合：

- 程序化持久化完整 JSON
- 审计归档
- 需要读 `reports` / `debate details` 全量字段的系统

### 11.3 历史兼容入口

```text
GET /reports/runtime/{report_name}
```

这是给历史手工 Markdown 报告的兼容入口，不建议作为新系统的主协议。

新系统应优先依赖：

- `report_uri`
- `result_uri`

## 12. Webhook 接入

### 12.1 适用场景

- 想减少轮询压力
- 想在任务完成时立即触发后续处理
- 想让通知 / 落库 / 下游编排更及时

### 12.2 启用配置

服务侧：

- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_TIMEOUT_SECONDS`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN`

### 12.3 推送特征

- Webhook 是服务级别，不是按请求单独配置
- 所有异步终态任务都会推送到同一个 URL
- 推送是 best-effort，不影响任务终态
- 即使 Webhook 失败，任务仍然视为完成 / 失败 / 取消

### 12.4 请求头

- `Content-Type: application/json`
- `X-TradingAgents-Event: job_terminal`
- `Authorization: Bearer <token>`，如果服务配置了 token

### 12.5 载荷示例

```json
{
  "event": "job_terminal",
  "delivered_at": "2026-04-08T10:15:07+00:00",
  "projection": {
    "request_id": "cron:watchlist:orcl:2026-04-08:nightly-01",
    "job_id": "8f6c2c4f7e1d4f8a9c6b7d2a1f4e9b13",
    "ticker": "ORCL",
    "analysis_date": "2026-04-08",
    "tradingagents_status": "succeeded",
    "final_action": "BUY",
    "decision_summary": "Analysts aligned on improving momentum and sentiment.",
    "report_uri": "/jobs/by-request/cron%3Awatchlist%3Aorcl%3A2026-04-08%3Anightly-01/report",
    "result_uri": "/jobs/by-request/cron%3Awatchlist%3Aorcl%3A2026-04-08%3Anightly-01/result",
    "error_code": null,
    "error_message": null,
    "result_payload": null
  }
}
```

### 12.6 接收方实现建议

- 先校验 Header
- 再按 `request_id` 或 `job_id` 做幂等去重
- 尽快返回 `200` 或 `204`
- 不要在 Webhook 接口里做重 CPU / 长耗时工作
- 后续处理失败时，依然允许通过轮询补偿

### 12.7 不要只依赖 Webhook

正式集成里，Webhook 应该只是“加速路径”，不是唯一真相源。

推荐策略：

1. 提交任务后先落库
2. Webhook 到达时更新终态
3. 后台轮询继续对账，防止漏投或超时

## 13. 人机界面系统怎么接

如果你的系统主要是“给人看分析结果”，推荐直接使用以下组合：

1. 后台调用 `POST /jobs`
2. 列表页轮询 `stock-result?include_full_result_payload=false`
3. 详情页打开 `report_uri`
4. 需要 raw 内容时读取 `result_uri`

这样可以避免：

- 在列表页拉过大的 JSON
- 自己重新渲染 Markdown
- 自己维护报告 HTML 样式

## 14. 数据平台 / ETL / 归档系统怎么接

推荐模式：

1. 异步提交任务
2. 只拉紧凑投影
3. 终态时保存：
   - `request_id`
   - `job_id`
   - `ticker`
   - `analysis_date`
   - `tradingagents_status`
   - `final_action`
   - `report_uri`
   - `result_uri`
   - `error_code`
   - `error_message`
4. 只有在需要离线分析时，再批量读取 `result_uri`

这样做的好处是：

- 主表更轻
- 不会重复复制大量大文本
- 可以把完整 JSON 当作冷数据按需读取

## 15. 调度器 / 工作流系统怎么接

适合 Airflow、Dagster、Prefect、Argo 一类系统。

推荐编排：

1. 任务 A：提交 `POST /jobs`
2. 任务 B：等待终态（Webhook 触发或轮询）
3. 任务 C：根据 `tradingagents_status` 分支
4. 任务 D：成功后拉 `report_uri` 或 `result_uri`

不要做的事情：

- 在调度节点里直接调用 `/analyze` 跑长请求
- 在单个 DAG 节点里无限自旋轮询
- 将 TradingAgents 故障直接升级成整个业务 DAG 失败，除非该 DAG 的业务目标确实依赖分析完成

## 16. 取消、删除、清理语义

### 16.1 取消

```text
POST /jobs/{job_id}/cancel
```

语义：

- `queued` 任务通常可取消
- `running` 任务是否可取消取决于执行后端
- `process` 执行后端下，运行中任务可以被强制结束
- 默认 `thread` 后端下，运行中任务通常不可取消

### 16.2 删除

```text
DELETE /jobs/{job_id}
DELETE /jobs/by-request/{request_id}
```

仅推荐给：

- 管理后台
- 清理脚本
- 运维工具

不推荐在正常业务链路里使用。

### 16.3 批量清理

```text
POST /jobs/prune?older_than_seconds=N
```

适合：

- 管理后台清理
- 运维定时回收
- 本地开发环境重置

## 17. 运维与管理接口接入

### 17.1 指标系统

如果你在接 Prometheus、VictoriaMetrics、Grafana：

- 用 `GET /metrics/prometheus`

如果你在接内部控制台、运营看板：

- 用 `GET /metrics`
- 用 `GET /operations/advisory`

### 17.2 任务排障

如果你在做运维后台：

- `GET /jobs/{job_id}/inspection`

它适合查看：

- 原始 request payload
- result payload
- error payload
- cancel 状态
- queue delivery count
- dead-letter 元数据

### 17.3 Redis 死信运维

如果你的部署启用 Redis dispatch，则可以接：

- 死信列表
- 死信详情
- 单个重试
- 批量重试
- 死信删除

这组接口非常适合做“失败任务处理台”。

## 18. 安全与权限建议

### 18.1 管理类接口加管理令牌

如果设置了：

```text
TRADINGAGENTS_SERVICE_ADMIN_TOKEN
```

则以下接口需要：

```text
X-TradingAgents-Admin-Token: <token>
```

典型包括：

- `DELETE /jobs/*`
- `POST /jobs/prune`
- `GET /jobs/dead-letter*`
- `POST /jobs/dead-letter*`

### 18.2 Webhook 校验

如果启用了结果回调：

- 强烈建议配置 `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN`
- 接收方必须校验 Bearer Token

### 18.3 网络边界

推荐至少做到：

- 内网访问
- API Gateway / Ingress 统一收口
- 管理类接口与普通业务接口隔离权限
- worker / redis / sqlite 存储不直接暴露到公网

## 19. 部署模式差异

### 19.1 `local`

- API 进程本地执行任务
- 适合开发和最简单集成
- 最少组件

### 19.2 `sqlite`

- API 只入队，Worker 从共享 SQLite 取任务
- 适合单机共享磁盘部署
- 支持 API / Worker 分离

### 19.3 `redis`

- API 与 Worker 用 Redis 共享队列、状态和指标
- 适合多进程 / 多节点 / 更接近生产
- 支持 visibility timeout、死信、重投递

如果你是新系统首次接入，推荐优先在 `redis + process worker` 组合下完成联调，因为它最接近长期生产形态。

## 20. 关键环境变量清单

### 20.1 最常用

- `TRADINGAGENTS_SERVICE_HOST`
- `TRADINGAGENTS_SERVICE_PORT`
- `TRADINGAGENTS_SERVICE_EXECUTION_MODE`
- `TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND`
- `TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND`
- `TRADINGAGENTS_SERVICE_JOB_WORKERS`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN`
- `TRADINGAGENTS_SERVICE_REPORT_TRANSLATION_ENABLED`

### 20.2 Redis 相关

- `TRADINGAGENTS_SERVICE_REDIS_URL`
- `TRADINGAGENTS_SERVICE_REDIS_QUEUE_NAME`
- `TRADINGAGENTS_SERVICE_REDIS_VISIBILITY_TIMEOUT_SECONDS`
- `TRADINGAGENTS_SERVICE_REDIS_MAX_DELIVERY_ATTEMPTS`

### 20.3 Worker / 告警 / 扩缩容

- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MIN_WORKERS`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MAX_WORKERS`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_TARGET_QUEUE_DEPTH_PER_WORKER`
- `TRADINGAGENTS_SERVICE_WORKER_ALERT_READY_AGE_SECONDS`
- `TRADINGAGENTS_SERVICE_WORKER_ALERT_CLAIM_LATENCY_MS`
- `TRADINGAGENTS_SERVICE_WORKER_ALERT_DEAD_LETTER_DEPTH`

## 21. 多语言示例

### 21.1 curl

提交：

```bash
curl -X POST http://127.0.0.1:8020/jobs \
  -H "Content-Type: application/json" \
  -d '{
    "request_id": "manual:review:tsla:2026-04-08:001",
    "ticker": "TSLA",
    "analysis_date": "2026-04-08"
  }'
```

轮询：

```bash
curl http://127.0.0.1:8020/jobs/by-request/manual%3Areview%3Atsla%3A2026-04-08%3A001/stock-result
```

读 HTML 研报：

```bash
xdg-open http://127.0.0.1:8020/jobs/by-request/manual%3Areview%3Atsla%3A2026-04-08%3A001/report
```

### 21.2 TypeScript

仓库里已经提供了可直接复用的客户端样例：

- `integration/stock/TradingAgentsClient.ts`

最小示意：

```ts
const client = new TradingAgentsClient({
  baseUrl: "http://127.0.0.1:8020",
});

await client.submitJob({
  request_id: "manual:review:orcl:2026-04-08:001",
  ticker: "ORCL",
  analysis_date: "2026-04-08",
});

const result = await client.waitForTerminalStockResult(
  "manual:review:orcl:2026-04-08:001",
  { timeoutMs: 120_000 },
);
```

### 21.3 Python

```python
import time
import requests

base_url = "http://127.0.0.1:8020"
request_id = "batch:screen:msft:2026-04-08:001"

submit_payload = {
    "request_id": request_id,
    "ticker": "MSFT",
    "analysis_date": "2026-04-08",
}

submit = requests.post(f"{base_url}/jobs", json=submit_payload, timeout=30)
submit.raise_for_status()

while True:
    response = requests.get(
        f"{base_url}/jobs/by-request/{request_id}/stock-result",
        params={"include_full_result_payload": "false"},
        timeout=30,
    )

    if response.status_code == 202:
        time.sleep(5)
        continue

    if response.status_code in (200, 409):
        payload = response.json()
        print(payload)
        break

    response.raise_for_status()
```

## 22. 错误处理建议

### 22.1 常见 HTTP 语义

| HTTP 状态 | 含义 | 推荐处理 |
|---|---|---|
| `200` | 成功终态 | 持久化并结束 |
| `202` | 已接受或仍运行中 | 继续轮询 |
| `400` | 请求格式错误 | 调整调用方 |
| `404` | request_id / job_id 不存在 | 短暂重试，持续异常则告警 |
| `409` | 终态失败 / 取消 / 当前动作不允许 | 持久化失败信息 |
| `429` | 同步容量不足 | 退避重试或改异步 |
| `5xx` | 服务内部错误 | 按调用方重试策略退避 |

### 22.2 最佳实践

- 提交失败不应直接拖垮上游业务主流程
- 任务终态失败要持久化 `error_code` / `error_message`
- Webhook 失败与轮询失败要分开建模
- `queued/running` 不等于失败，不要过早升级成业务错误

## 23. 新系统上线清单

新系统正式接入前，至少确认：

1. 已定义稳定的 `request_id` 生成规则。
2. 已决定使用同步还是异步模式；默认应为异步。
3. 已实现最小轮询逻辑或 Webhook 对账逻辑。
4. 已确定是落紧凑投影还是完整 JSON。
5. 已明确人类查看是否直接打开 `report_uri`。
6. 已确认部署模式：`local` / `sqlite` / `redis`。
7. 已决定是否启用管理令牌和 Webhook Token。
8. 已验证失败、取消、404、409 等边界语义。
9. 已准备最小运维看板：健康检查、队列状态、失败任务查看。
10. 已在预发完成一次端到端提交流程验收。

## 24. 推荐的文档组合

面向不同团队，推荐阅读顺序：

- 业务系统开发：先看本篇，再看 `README.md` 的 service 部分
- `stock` 团队：本篇 + `docs/STOCK_INTEGRATION_CONTRACT.md` + `docs/STOCK_INTEGRATION_DESIGN.md`
- 运维团队：本篇 + `docs/OPERATIONS_AUTOSCALING.md`
- 本地联调：本篇 + `docs/STOCK_LOCAL_MOCK_QUICKSTART.md`

## 25. 结论

对绝大多数系统来说，最稳妥的接法只有一句话：

使用 `POST /jobs` 提交，使用 `request_id` 作为业务主键，使用 `GET /jobs/by-request/{request_id}/stock-result` 获取终态，使用 `report_uri` 给人看，使用 `result_uri` 给机器读，Webhook 只作为加速，不作为唯一真相源。