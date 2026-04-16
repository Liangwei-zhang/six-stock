# TradingAgents stock Integration Contract

Last updated: 2026-04-09

## 1. Purpose

This document defines the recommended integration contract between the stock platform and the TradingAgents service.

The goal is to make TradingAgents a deep-path analysis service, not a blocking dependency for the stock fast path.

For stock-side module design, rollout order, persistence rules, and failure policy, see `docs/STOCK_INTEGRATION_DESIGN.md`.
For the current stock-readiness validation status, blockers, and release guidance, see `docs/STOCK_QA_CHECKLIST.md`.
For the final stock production signoff checklist, see `docs/STOCK_LIVE_GO_LIVE_CHECKLIST.md`.

## 2. Integration Rules

- stock must treat TradingAgents as an asynchronous downstream service.
- stock scanner and live execution paths must not wait for synchronous deep analysis.
- stock should use its own stable `request_id` and pass it through to TradingAgents.
- stock should persist both the TradingAgents `job_id` and its own `request_id` mapping.
- stock should not call management endpoints such as delete or prune during normal product flows.

## 3. Primary API Flow

Recommended request flow:

1. stock decides a symbol needs deep analysis.
2. stock creates a stable `request_id`.
3. stock submits `POST /jobs`.
4. stock stores `request_id`, `job_id`, submission time, and trigger context.
5. stock either receives a terminal webhook push, opens `GET /jobs/events?request_id={request_id}` for operator-facing live progress, or polls `GET /jobs/by-request/{request_id}/stock-result` until a terminal state is returned.
6. stock persists the structured analysis result for UI, notifications, and audit.

Recommended polling behavior:

- Start at 2-5 second intervals.
- Back off gradually for long-running jobs.
- Stop polling after a stock-side timeout budget and mark the request as delayed, not failed, unless TradingAgents returns a terminal error.
- Keep polling available even when webhook push is enabled so stock can reconcile missed deliveries or receiver downtime.

Optional live progress behavior:

- For operator consoles, open `GET /jobs/events?request_id=<request_id>` as an SSE stream.
- The stream emits `snapshot` events containing `health`, `metrics`, and filtered `jobs` payloads.
- When scoped to a single `request_id`, the stream closes automatically after the job reaches a terminal state.
- SSE is for live UX only; stock should still persist terminal state via polling or webhook reconciliation.

## 4. Submit Contract

Endpoint:

- `POST /jobs`

Headers:

- `Content-Type: application/json`

Payload:

```json
{
  "request_id": "stock-deep-2026-04-03-nvda-001",
  "ticker": "NVDA",
  "analysis_date": "2026-04-03",
  "selected_analysts": ["market", "social", "news", "fundamentals"],
  "debug": false,
  "config_overrides": {
    "llm_provider": "openai",
    "deep_think_llm": "gpt-5.4",
    "quick_think_llm": "gpt-5.4-mini"
  }
}
```

Expected response:

```json
{
  "job_id": "8f6c2...",
  "request_id": "stock-deep-2026-04-03-nvda-001",
  "status": "queued",
  "ticker": "NVDA",
  "analysis_date": "2026-04-03",
  "selected_analysts": ["market", "social", "news", "fundamentals"],
  "attempt_count": 0,
  "created_at": "2026-04-03T10:15:00+00:00",
  "started_at": null,
  "finished_at": null,
  "duration_ms": null,
  "error": null
}
```

Analyst catalog discovery:

- `GET /analysis/analysts`
- Use this to populate stock-side operator controls instead of hardcoding the supported analyst set or default order.

## 5. Result Retrieval Contract

Preferred endpoint for stock-facing persistence and display:

- `GET /jobs/by-request/{request_id}/stock-result`

Compact mode for large downstream payload budgets:

- `GET /jobs/by-request/{request_id}/stock-result?include_full_result_payload=false`

Raw endpoint:

- `GET /jobs/by-request/{request_id}/result`
- `GET /jobs/by-request/{request_id}/trace`
- `GET /jobs/by-request/{request_id}/report`

Report retrieval modes:

- Browser or webview usage: open `report_uri` directly for the rendered HTML reading view.
- Programmatic markdown retrieval: call `GET /jobs/by-request/{request_id}/report?format=markdown`.
- Explicit rendered view: call `GET /jobs/by-request/{request_id}/report?format=html`.
- When `TRADINGAGENTS_SERVICE_REPORT_TRANSLATION_ENABLED=true`, append `?lang=zh` to the same `report_uri` to read the auto-generated Simplified Chinese variant, or combine it with `format=markdown` for raw markdown.
- For an existing standalone markdown file already present under `runtime_reports/` such as `<ticker>-stock-report.md`, stock can temporarily open `GET /reports/runtime/{report_name}` for the rendered HTML view or add `?format=markdown` for the cleaned markdown body.

Status handling:

- `202`: job is still `queued` or `running`
- `200`: job `succeeded`
- `409`: job reached a terminal non-success state such as `failed` or `canceled`
- `404`: unknown `request_id`

Terminal success payload fields stock should persist:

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
- full raw structured JSON

The stock projection endpoint already flattens the most useful fields into a persistence/UI-friendly shape:

- `tradingagents_status`
- `final_action`
- `decision_summary`
- per-domain summary fields
- `trace_uri`
- `report_uri`
- `result_uri`
- `error_code` / `error_message`
- `result_payload`

When stock does not want to transport the nested full payload on every poll, call `stock-result?include_full_result_payload=false` and dereference `trace_uri`, `report_uri`, or `result_uri` only on demand. `trace_uri` is request-scoped and can be polled before completion for debugging or operator audit trails. The canonical report artifact remains English and lives behind `report_uri`; when automatic report translation is enabled, stock management screens can open the same endpoint with `?lang=zh` if operators prefer Simplified Chinese.

## 6. Webhook Push Mode

TradingAgents can also push terminal async job results to a single stock-controlled receiver.

Configuration:

- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_TIMEOUT_SECONDS`
- `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN`

Behavior:

- Delivery is service-level, not per request. Every terminal async job posts to the same configured URL.
- Delivery is best-effort and non-blocking. TradingAgents still treats the job as terminal even if the webhook receiver times out or returns an error.
- The webhook is emitted for `succeeded`, `failed`, and `canceled` jobs.
- Stock should treat webhook delivery as an optimization, not the only source of truth.

Headers:

- `Content-Type: application/json`
- `X-TradingAgents-Event: job_terminal`
- `Authorization: Bearer <token>` when `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN` is configured

Payload shape:

```json
{
  "event": "job_terminal",
  "delivered_at": "2026-04-04T10:15:07+00:00",
  "projection": {
    "request_id": "stock-deep-2026-04-03-nvda-001",
    "job_id": "8f6c2...",
    "ticker": "NVDA",
    "analysis_date": "2026-04-03",
    "tradingagents_status": "succeeded",
    "final_action": "BUY",
    "decision_summary": "Analysts aligned on improving momentum and sentiment.",
    "trace_uri": "/jobs/by-request/stock-deep-2026-04-03-nvda-001/trace",
    "report_uri": "/jobs/by-request/stock-deep-2026-04-03-nvda-001/report",
    "result_uri": "/jobs/by-request/stock-deep-2026-04-03-nvda-001/result",
    "error_code": null,
    "error_message": null,
    "result_payload": null
  }
}
```

Receiver expectations:

- Deduplicate by `request_id` or `job_id`; webhook delivery should be treated as at-least-once from stock's perspective.
- Persist the compact payload for audit, then use `trace_uri`, `report_uri`, or `result_uri` when stock needs the complete body.
- For operator-facing management pages, open `report_uri` directly so the browser gets the rendered HTML report view.
- For operator-facing Simplified Chinese views, open `report_uri?lang=zh` when the translation feature is enabled.
- For operator-facing execution audits or support triage, fetch `trace_uri` to inspect lifecycle, tool, and model events for that request.
- Only use `GET /reports/runtime/{report_name}` as a compatibility bridge for pre-existing manual markdown files; new integrations should continue to treat `report_uri` as the canonical reference.
- If webhook processing fails internally, keep the record recoverable via polling.

Reference assets in this repo:

- `integration/stock/TradingAgentsWebhookReceiver.ts`
- `integration/stock/tradingagents_analysis_records.postgres.sql`

## 7. Trigger Strategy

Recommended stock-side triggers for deep analysis:

- Scanner candidate crosses a confidence threshold.
- Manual analyst request from internal UI.
- Position already exists and a major event or news shock occurs.
- Pre-market or post-market scheduled review for watchlist symbols.

Triggers stock should avoid in the fast path:

- Every tick or candle update.
- Any event that would block order routing.
- Any flow that cannot tolerate delayed or missing AI results.

## 8. Persistence Model In stock

stock should persist a record with at least:

- `request_id`
- `job_id`
- `ticker`
- `trigger_type`
- `trigger_context`
- `submitted_at`
- `last_polled_at`
- `last_webhook_received_at`
- `tradingagents_status`
- `final_action`
- `result_payload`
- `error_code`
- `error_message`

This allows stock to resume polling, render history, and audit AI decisions even if either service restarts.

A ready-to-adapt PostgreSQL schema is included at `integration/stock/tradingagents_analysis_records.postgres.sql`.

The schema now includes `last_webhook_received_at` so stock can reconcile duplicate or delayed terminal pushes independently from polling timestamps.

## 9. UI And Notification Mapping

Recommended UI surfaces:

- Candidate detail panel with `final_action` and summary sections.
- Position detail page with latest TradingAgents analysis and timestamp.
- Internal notification card when a job transitions to `succeeded` or `failed`.

A sample TypeScript adapter that consumes the stock projection endpoint is included at `integration/stock/TradingAgentsClient.ts`. If stock adopts webhook push, add a small authenticated receiver that persists the same projection contract and falls back to polling when reconciliation is needed.

Recommended notification fields:

- ticker
- final action
- one-line decision summary
- completion time
- request identifier

## 10. Fallback Behavior

stock must remain operational when TradingAgents is unavailable.

Recommended fallback policy:

- If TradingAgents submit fails, record the failure and continue stock primary workflows.
- If webhook delivery is enabled but no terminal webhook arrives in time, fall back to polling by `request_id`.
- If a job remains non-terminal past the stock polling timeout, mark it delayed and continue.
- If TradingAgents returns `failed`, surface that state in internal tooling, but do not break scanner or order logic.
- Only use AI output as blocking logic after measured reliability and explicit business approval.

## 11. Management Endpoints

The following endpoints are for operational tooling, not for stock product flows:

- `DELETE /jobs/{job_id}`
- `DELETE /jobs/by-request/{request_id}`
- `POST /jobs/prune`

If `TRADINGAGENTS_SERVICE_ADMIN_TOKEN` is configured, these endpoints require `X-TradingAgents-Admin-Token`.

stock should not depend on these endpoints in its normal runtime path.

## 12. Suggested Next Integration Steps

1. Copy `integration/stock/TradingAgentsClient.ts` into stock and align it with stock's HTTP client and logging conventions.
2. Copy `integration/stock/TradingAgentsWebhookReceiver.ts` into stock and wire it into an authenticated internal route.
3. Apply or adapt `integration/stock/tradingagents_analysis_records.postgres.sql` to stock's database layer.
4. Add an internal UI view that renders the stock projection fields directly.
5. Add retry, reconciliation, and delayed-job handling in the stock polling worker.