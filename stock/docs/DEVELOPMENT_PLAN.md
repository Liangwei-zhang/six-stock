# TradingAgents Development Plan

Last updated: 2026-04-04

## 1. Purpose

This document is the execution baseline for TradingAgents development.

Use it to answer three questions before starting work:

- Does the work directly support the target product direction?
- Does the work fit an active milestone?
- Does the work improve service readiness instead of only adding research complexity?

If a task does not clearly map to a milestone in this file, it should be treated as backlog until its business value is justified.

## 2. Project Positioning

TradingAgents is not the primary trading platform.
TradingAgents is the deep-path AI analysis engine that complements a faster rule-based system such as stock.

Target role:

- Input: ticker, analysis date, analysis options, provider/config overrides.
- Core process: analyst reports -> bull/bear debate -> trader proposal -> risk debate -> portfolio manager decision.
- Output: structured AI analysis result, final action, report summaries, trace metadata, and operational metrics.

North-star outcome:

- TradingAgents can be deployed as an independent Python service.
- External systems can call it through a stable API contract.
- Long-running analysis can be executed safely without blocking caller critical paths.
- Results are structured enough for storage, notifications, and UI rendering.

## 3. Current Baseline

As of 2026-04-03, the repo is a strong research framework but not yet a production-ready service.

| Area | Current state | Notes |
|---|---|---|
| Multi-agent workflow | Good | `TradingAgentsGraph.propagate()` already runs the full analysis chain |
| CLI experience | Good | Interactive CLI exists and exposes useful runtime feedback |
| LLM provider abstraction | Good | OpenAI, Google, Anthropic, xAI, OpenRouter, Ollama are abstracted |
| Data vendor routing | Good | yfinance and Alpha Vantage routing already exist |
| Structured service API | Partial | FastAPI service, schemas, and job listing/query endpoints exist, but contract hardening still needs live verification |
| Async job execution | Partial | In-memory job submission, polling, request-id idempotency, queued-job cancellation, process-backed running-job cancellation, terminal-job deletion, manual prune operations, configurable retry-on-retryable-failure, optional SQLite-backed persistence, TTL-based cleanup, opt-in subprocess timeouts, a shared-store dedicated SQLite worker path, and a Redis-backed remote queue/state path now exist; Redis now also has visibility-timeout lease recovery, dead-letter handling, and admin retry/list controls, but broader HA validation and explicit worker autoscaling policy are still missing |
| Deployment packaging | Partial | Dockerfile and a sample compose profile exist, but production deployment profiles are still minimal |
| CI/CD | Partial | GitHub Actions baseline exists for install, compile, test, and service import smoke checks |
| Testing depth | Improving | Service unit tests were added and lightweight import coupling has been reduced |
| Output persistence | Partial | Config exists, but result path handling is not fully unified |
| Observability | Partial | Service now has structured event logging, retry/prune counters, sync concurrency caps, stricter config validation, a Prometheus-compatible scrape endpoint, shared SQLite-backed metrics aggregation for dedicated workers, shared Redis-backed metrics aggregation for remote workers, and queue telemetry for depth, oldest-ready age, reclaim/dead-letter totals, and queue-claim latency, but no full remote metrics pipeline or dashboards yet |

## 4. Direction Guardrails

The project is considered off-track if work repeatedly violates these rules:

- Do not merge TradingAgents into the stock repo.
- Do not make stock scanner wait on synchronous deep analysis in the hot path.
- Do not use free-form text as the only external API contract.
- Do not add new agents before the service boundary, schema, and deployment baseline exist.
- Do not let provider-specific parameters leak into the external API unless wrapped in a controlled config model.
- Do not treat research convenience as a substitute for testability and reproducibility.
- Do not make AI output a mandatory execution gate before latency, failure handling, and monitoring are in place.

## 5. Target Architecture

```text
stock (TypeScript)
  scanner / liveStrategyEngine / notifications
            |
            | HTTP or queue
            v
TradingAgents Service (Python)
  API layer
  job orchestration
  TradingAgentsGraph executor
  result serializer
  cache / queue / persistence
            |
            v
structured AI analysis result
```

Recommended shape inside this repo:

```text
docs/
  DEVELOPMENT_PLAN.md
tradingagents/
  ... existing core graph and agents ...
service/
  app.py
  schemas.py
  jobs.py
  serializers.py
  config.py
tests/
  unit/
  integration/
  contract/
```

The core graph should remain reusable as a library.
The service layer should wrap it, not replace it.

## 6. Milestones

### M0. Baseline Hardening

Objective: make the current repo deterministic enough to evolve safely.

Key tasks:

- Unify output and cache paths under config instead of mixing config values and hardcoded paths.
- Reduce import-time coupling so light tests do not require every optional runtime dependency.
- Separate CLI-only dependencies from core library behavior where practical.
- Define a reproducible local setup path using `python3 -m venv` or equivalent.
- Add a minimal smoke test that validates core imports and config loading.

Deliverables:

- Stable path handling.
- Cleaner import boundaries.
- Local setup instructions that work in a fresh environment.
- Minimal baseline tests that can run in CI.

Acceptance criteria:

- A clean environment can install the project with documented steps.
- Lightweight tests run without requiring all live provider dependencies.
- No critical output path remains hardcoded outside config.

### M1. API Contract and Service Skeleton

Objective: expose TradingAgents as a callable service without changing core analysis logic.

Key tasks:

- Add a service package with a minimal FastAPI app.
- Implement `/health`.
- Implement a synchronous `/analyze` endpoint for internal testing only.
- Define request/response schemas with versioned fields.
- Add a serializer that converts graph state into structured JSON.

Minimum response fields:

- `request_id`
- `ticker`
- `analysis_date`
- `final_action`
- `final_decision_text`
- `market_summary`
- `sentiment_summary`
- `news_summary`
- `fundamentals_summary`
- `investment_debate_summary`
- `risk_debate_summary`
- `llm_provider`
- `deep_model`
- `quick_model`
- `duration_ms`
- `token_usage`
- `status`

Deliverables:

- Service entrypoint.
- Pydantic schemas.
- Structured response serializer.
- Internal API documentation.

Acceptance criteria:

- A local HTTP request can trigger a full analysis.
- The response is machine-readable and stable across runs.
- No external consumer needs to parse free text to get the final action.

### M2. Async Job Execution

Objective: make deep analysis safe for external platforms.

Key tasks:

- Add job submission and polling endpoints.
- Introduce job states: `queued`, `running`, `succeeded`, `failed`, `canceled`.
- Define timeout, retry, and idempotency behavior.
- Store job metadata and result payloads.
- Add cancellation hooks where feasible.
- Provide an isolated execution backend for jobs that need real timeout and kill semantics.

Recommended endpoints:

- `POST /jobs`
- `GET /jobs/{job_id}`
- `GET /jobs/{job_id}/result`

Technology options:

- Lightweight start: in-process queue for local development.
- Production-ready path: Redis-backed queue or dedicated worker process.

Current implementation note:

- A dedicated worker path now exists in two forms: shared SQLite state for single-node deployments and Redis-backed queue/state/metrics for remote worker topologies.

Acceptance criteria:

- A caller can submit work without blocking on full analysis.
- Failed jobs return actionable error states.
- Long tasks do not break API responsiveness.
- At least one supported backend can enforce real job timeout and running-job cancellation instead of only best-effort queued cancellation.

### M3. Observability and Operational Safety

Objective: make service behavior visible and operable.

Key tasks:

- Add structured logs with request and job identifiers.
- Expose latency, success rate, token usage, and tool-call counts.
- Separate user errors from provider failures and internal exceptions.
- Add request validation and configuration validation.
- Add rate limiting or concurrency caps for analysis jobs.

Metrics to track:

- Job success rate
- P50 and P95 latency
- LLM token input/output
- Average cost per analysis if available
- Provider failure rate
- Result serialization success rate

Acceptance criteria:

- Operators can explain why a request failed.
- Basic metrics exist for latency and reliability.
- Resource-intensive workloads can be throttled.

### M4. Delivery Baseline

Objective: make the project buildable and deployable by others.

Key tasks:

- Add a Dockerfile.
- Add GitHub Actions workflows for install, lint, and test.
- Add service startup documentation.
- Document environment variables and optional provider requirements.
- Add a sample deployment profile for local compose or single-container deployment.

Acceptance criteria:

- The repo can be built into a container image.
- CI validates core quality gates on each change.
- A new developer can run the service without reverse-engineering the repo.

### M5. stock Integration

Objective: integrate TradingAgents into the broader product architecture without breaking fast-path behavior.

Key tasks:

- Define the exact contract expected by the stock AI gateway.
- Decide which events trigger AI analysis.
- Persist analysis results in stock-side storage.
- Add result display surfaces in the stock platform UI.
- Define fallback behavior when TradingAgents is slow or unavailable.

Integration policy:

- Fast-path stays rule-based and low latency.
- Deep-path runs asynchronously.
- AI output is first used as context, explanation, and secondary confirmation.
- AI output only becomes gating logic after measured reliability and business review.

Acceptance criteria:

- stock can submit analysis requests and consume structured results.
- Notification and UI layers can render AI summaries without custom parsing.
- Failure of TradingAgents does not break stock primary workflows.

Current note:

- Initial integration contract is now documented in `docs/STOCK_INTEGRATION_CONTRACT.md` and should be treated as the baseline for stock-side adapter work.

### M6. Advanced Iteration

Objective: improve research value after the service baseline is solid.

Candidate items:

- Persistent memory across runs.
- Batch analysis and watchlist mode.
- Result caching for repeated requests.
- Better debate summarization and confidence scoring.
- Backtest harness for AI-assisted decision evaluation.
- More granular analyst selection and cost tiers.
- Human review tools for comparing AI output against realized outcomes.

Rule for this milestone:

- Do not start advanced iteration until M0 through M4 are complete.

## 7. Immediate Execution Order

The next work should be done in this order:

1. Harden import boundaries and config consistency.
2. Add structured result serialization.
3. Add FastAPI service skeleton and synchronous internal endpoint.
4. Add async job model and result persistence.
5. Add logging, metrics, and concurrency controls.
6. Add Docker and CI.
7. Integrate with stock.

If work starts with new analyst features before step 3, the project is likely drifting.

## 8. Definition of Done for the Service Baseline

TradingAgents can be considered ready for first external integration when all items below are true:

- Core analysis can be triggered by HTTP API.
- The main response is structured JSON, not only raw text.
- Long-running jobs can be submitted asynchronously.
- Errors are categorized and returned consistently.
- The service has containerized startup instructions.
- CI runs baseline tests on every change.
- stock can consume the result without parsing prompt-shaped output.

## 9. Drift Review Checklist

Run this checklist during planning, PR review, or weekly sync.

- Is the current task mapped to M0, M1, M2, M3, M4, M5, or M6?
- Does the change improve service readiness, integration safety, or measurable research quality?
- Does the change preserve fast-path and deep-path separation?
- Does the change make outputs more structured, testable, or observable?
- Does the change avoid increasing provider lock-in at the API boundary?
- Does the change keep core graph logic reusable outside the service layer?
- If the work adds complexity, is there a matching test or operational benefit?

If the answer to most of these is no, stop and re-scope the work.

## 10. Suggested Review Rhythm

- Update this document at the end of each milestone.
- Mark milestone status explicitly: `not started`, `in progress`, `blocked`, `done`.
- Record major architectural decisions in the same PR that implements them.
- Treat any new feature request as backlog unless it maps to an active milestone.

## 11. Current Status Snapshot

Milestone status on 2026-04-03:

| Milestone | Status |
|---|---|
| M0 Baseline Hardening | In progress |
| M1 API Contract and Service Skeleton | In progress |
| M2 Async Job Execution | In progress |
| M3 Observability and Operational Safety | In progress |
| M4 Delivery Baseline | In progress |
| M5 stock Integration | In progress |
| M6 Advanced Iteration | Backlog |

This is intentional.
The current repo already proves research value.
The next phase is engineering discipline, not feature sprawl.