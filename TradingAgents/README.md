<p align="center">
  <img src="assets/TauricResearch.png" style="width: 60%; height: auto;">
</p>

<div align="center" style="line-height: 1;">
  <a href="https://arxiv.org/abs/2412.20138" target="_blank"><img alt="arXiv" src="https://img.shields.io/badge/arXiv-2412.20138-B31B1B?logo=arxiv"/></a>
  <a href="https://discord.com/invite/hk9PGKShPK" target="_blank"><img alt="Discord" src="https://img.shields.io/badge/Discord-TradingResearch-7289da?logo=discord&logoColor=white&color=7289da"/></a>
  <a href="./assets/wechat.png" target="_blank"><img alt="WeChat" src="https://img.shields.io/badge/WeChat-TauricResearch-brightgreen?logo=wechat&logoColor=white"/></a>
  <a href="https://x.com/TauricResearch" target="_blank"><img alt="X Follow" src="https://img.shields.io/badge/X-TauricResearch-white?logo=x&logoColor=white"/></a>
  <br>
  <a href="https://github.com/TauricResearch/" target="_blank"><img alt="Community" src="https://img.shields.io/badge/Join_GitHub_Community-TauricResearch-14C290?logo=discourse"/></a>
</div>

<div align="center">
  <!-- Keep these links. Translations will automatically update with the README. -->
  <a href="https://www.readme-i18n.com/TauricResearch/TradingAgents?lang=de">Deutsch</a> | 
  <a href="https://www.readme-i18n.com/TauricResearch/TradingAgents?lang=es">Español</a> | 
  <a href="https://www.readme-i18n.com/TauricResearch/TradingAgents?lang=fr">français</a> | 
  <a href="https://www.readme-i18n.com/TauricResearch/TradingAgents?lang=ja">日本語</a> | 
  <a href="https://www.readme-i18n.com/TauricResearch/TradingAgents?lang=ko">한국어</a> | 
  <a href="https://www.readme-i18n.com/TauricResearch/TradingAgents?lang=pt">Português</a> | 
  <a href="https://www.readme-i18n.com/TauricResearch/TradingAgents?lang=ru">Русский</a> | 
  <a href="https://www.readme-i18n.com/TauricResearch/TradingAgents?lang=zh">中文</a>
</div>

---

# TradingAgents: Multi-Agents LLM Financial Trading Framework

## News
- [2026-03] **TradingAgents v0.2.3** released with multi-language support, GPT-5.4 family models, unified model catalog, backtesting date fidelity, and proxy support.
- [2026-03] **TradingAgents v0.2.2** released with GPT-5.4/Gemini 3.1/Claude 4.6 model coverage, five-tier rating scale, OpenAI Responses API, Anthropic effort control, and cross-platform stability.
- [2026-02] **TradingAgents v0.2.0** released with multi-provider LLM support (GPT-5.x, Gemini 3.x, Claude 4.x, Grok 4.x) and improved system architecture.
- [2026-01] **Trading-R1** [Technical Report](https://arxiv.org/abs/2509.11420) released, with [Terminal](https://github.com/TauricResearch/Trading-R1) expected to land soon.

<div align="center">
<a href="https://www.star-history.com/#TauricResearch/TradingAgents&Date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=TauricResearch/TradingAgents&type=Date&theme=dark" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=TauricResearch/TradingAgents&type=Date" />
   <img alt="TradingAgents Star History" src="https://api.star-history.com/svg?repos=TauricResearch/TradingAgents&type=Date" style="width: 80%; height: auto;" />
 </picture>
</a>
</div>

> 🎉 **TradingAgents** officially released! We have received numerous inquiries about the work, and we would like to express our thanks for the enthusiasm in our community.
>
> So we decided to fully open-source the framework. Looking forward to building impactful projects with you!

<div align="center">

🚀 [TradingAgents](#tradingagents-framework) | 🗺️ [Development Plan](docs/DEVELOPMENT_PLAN.md) | 🧩 [System Integration Guide](docs/SYSTEM_INTEGRATION_GUIDE.md) | 🔌 [stock Integration Contract](docs/STOCK_INTEGRATION_CONTRACT.md) | 🧪 [stock Local Mock Quickstart](docs/STOCK_LOCAL_MOCK_QUICKSTART.md) | ✅ [stock QA Checklist](docs/STOCK_QA_CHECKLIST.md) | 🛠️ [Operations](docs/OPERATIONS_AUTOSCALING.md) | ⚡ [Installation & CLI](#installation-and-cli) | 🎬 [Demo](https://www.youtube.com/watch?v=90gr5lwjIho) | 📦 [Package Usage](#tradingagents-package) | 🤝 [Contributing](#contributing) | 📄 [Citation](#citation)

</div>

## TradingAgents Framework

TradingAgents is a multi-agent trading framework that mirrors the dynamics of real-world trading firms. By deploying specialized LLM-powered agents: from fundamental analysts, sentiment experts, and technical analysts, to trader, risk management team, the platform collaboratively evaluates market conditions and informs trading decisions. Moreover, these agents engage in dynamic discussions to pinpoint the optimal strategy.

<p align="center">
  <img src="assets/schema.png" style="width: 100%; height: auto;">
</p>

> TradingAgents framework is designed for research purposes. Trading performance may vary based on many factors, including the chosen backbone language models, model temperature, trading periods, the quality of data, and other non-deterministic factors. [It is not intended as financial, investment, or trading advice.](https://tauric.ai/disclaimer/)

Our framework decomposes complex trading tasks into specialized roles. This ensures the system achieves a robust, scalable approach to market analysis and decision-making.

### Analyst Team
- Fundamentals Analyst: Evaluates company financials and performance metrics, identifying intrinsic values and potential red flags.
- Sentiment Analyst: Analyzes social media and public sentiment using sentiment scoring algorithms to gauge short-term market mood.
- News Analyst: Monitors global news and macroeconomic indicators, interpreting the impact of events on market conditions.
- Technical Analyst: Utilizes technical indicators (like MACD and RSI) to detect trading patterns and forecast price movements.

<p align="center">
  <img src="assets/analyst.png" width="100%" style="display: inline-block; margin: 0 2%;">
</p>

### Researcher Team
- Comprises both bullish and bearish researchers who critically assess the insights provided by the Analyst Team. Through structured debates, they balance potential gains against inherent risks.

<p align="center">
  <img src="assets/researcher.png" width="70%" style="display: inline-block; margin: 0 2%;">
</p>

### Trader Agent
- Composes reports from the analysts and researchers to make informed trading decisions. It determines the timing and magnitude of trades based on comprehensive market insights.

<p align="center">
  <img src="assets/trader.png" width="70%" style="display: inline-block; margin: 0 2%;">
</p>

### Risk Management and Portfolio Manager
- Continuously evaluates portfolio risk by assessing market volatility, liquidity, and other risk factors. The risk management team evaluates and adjusts trading strategies, providing assessment reports to the Portfolio Manager for final decision.
- The Portfolio Manager approves/rejects the transaction proposal. If approved, the order will be sent to the simulated exchange and executed.

<p align="center">
  <img src="assets/risk.png" width="70%" style="display: inline-block; margin: 0 2%;">
</p>

## Installation and CLI

### Installation

Clone TradingAgents:
```bash
git clone https://github.com/TauricResearch/TradingAgents.git
cd TradingAgents
```

Create a virtual environment in any of your favorite environment managers:
```bash
conda create -n tradingagents python=3.13
conda activate tradingagents
```

Install the package and its dependencies:
```bash
pip install .
```

### Required APIs

TradingAgents supports multiple LLM providers. Set the API key for your chosen provider:

```bash
export OPENAI_API_KEY=...          # OpenAI (GPT)
export GOOGLE_API_KEY=...          # Google (Gemini)
export ANTHROPIC_API_KEY=...       # Anthropic (Claude)
export XAI_API_KEY=...             # xAI (Grok)
export OPENROUTER_API_KEY=...      # OpenRouter
export MINIMAX_API_KEY=...         # MiniMax (OpenAI-compatible)
export ALPHA_VANTAGE_API_KEY=...   # Alpha Vantage
```

For local models, configure Ollama with `llm_provider: "ollama"` in your config.
For MiniMax, configure `llm_provider: "minimax"`; TradingAgents defaults to `https://api.minimax.io/v1` and you can still override `backend_url` if your account uses a different host.

Alternatively, copy `.env.example` to `.env` and fill in your keys:
```bash
cp .env.example .env
```

### CLI Usage

Launch the interactive CLI:
```bash
tradingagents          # installed command
python -m cli.main     # alternative: run directly from source
```
You will see a screen where you can select your desired tickers, analysis date, LLM provider, research depth, and more.

<p align="center">
  <img src="assets/cli/cli_init.png" width="100%" style="display: inline-block; margin: 0 2%;">
</p>

An interface will appear showing results as they load, letting you track the agent's progress as it runs.

<p align="center">
  <img src="assets/cli/cli_news.png" width="100%" style="display: inline-block; margin: 0 2%;">
</p>

<p align="center">
  <img src="assets/cli/cli_transaction.png" width="100%" style="display: inline-block; margin: 0 2%;">
</p>

## TradingAgents Package

### Implementation Details

We built TradingAgents with LangGraph to ensure flexibility and modularity. The framework supports multiple LLM providers: OpenAI, Google, Anthropic, xAI, OpenRouter, Ollama, and MiniMax.

### Python Usage

To use TradingAgents inside your code, you can import the `tradingagents` module and initialize a `TradingAgentsGraph()` object. The `.propagate()` function will return a decision. You can run `main.py`, here's also a quick example:

```python
from tradingagents.graph.trading_graph import TradingAgentsGraph
from tradingagents.default_config import DEFAULT_CONFIG

ta = TradingAgentsGraph(debug=True, config=DEFAULT_CONFIG.copy())

# forward propagate
_, decision = ta.propagate("NVDA", "2026-01-15")
print(decision)
```

You can also adjust the default configuration to set your own choice of LLMs, debate rounds, etc.

```python
from tradingagents.graph.trading_graph import TradingAgentsGraph
from tradingagents.default_config import DEFAULT_CONFIG

config = DEFAULT_CONFIG.copy()
config["llm_provider"] = "openai"        # openai, google, anthropic, xai, openrouter, ollama, minimax
config["deep_think_llm"] = "gpt-5.4"     # Model for complex reasoning
config["quick_think_llm"] = "gpt-5.4-mini" # Model for quick tasks
config["max_debate_rounds"] = 2

ta = TradingAgentsGraph(debug=True, config=config)
_, decision = ta.propagate("NVDA", "2026-01-15")
print(decision)
```

See `tradingagents/default_config.py` for all configuration options.

### Service Preview

TradingAgents now includes a first FastAPI service skeleton for internal integration work.

When the service is running, open `/` or `/admin` in a browser to use the built-in management console for health, recent jobs, queue advisory, and payload inspection. Open `/library` to browse archived research reports, traces, video packages, and materials from past runs.

Start the service with:

```bash
tradingagents-service
```

The new report-service package path is also available:

```bash
tradingagents-report-service
```

For a dedicated worker process backed by the shared SQLite job store, start:

```bash
tradingagents-worker
```

Or run it directly with uvicorn:

```bash
uvicorn tradingagents.service.app:app --host 0.0.0.0 --port 8020
```

The equivalent new package entrypoint is:

```bash
uvicorn tradingagents.report_service.app:app --host 0.0.0.0 --port 8020
```

Available endpoints in this first version:

- `GET /health`
- `GET /library`
- `GET /metrics`
- `GET /metrics/prometheus`
- `GET /operations/advisory`
- `GET /analysis/analysts`
- `POST /analyze`
- `POST /jobs`
- `GET /jobs`
- `GET /jobs/events`
- `POST /jobs/prune`
- `GET /jobs/{job_id}/inspection`
- `GET /jobs/by-request/{request_id}`
- `GET /jobs/by-request/{request_id}/result`
- `GET /jobs/by-request/{request_id}/trace`
- `GET /jobs/by-request/{request_id}/stock-result`
- `DELETE /jobs/by-request/{request_id}`
- `POST /jobs/dead-letter/retry`
- `GET /jobs/dead-letter/{job_id}`
- `DELETE /jobs/dead-letter/{job_id}`
- `GET /jobs/{job_id}`
- `GET /jobs/{job_id}/result`
- `DELETE /jobs/{job_id}`
- `POST /jobs/{job_id}/cancel`

`GET /analysis/analysts` exposes the supported analyst catalog and default order for UI or downstream tooling. `GET /jobs/events` provides a server-sent events stream of health, metrics, and filtered job snapshots; when scoped with `request_id`, the stream closes automatically once that request reaches a terminal state. `GET /jobs/by-request/{request_id}/trace` exposes the request-scoped execution trace artifact, including executor lifecycle events and, in live mode, captured LLM/tool callbacks.

For a one-command local mock integration against the sibling `stock` repository, use:

```bash
./ops/start-stock-mock.sh
```

Reuse existing images by default, or force a rebuild when required:

```bash
TRADINGAGENTS_FORCE_BUILD=1 ./ops/start-stock-mock.sh
```

See `docs/STOCK_LOCAL_MOCK_QUICKSTART.md` for the stock network assumptions, custom path overrides, and stop command.

Example request:

```bash
curl -X POST http://127.0.0.1:8020/analyze \
  -H "Content-Type: application/json" \
  -d '{
    "ticker": "NVDA",
    "analysis_date": "2026-01-15",
    "selected_analysts": ["market", "social", "news", "fundamentals"]
  }'
```

The response returns a structured JSON payload with the final action, report sections, debate summaries, selected models, runtime duration, and token usage.

For non-blocking execution, submit the same payload to `POST /jobs`. The service returns a job record immediately, and you can poll `GET /jobs/{job_id}` for status or `GET /jobs/{job_id}/result` for the final payload.

By default, `POST /jobs` uses the local in-process dispatcher. If you set `TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=sqlite` together with `TRADINGAGENTS_SERVICE_JOB_STORE_PATH`, the API only enqueues work into the shared SQLite store and one or more `tradingagents-worker` processes execute those jobs independently on the same shared filesystem.

In that sqlite dispatch mode, the API and workers also share a persistent metrics store in the same SQLite database, so `GET /metrics` and `GET /metrics/prometheus` include background execution counts from the worker side instead of only the API process-local view.

If you set `TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=redis`, the API and workers use Redis for queue transport, persisted job state, request-id lookups, and shared metrics aggregation. This removes the shared-disk requirement from the queue/worker split and is the preferred path for multi-process or multi-node deployments. Configure it with `TRADINGAGENTS_SERVICE_REDIS_URL`, `TRADINGAGENTS_SERVICE_REDIS_QUEUE_NAME`, `TRADINGAGENTS_SERVICE_REDIS_VISIBILITY_TIMEOUT_SECONDS`, and `TRADINGAGENTS_SERVICE_REDIS_MAX_DELIVERY_ATTEMPTS`.

In redis dispatch mode, claimed jobs are protected by a visibility timeout lease. If a worker disappears before acknowledging completion, another worker reclaims the expired lease and requeues the job. Once the same job exceeds the configured delivery budget, it is moved into a dead-letter bucket and marked failed in the persisted job store instead of looping forever.

`GET /jobs` lists known jobs and supports `request_id`, `status`, and `limit` query parameters. This is the easiest way to recover persisted jobs after a restart when the caller only has its original request ID.

If the caller expects a one-to-one mapping from its own request identifier to a single TradingAgents job, it can use `GET /jobs/by-request/{request_id}` and `GET /jobs/by-request/{request_id}/result` directly instead of first listing jobs and extracting the `job_id`.

If `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL` is configured, terminal background jobs also trigger a best-effort outbound `POST` to that URL with a stock-friendly result projection. The webhook is service-level, not per-request: every completed, failed, or canceled async job is pushed to the same configured sink. Use `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN` to attach a bearer token and `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_TIMEOUT_SECONDS` to bound delivery latency. Delivery is non-blocking and does not change the persisted job state if the receiver is unavailable.

The outbound webhook includes `Authorization: Bearer ...` when configured, an `X-TradingAgents-Event: job_terminal` header, and a JSON payload shaped like `JobResultWebhookEvent`. For stock integration, the recommended pattern is webhook-first with `GET /jobs/by-request/{request_id}/stock-result` as reconciliation and fallback. Webhook projections are intentionally compact: they include `trace_uri`, `report_uri`, and `result_uri`, and omit the nested `result_payload` so downstream receivers can dereference the full analysis only when needed. The canonical report artifact remains the English markdown report behind `report_uri`, and stock management UIs can open it directly in a browser for the rendered reading view. When `TRADINGAGENTS_SERVICE_REPORT_TRANSLATION_ENABLED=true`, the same report endpoint also serves an automatically generated Simplified Chinese variant via `?lang=zh`.

Terminal jobs can also be explicitly removed through `DELETE /jobs/{job_id}` or `DELETE /jobs/by-request/{request_id}`. This immediately removes them from memory and, when configured, from the SQLite job store. Running and queued jobs are not deletable and return a conflict response.

For bulk cleanup, `POST /jobs/prune?older_than_seconds=N` removes terminal jobs whose completion time is older than `N` seconds. Passing `0` prunes all terminal jobs immediately, which is useful for admin cleanup even when TTL-based retention is disabled.

When Redis dispatch is enabled, `GET /jobs/dead-letter` lists dead-lettered jobs together with their persisted job records, and `POST /jobs/dead-letter/{job_id}/retry` clears the dead-letter marker and requeues that same job for another worker attempt. Deleting or pruning a dead-lettered job also clears its Redis dead-letter metadata so queue depth stays consistent.

For higher-volume remediation, `POST /jobs/dead-letter/retry` supports batch retries, `DELETE /jobs/dead-letter/{job_id}` provides a dead-letter-specific delete path for operational UIs, and `GET /jobs/{job_id}/inspection` exposes the raw request, result, error, dead-letter metadata, and queue delivery count needed for deeper triage.

`GET /operations/advisory` turns the current queue telemetry into a worker autoscaling recommendation plus alert states. The same advisory is also exposed in `/metrics` and as extra gauges in `/metrics/prometheus`, which makes it straightforward to wire KEDA, Prometheus alerting, or internal control-plane tooling against one consistent contract.

If `TRADINGAGENTS_SERVICE_ADMIN_TOKEN` is set, management endpoints such as `DELETE /jobs/*`, `POST /jobs/prune`, `GET /jobs/dead-letter`, and `POST /jobs/dead-letter/*/retry` require the `X-TradingAgents-Admin-Token` header with the matching token. Keep this enabled in production even if other endpoints remain open to internal callers.

If you provide a `request_id` in the job submission payload, the in-memory job manager treats it as an idempotency key and returns the existing job for repeat submissions with the same request ID.

Queued jobs can be canceled through `POST /jobs/{job_id}/cancel`. When `TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND=process`, running jobs are executed in a separate Python subprocess and can also be force-canceled. In the default `thread` backend, only queued jobs are cancelable and running jobs still return a conflict response.

With `TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=sqlite` or `redis`, those cancellation semantics apply inside the dedicated worker process instead of the API server. SQLite mode is suitable for single-node shared-disk deployments; Redis mode is the fully remote queue/state path.

Retryable background job failures can be retried in-process by setting `TRADINGAGENTS_SERVICE_JOB_MAX_RETRIES` to a non-negative integer. This retry budget applies to `POST /jobs` executions only; synchronous `POST /analyze` requests still fail fast and return the first structured error.

`TRADINGAGENTS_SERVICE_JOB_TIMEOUT_SECONDS` applies to async jobs. Real timeout enforcement requires `TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND=process`, because the service can then terminate the worker subprocess directly. In `thread` mode, the timeout value is reported in metrics for visibility but does not forcibly stop running Python work.

If `TRADINGAGENTS_SERVICE_JOB_STORE_PATH` is set, job metadata and completed result payloads are persisted to a local SQLite database for local or sqlite-dispatch modes. On the next service start, any job left in `queued` or `running` is surfaced as a failed `job_interrupted` record instead of silently disappearing.

If `TRADINGAGENTS_SERVICE_JOB_RETENTION_SECONDS` is greater than zero, completed, failed, and canceled jobs older than that TTL are automatically pruned from memory and from the SQLite store. This prevents long-running services from accumulating unbounded historical job records.

The service also exposes `GET /metrics` with in-memory operational counters, latency percentiles, token totals, job status counts, retry counters, prune counters, rejection/error counters, and queue telemetry such as ready depth, inflight depth, dead-letter depth, oldest ready age, reclaim counts, dead-letter counts, and queue-claim latency.

For external monitoring backends, `GET /metrics/prometheus` exposes the same runtime state as Prometheus-compatible text exposition so the service can be scraped by Prometheus, VictoriaMetrics, or compatible collectors without changing the JSON metrics contract used by internal callers. In sqlite dispatch mode those metrics are shared through SQLite; in redis dispatch mode they are shared through Redis.

### Container Usage

Build the service image with:

```bash
docker build -t tradingagents-service .
```

Run it with:

```bash
docker run --rm -p 8020:8020 --env-file .env tradingagents-service
```

This starts the FastAPI service and exposes the same `/health`, `/analyze`, and job endpoints described above.

For local compose-based startup, use:

```bash
docker compose up --build
```

The sample compose profile is defined in `docker-compose.yml` and now starts Redis, the API service, and a worker together. By default the compose profile forces `TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=redis` and `TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND=process`, so it comes up with a real remote queue/worker split and real timeout/cancel behavior even if `.env` still uses the local defaults.

If you prefer the older SQLite single-node mode, override the compose environment with `TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=sqlite` and a shared `TRADINGAGENTS_SERVICE_JOB_STORE_PATH` mounted into both containers.

### Continuous Integration

The repo now includes a GitHub Actions workflow at `.github/workflows/ci.yml` that installs the package, compiles Python sources, runs unit tests, and smoke-imports the service app.

For local validation that matches CI more closely:

```bash
uv venv .venv
uv pip install --python .venv/bin/python '.[test]'
.venv/bin/python -m unittest discover -s tests -v
```

The CI workflow also builds the container image to verify the Dockerfile stays in sync with the Python package configuration.

Service runtime safety knobs are available through environment variables:

- `TRADINGAGENTS_SERVICE_EXECUTION_MODE`
- `TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND`
- `TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND`
- `TRADINGAGENTS_SERVICE_JOB_WORKERS`
- `TRADINGAGENTS_SERVICE_JOB_TIMEOUT_SECONDS`
- `TRADINGAGENTS_SERVICE_JOB_RETENTION_SECONDS`
- `TRADINGAGENTS_SERVICE_MAX_CONCURRENT_SYNC_ANALYSES`
- `TRADINGAGENTS_SERVICE_METRICS_HISTORY_SIZE`
- `TRADINGAGENTS_SERVICE_JOB_STORE_PATH`
- `TRADINGAGENTS_SERVICE_ADMIN_TOKEN`
- `TRADINGAGENTS_SERVICE_WORKER_POLL_INTERVAL_MS`
- `TRADINGAGENTS_SERVICE_REDIS_URL`
- `TRADINGAGENTS_SERVICE_REDIS_QUEUE_NAME`
- `TRADINGAGENTS_SERVICE_REDIS_VISIBILITY_TIMEOUT_SECONDS`
- `TRADINGAGENTS_SERVICE_REDIS_MAX_DELIVERY_ATTEMPTS`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_TIMEOUT_SECONDS`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MIN_WORKERS`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MAX_WORKERS`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_TARGET_QUEUE_DEPTH_PER_WORKER`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_SCALE_OUT_READY_AGE_SECONDS`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_SCALE_OUT_CLAIM_LATENCY_MS`
- `TRADINGAGENTS_SERVICE_WORKER_ALERT_READY_AGE_SECONDS`
- `TRADINGAGENTS_SERVICE_WORKER_ALERT_CLAIM_LATENCY_MS`
- `TRADINGAGENTS_SERVICE_WORKER_ALERT_DEAD_LETTER_DEPTH`

`TRADINGAGENTS_SERVICE_EXECUTION_MODE` supports two values:

- `live`: run the real TradingAgents graph and require a real provider/model configuration
- `mock`: return a deterministic development-only success payload for local integration and downstream contract validation

In `mock` mode, the service intentionally returns placeholder model metadata such as `llm_provider=mock`, `deep_model=mock-deep`, and `quick_model=mock-quick`. These values are for local integration visibility only and should not be treated as real production model labels.

For the recommended stock-side usage pattern, see [docs/STOCK_INTEGRATION_CONTRACT.md](docs/STOCK_INTEGRATION_CONTRACT.md) and the stock-side implementation guide at [docs/STOCK_INTEGRATION_DESIGN.md](docs/STOCK_INTEGRATION_DESIGN.md). A stock-facing projection endpoint is available at `GET /jobs/by-request/{request_id}/stock-result`, and the same projection is emitted through the optional result webhook sink. Terminal projections now include `report_uri` for the canonical English research report and `result_uri` for the full structured JSON result; callers that only need a compact payload can pass `include_full_result_payload=false`. Opening `report_uri` in a browser now renders a readable HTML view for management users, while `?format=markdown` returns the raw markdown artifact for programmatic consumption. When automatic report translation is enabled, `?lang=zh` returns the generated Simplified Chinese variant from the same endpoint. For already-generated standalone markdown files under `runtime_reports/`, stock can temporarily open `GET /reports/runtime/{report_name}` and use `?format=markdown` when raw markdown is needed. Ready-to-adapt integration assets live under `integration/stock/`.

For queue-driven worker autoscaling, Prometheus alerting, and KEDA examples, see [docs/OPERATIONS_AUTOSCALING.md](docs/OPERATIONS_AUTOSCALING.md) plus the sample assets under `ops/`.

Service config overrides are validated before execution. Supported `llm_provider` values are `openai`, `google`, `anthropic`, `xai`, `openrouter`, `ollama`, and `minimax`. Data vendor overrides accept `yfinance` and `alpha_vantage`, including comma-separated fallback chains.

## Contributing

We welcome contributions from the community! Whether it's fixing a bug, improving documentation, or suggesting a new feature, your input helps make this project better. If you are interested in this line of research, please consider joining our open-source financial AI research community [Tauric Research](https://tauric.ai/).

## Citation

Please reference our work if you find *TradingAgents* provides you with some help :)

```
@misc{xiao2025tradingagentsmultiagentsllmfinancial,
      title={TradingAgents: Multi-Agents LLM Financial Trading Framework}, 
      author={Yijia Xiao and Edward Sun and Di Luo and Wei Wang},
      year={2025},
      eprint={2412.20138},
      archivePrefix={arXiv},
      primaryClass={q-fin.TR},
      url={https://arxiv.org/abs/2412.20138}, 
}
```
