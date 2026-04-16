# TradingAgents stock Integration Design

Last updated: 2026-04-03

## 1. Purpose

This document is the stock-side implementation design for integrating TradingAgents.

The contract in `docs/STOCK_INTEGRATION_CONTRACT.md` defines the HTTP and payload shapes.
This document defines how stock should structure its own components, data flow, failure handling, and rollout sequence so the integration can be implemented without blocking stock's fast path.

## 2. Scope

This design covers:

- how stock should submit deep-analysis requests to TradingAgents
- how stock should persist job state and terminal results
- how stock should reconcile webhook delivery with polling
- how stock should surface results into UI and notifications
- how stock should keep primary scanner and execution paths isolated from TradingAgents failures

This design does not cover:

- using TradingAgents as a synchronous dependency in stock hot paths
- using TradingAgents output as a hard execution gate in the first integration phase
- TradingAgents admin endpoints for normal stock runtime flows

## 3. Design Principles

- TradingAgents is a deep-path downstream service, not part of stock's fast path.
- stock owns business intent, trigger context, and `request_id` generation.
- TradingAgents owns AI execution and returns structured results.
- stock must treat webhook delivery as best-effort and at-least-once.
- polling remains the reconciliation path even after webhook mode is enabled.
- downstream status from TradingAgents must be stored exactly as returned; stock-specific delayed or stale states should be modeled separately.

## 4. Recommended Rollout

### Phase 1: Polling-first baseline

Build:

- TradingAgents gateway client in stock
- analysis record persistence
- async submit path
- polling worker
- UI read model and internal notifications

Target outcome:

- stock can submit requests, persist accepted jobs, reconcile terminal results, and remain fully operational if TradingAgents is slow or unavailable

### Phase 2: Webhook acceleration with polling fallback

Build:

- authenticated TradingAgents webhook receiver
- webhook dedupe and upsert logic
- shared projection mapper used by both poller and webhook path

Target outcome:

- most terminal results arrive by webhook first, while polling remains active for recovery and reconciliation

### Phase 3: Productized consumption

Build:

- richer internal views
- delayed-job dashboards
- optional downstream scoring or ranking features that consume TradingAgents summaries

Target outcome:

- stock teams can use TradingAgents output as context and explanation without coupling primary workflows to AI completion timing

## 5. Architecture Overview

```mermaid
flowchart LR
    A[Scanner / Manual UI / Schedulers] --> B[TradingAgents Orchestrator]
    B --> C[TradingAgents Gateway]
    C --> D[TradingAgents Service]

    B --> E[tradingagents_analysis_records]
    F[Polling Worker] --> C
    F --> E

    G[Webhook Receiver] --> E
    D --> G

    E --> H[stock UI Projections]
    E --> I[Internal Notifications]
    E --> J[Ops / Audit Views]
```

## 6. Recommended stock-side Components

| Component | Responsibility | Notes |
|---|---|---|
| TradingAgentsOrchestrator | Owns submit decision, request construction, idempotency policy, and persistence orchestration | This is the business entrypoint from scanner, manual UI, or schedulers |
| TradingAgentsGateway | Wraps `POST /jobs` and `GET /jobs/by-request/{request_id}/stock-result` | Keep it thin; no business rules here |
| TradingAgentsAnalysisRepository | Reads and writes `tradingagents_analysis_records` | Shared by submit path, poller, and webhook receiver |
| TradingAgentsPollingWorker | Reconciles non-terminal rows by request ID | Must use backoff and stop on terminal state |
| TradingAgentsWebhookController | Accepts terminal webhook deliveries | Must validate auth, dedupe, and return quickly |
| TradingAgentsProjectionMapper | Maps TradingAgents projection into stock persistence and read models | Reuse from both poller and webhook path |
| TradingAgentsNotificationPublisher | Emits stock-internal notifications when a request becomes terminal | Emit only on meaningful state transition |
| TradingAgentsOpsReadModel | Optional internal tooling for delayed jobs and failure review | Useful after phase 1, not required to start |

Recommended naming is illustrative only. stock should adapt the component names to its own conventions.

## 7. Canonical Persistence Model In stock

The provided base table is `integration/stock/tradingagents_analysis_records.postgres.sql`.

The record should represent one accepted TradingAgents request keyed by `request_id`.

Use these rules:

- `request_id` is the stock-owned primary business key.
- `job_id` is the downstream correlation key returned by TradingAgents.
- `tradingagents_status` stores only downstream values: `queued`, `running`, `succeeded`, `failed`, `canceled`.
- If stock needs extra states such as delayed, stale, or reconciliation_failed, store them in separate columns or a derived view. Do not overload `tradingagents_status`.
- `result_payload` stores the full flattened stock projection payload or its raw `result_payload`, depending on stock storage preferences.

Important constraint:

- the provided schema assumes the row is inserted after `POST /jobs` succeeds and returns a `job_id`

If stock also wants to audit submit failures before a job is accepted, use one of these patterns:

1. Record submit failures in stock's existing integration error log or outbox table.
2. Extend the stock schema with a pre-accept request table where `job_id` is nullable.

The simplest recommended baseline is:

- insert into `tradingagents_analysis_records` only after TradingAgents accepts the job
- log pre-accept submit failures in stock's normal integration-error channel

## 8. Request ID Strategy

stock should generate the `request_id` and keep it stable for retries of the same business intent.

Recommended format:

`<source>:<trigger-type>:<business-key>:<analysis-date>:<run-id>`

Examples:

- `scanner:candidate:nvda:2026-04-03:scanner-run-1842`
- `manual:analyst-review:tsla:2026-04-03:user-9981`
- `position:event-review:aapl:2026-04-03:earnings-gap-01`

Rules:

- reuse the same `request_id` only when stock means the exact same logical request
- generate a new `request_id` when the trigger context is materially different
- do not use only ticker and date as the key, because multiple trigger types may legitimately request separate analyses for the same symbol on the same day

## 9. Submit Flow

### Submit Sequence

```mermaid
sequenceDiagram
    participant T as stock Trigger
    participant O as TradingAgentsOrchestrator
    participant G as TradingAgentsGateway
    participant S as TradingAgents Service
    participant R as stock Repository

    T->>O: submit deep-analysis request
    O->>G: POST /jobs
    G->>S: HTTP submit
    S-->>G: 202 Accepted + job payload
    G-->>O: job payload
    O->>R: insert or upsert accepted request
    O-->>T: accepted for async processing
```

### Submit Rules

- stock must never call TradingAgents synchronous `/analyze` from scanner, order, or other latency-sensitive paths.
- after a successful `POST /jobs`, stock should immediately persist:
  - `request_id`
  - `job_id`
  - `ticker`
  - `analysis_date`
  - `trigger_type`
  - `trigger_context`
  - `submitted_at`
  - initial `tradingagents_status`
- if stock already has a row for the same `request_id`, it should not resubmit blindly; treat it as an idempotent fetch unless the business intentionally wants a new request.
- if `POST /jobs` fails, stock should record the failure and continue its primary workflow without waiting for manual intervention.

## 10. Polling and Reconciliation Design

The polling worker is the minimum viable reconciliation path and must exist even after webhook mode is enabled.

### Which rows to poll

Poll records where:

- `tradingagents_status` is `queued` or `running`
- the row is still within stock's reconciliation window

Recommended baseline window:

- active polling for up to 30 minutes after submission
- slower background reconciliation after that if stock wants stronger eventual consistency

### Recommended polling cadence

- first minute: every 5 seconds
- minutes 2 through 10: every 30 seconds
- after 10 minutes: every 2 minutes until stock's timeout budget is reached

This should be implemented as backoff logic in the polling worker, not in request handlers.

### Polling behavior by HTTP status

- `202`: keep the row non-terminal and update `last_polled_at`
- `200`: persist terminal success payload and stop polling
- `409`: persist terminal failure or canceled payload and stop polling
- `404`: treat as an anomaly, not normal business behavior, if the job was previously accepted by TradingAgents

Recommended `404` handling after successful submit:

- if it happens immediately after submit, retry because it may be a short-lived propagation race
- if it persists, flag the row for operational review but do not delete the stock record

### Poller write rules

- update `last_polled_at` on every poll attempt
- write terminal fields only when the TradingAgents response is terminal
- once stock has a terminal row, polling should stop for that request unless a manual reconciliation path is invoked

## 11. Webhook Receiver Design

Webhook mode should be implemented as an accelerator, not a replacement for polling.

### Recommended route shape

Use an internal-only route in stock, for example:

- `POST /internal/integrations/tradingagents/job-terminal`

### Receiver responsibilities

- validate `X-TradingAgents-Event: job_terminal`
- validate bearer token if configured
- parse the payload into the stock-side projection model
- dedupe stale deliveries using `last_webhook_received_at`
- upsert the same persistence record used by the polling worker
- return quickly without expensive synchronous downstream work

### Webhook handling sequence

```mermaid
sequenceDiagram
    participant S as TradingAgents Service
    participant W as stock Webhook Receiver
    participant R as stock Repository
    participant N as Notification Publisher

    S->>W: POST terminal event
    W->>W: validate auth and payload
    W->>R: upsert by request_id
    W->>N: emit internal event if state changed
    W-->>S: 202 Accepted
```

### Webhook write rules

- if no record exists yet for the `request_id`, stock may either insert it or place the payload into a review queue, depending on stock's consistency preferences
- if a record exists and `last_webhook_received_at` is older than the incoming event, apply the new payload
- if the webhook is a duplicate or older than the stored delivery timestamp, acknowledge and ignore it
- webhook delivery should never block on downstream UI or notification work; publish an internal event or enqueue follow-up work instead

## 12. Polling and Webhook Conflict Resolution

Polling and webhook paths must write into the same canonical record.

Use these rules:

- `request_id` is the canonical row key
- `job_id` must remain stable for a given `request_id`; if stock sees a different `job_id` for the same `request_id`, treat it as an integration anomaly
- if the local row is non-terminal, either polling or webhook may move it to terminal
- if the local row is already terminal and a newer webhook arrives, stock may refresh the row only when the webhook is newer or carries more complete terminal fields
- webhook should win over polling when both provide terminal data and webhook carries a newer delivery timestamp

Operationally, this means:

- polling ensures eventual consistency
- webhook reduces latency
- both paths remain safe because they converge on the same row and use explicit dedupe rules

## 13. UI and Notification Design

stock should not expose raw TradingAgents payloads directly as the only user-facing representation.

Recommended projection fields for UI cards and notifications:

- ticker
- final action
- one-line decision summary
- completion time
- trigger type
- current TradingAgents status
- error code and message for failed or canceled jobs

Recommended surfaces:

- candidate detail panel for scanner-originated requests
- position detail view for event-triggered refreshes
- internal notification card when an analysis becomes terminal
- operations view for delayed or failed requests

Notification emission rule:

- emit only when the row transitions from non-terminal to terminal, or when a terminal payload changes meaningfully

## 14. Failure Handling Policy

| Situation | stock action | Notes |
|---|---|---|
| `POST /jobs` times out or fails | record integration failure, do not block primary flow | stock should remain fully operational |
| polling returns `202` for a long time | keep backoff polling, then mark stock-side delayed state if needed | do not mutate `tradingagents_status` to a non-contract value |
| polling returns `409` | persist terminal failed or canceled state | this is a valid downstream terminal response |
| webhook auth fails | reject request and rely on polling | stock should log the failure |
| webhook is duplicated | acknowledge and ignore stale delivery | dedupe by timestamp and request ID |
| accepted request later returns persistent `404` | flag anomaly and keep local audit row | should be rare and operationally visible |
| TradingAgents is fully unavailable | stock continues without deep analysis | AI must not break fast-path workflows |

## 15. Security and Environment Requirements

Recommended production posture:

- stock calls TradingAgents over a private internal network or trusted gateway
- the TradingAgents webhook target is an internal stock route, not a public endpoint unless stock already protects it with gateway policy
- set `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN` and validate it in stock
- do not use TradingAgents admin endpoints in stock runtime flows
- keep TradingAgents delete, prune, and dead-letter operations inside operator tooling only

Recommended timeout posture:

- submit requests: short client timeout, because `POST /jobs` should be fast
- polling requests: short timeout and retry on the next cycle
- webhook handler: acknowledge quickly and shift heavier work into repository upsert plus async internal eventing

## 16. Recommended Implementation Order In stock

1. Add the TradingAgents gateway client using `integration/stock/TradingAgentsClient.ts` as the starting point.
2. Apply or adapt `integration/stock/tradingagents_analysis_records.postgres.sql`.
3. Implement `TradingAgentsOrchestrator` to submit accepted requests and persist rows.
4. Implement the polling worker and backoff schedule.
5. Add UI and internal notification projection from the persisted record.
6. Add the authenticated webhook receiver using `integration/stock/TradingAgentsWebhookReceiver.ts`.
7. Add delayed-job and anomaly monitoring views.

## 17. Acceptance Criteria

The stock integration can be considered ready when all of the following are true:

- stock can submit TradingAgents jobs without blocking scanner or execution paths
- accepted requests are persisted with `request_id` and `job_id`
- polling can reconcile terminal success, failure, and canceled states
- webhook delivery can update the same row idempotently
- duplicate webhook deliveries do not create duplicate business records
- a missed webhook is eventually recovered by polling
- TradingAgents downtime does not break stock primary workflows
- stock UI can render the flattened decision summary without parsing prompt-shaped text

## 18. Reference Files

- `docs/STOCK_INTEGRATION_CONTRACT.md`
- `integration/stock/TradingAgentsClient.ts`
- `integration/stock/TradingAgentsWebhookReceiver.ts`
- `integration/stock/tradingagents_analysis_records.postgres.sql`

The contract document should remain the source of truth for wire format.
This design document should remain the source of truth for stock-side structure, rollout, and failure policy.