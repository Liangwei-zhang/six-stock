# TradingAgents stock Live Go-Live Checklist

Last validated: 2026-04-04

## 1. Purpose

This document is the final pre-production signoff checklist for using TradingAgents in `live` mode from the stock platform.

Use it after the contract in `docs/STOCK_INTEGRATION_CONTRACT.md` is implemented and after the readiness checks in `docs/STOCK_QA_CHECKLIST.md` are green.

This checklist is intentionally stricter than the QA checklist.

- the QA checklist answers whether stock integration work can proceed safely
- this document answers whether stock can sign off a real production cutover

## 2. Current Decision

Current go-live decision for this machine:

- `NO-GO` for stock live production cutover

Current reasons:

- no live provider credentials are configured in the current environment
- no stock-facing live success path has been archived on this machine
- webhook and admin protection settings are not configured in the current environment
- the sample compose and autoscaling assets are a baseline, not a production-frozen deployment answer

What is already good enough:

- stock mock integration work can continue
- contract-aligned polling and webhook integration can continue
- automated unit-test baseline is currently green

## 3. Current Machine Snapshot

The following live prerequisites were checked directly in the current shell environment.

| Variable | Current state | Go-live meaning |
|---|---|---|
| `OPENAI_API_KEY` | `UNSET` | no verified OpenAI live execution path |
| `GOOGLE_API_KEY` | `UNSET` | no verified Gemini live execution path |
| `ANTHROPIC_API_KEY` | `UNSET` | no verified Claude live execution path |
| `XAI_API_KEY` | `UNSET` | no verified Grok live execution path |
| `OPENROUTER_API_KEY` | `UNSET` | no verified OpenRouter live execution path |
| `ALPHA_VANTAGE_API_KEY` | `UNSET` | required if the chosen data-vendor chain depends on Alpha Vantage |
| `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL` | `UNSET` | stock cannot receive terminal push delivery from this environment |
| `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN` | `UNSET` | webhook receiver auth is not configured |
| `TRADINGAGENTS_SERVICE_ADMIN_TOKEN` | `UNSET` | destructive and admin endpoints are not protected by a configured token |

Relevant repo baseline facts:

- `.env.example` defaults to `TRADINGAGENTS_SERVICE_EXECUTION_MODE=live`
- `.env.example` exposes only example values; it does not satisfy production readiness by itself
- `docker-compose.yml` is a working queue baseline using Redis plus a separate worker, but it is still a sample profile
- `docs/OPERATIONS_AUTOSCALING.md` explicitly says the bundled autoscaling and alert thresholds are a starting point, not a production-ready final answer

## 4. Final Go-Live Checklist

Use these eight workstreams as the final go or no-go gate before stock production enablement.

### A. Configure real credentials

- [ ] Configure at least one real provider key in the target environment.
- [ ] Configure required market-data credentials such as `ALPHA_VANTAGE_API_KEY` when the selected data-vendor chain depends on them.
- [ ] Choose the exact provider and model pair that stock production traffic will use.
- [ ] Confirm provider quota, rate limits, timeout expectations, and account ownership.
- [ ] Freeze first-wave provider and model values for rollout.

Current blocker:

- all live provider and data-vendor credentials are still unset on this machine

Signoff evidence:

- sanitized target-environment credential snapshot
- finalized provider and model selection record

### B. Run one real live success path

- [ ] Start TradingAgents in `TRADINGAGENTS_SERVICE_EXECUTION_MODE=live` using the intended deployment topology.
- [ ] Submit one stock-like request through `POST /jobs`.
- [ ] Confirm `GET /jobs/by-request/{request_id}/stock-result` reaches terminal `200` success.
- [ ] Archive the terminal success projection for future regression comparison.
- [ ] Confirm returned `llm_provider`, `deep_model`, and `quick_model` match the intended production configuration.

Current blocker:

- no real provider-backed live success path has been executed in this environment

Signoff evidence:

- archived submit payload and terminal success projection for the same `request_id`

### C. Verify real webhook delivery

- [ ] Point `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL` at a real stock-owned receiver.
- [ ] Configure `TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN` and validate bearer-token enforcement end to end.
- [ ] Confirm the stock receiver validates `X-TradingAgents-Event: job_terminal`.
- [ ] Confirm duplicate webhook deliveries do not create duplicate stock records.
- [ ] Confirm polling fallback can recover when webhook delivery is delayed or dropped.

Current blocker:

- webhook contract has only been validated in mock mode against a local capture endpoint

Signoff evidence:

- captured live webhook request showing auth header, event header, and projection payload
- proof of duplicate-delivery dedupe and polling recovery

### D. Verify stock persistence closure

- [ ] Confirm stock persists accepted jobs with both `request_id` and `job_id`.
- [ ] Confirm stock stores terminal projections from both polling and webhook paths.
- [ ] Confirm stock stores terminal failures with `error_code` and `error_message`.
- [ ] Confirm duplicate webhook deliveries upsert instead of duplicating records.
- [ ] Confirm delayed-job and anomalous `404` reconciliation behavior is explicitly handled.

Current blocker:

- this cannot be fully proven from the TradingAgents repo alone because it depends on the real stock repository and runtime environment

Signoff evidence:

- stock persistence record or query for the same `request_id` across accept, update, and terminal stages

### E. Freeze production topology

- [ ] Decide whether the first rollout uses `local`, `sqlite`, or `redis` dispatch.
- [ ] If using Redis, finalize queue URL, queue name, visibility timeout, and delivery-attempt budget.
- [ ] Finalize worker count, timeout, retry budget, retention, and poll interval values.
- [ ] Validate the chosen topology under expected concurrency in staging.
- [ ] Confirm deployment manifests are finalized rather than copied unchanged from sample compose assets.

Current blocker:

- the repo ships a working Redis plus worker baseline, but not a production-frozen topology decision

Signoff evidence:

- deployment manifest or operations repo config committed for the target environment

### F. Complete operations and alert signoff

- [ ] Confirm Prometheus or equivalent scrapes `/metrics/prometheus` in the target environment.
- [ ] Confirm operators can access and interpret `/operations/advisory`.
- [ ] Confirm queue age, claim latency, dead-letter depth, and capacity saturation alerts are deployed.
- [ ] Rehearse dead-letter inspection, retry, and delete flows before production traffic.
- [ ] Record on-call ownership and operator runbook links.

Current blocker:

- sample alert thresholds and ops assets exist, but production routing and operator handoff are not validated here

Signoff evidence:

- dashboard screenshots, alert firing proof, and operator runbook references

### G. Complete security configuration

- [ ] Configure `TRADINGAGENTS_SERVICE_ADMIN_TOKEN` in the target environment.
- [ ] Ensure admin and destructive endpoints are additionally protected by private networking or reverse-proxy auth.
- [ ] Confirm webhook endpoint exposure matches stock security policy.
- [ ] Freeze webhook URL, webhook auth, admin auth, retry, and timeout settings.
- [ ] Record rollback steps for disabling `live` mode or draining queue-backed jobs.

Current blocker:

- admin token, webhook URL, and webhook auth token are all unset in the current environment

Signoff evidence:

- sanitized security configuration snapshot and rollback procedure

### H. Run one staging dry run

- [ ] Run one staging end-to-end test using real provider credentials.
- [ ] Include success, failure, retry, and delayed-job scenarios in the dry run.
- [ ] Confirm stock UI renders real provider-backed terminal projections correctly.
- [ ] Confirm operators can correlate the TradingAgents job with the stock `request_id` from the management console.
- [ ] Assign go-live owner, rollback owner, and post-deploy review window.

Current blocker:

- no archived staging dry run currently exists for a real provider-backed stock workflow

Signoff evidence:

- dry-run log, screenshots, and owner list for the staged rollout exercise

## 5. Go or No-Go Rules

### Go only if all of these are true

- at least one real provider-backed `live` success path is archived
- stock receiver and persistence logic are validated in the real stock environment
- webhook plus polling reconciliation behavior is validated end to end
- runtime topology and alerting values are signed off
- rollback steps are documented and tested

### No-go if any of these remain true

- no real provider credentials in the target runtime
- no archived real `live` success payload
- stock receiver or persistence path is only mock-tested
- alerting and dead-letter operations are not assigned to operators
- admin or webhook auth remains unset in the production environment

## 6. Minimum Signoff Artifact Set

Before granting production approval, archive at least the following:

1. sanitized target-environment config snapshot
2. one successful live submit and terminal projection pair
3. one successful live webhook capture to stock
4. one stock persistence record proving the same `request_id` was stored correctly
5. one failure-path example showing machine-readable `error_code` and stock-safe handling
6. monitoring evidence for metrics, advisory, and alert rules
7. canary rollout and rollback notes

## 7. Recommended Execution Order

Use this order to close the remaining gaps efficiently:

1. configure one real provider credential and run a live success path in staging
2. point webhook delivery at a real stock receiver and validate auth plus terminal persistence
3. verify stock dedupe, delayed-job handling, and polling fallback against live traffic
4. freeze deployment, timeout, retry, webhook, admin-token, and alert settings
5. perform a small live canary rollout with rollback ready

## 8. Final Signoff Statement

TradingAgents should be considered ready for stock live production only when all required checklist items are complete and backed by archived evidence.

Until then:

- `mock` mode is acceptable for integration and operator rehearsal
- `live` mode is not yet approved as a stock production cutover baseline

## 9. Related Documents

- `docs/STOCK_QA_CHECKLIST.md`
- `docs/STOCK_INTEGRATION_CONTRACT.md`
- `docs/STOCK_INTEGRATION_DESIGN.md`
- `docs/OPERATIONS_AUTOSCALING.md`