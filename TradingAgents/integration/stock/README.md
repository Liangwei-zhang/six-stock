# stock Integration Assets

This directory contains implementation-ready assets for integrating stock with the TradingAgents service.

- `TradingAgentsClient.ts`: a fetch-based TypeScript adapter for `POST /jobs` and `GET /jobs/by-request/{request_id}/stock-result`.
- `TradingAgentsWebhookReceiver.ts`: a framework-agnostic webhook helper that validates TradingAgents terminal result pushes and maps them into a stock persistence upsert shape.
- `tradingagents_analysis_records.postgres.sql`: a PostgreSQL table definition for persisting TradingAgents job state and structured result payloads inside stock.

These files are intended to be copied into the stock repository and adapted to its existing HTTP client, logging, and persistence layers.

TradingAgents can also push terminal async job results to a stock-owned receiver through the optional service-level result webhook sink. The canonical payload and operating model are documented in `docs/STOCK_INTEGRATION_CONTRACT.md`.

For the full stock-side implementation design, rollout order, and failure-handling model, see `docs/STOCK_INTEGRATION_DESIGN.md`.
For the current stock-readiness QA verdict and remaining blockers, see `docs/STOCK_QA_CHECKLIST.md`.

Typical stock-side flow for webhook mode:

1. Accept the webhook on an internal authenticated route.
2. Pass request headers and parsed JSON body into `handleTradingAgentsWebhook()`.
3. Use `shouldApplyTradingAgentsWebhook()` to ignore stale duplicate deliveries.
4. Upsert the returned payload into `tradingagents_analysis_records` and acknowledge quickly.