# TradingAgents Operations, Autoscaling, and Alerting

Last updated: 2026-04-04

## 1. Purpose

This document turns the existing queue telemetry into an actionable worker autoscaling and alerting baseline.

The service itself does not spawn or terminate external worker replicas. Instead, it now exposes:

- queue depth, oldest-ready age, dead-letter depth, and claim latency through `/metrics` and `/metrics/prometheus`
- a machine-readable advisory view at `GET /operations/advisory`
- operational dead-letter tooling for single delete, batch retry, and detailed inspection

## 2. Autoscaling Signals

The autoscaling advisory uses these queue telemetry fields:

- `ready_depth`
- `inflight_depth`
- `oldest_ready_age_seconds`
- `claim_latency_ms.p95_ms`
- `dead_letter_depth`

The current recommendation is exposed as:

- JSON: `operational_advisory.worker_autoscaling.recommended_workers`
- Prometheus: `tradingagents_autoscaling_recommended_workers`

Reason codes are also exposed so operators can tell why the recommendation changed:

- `queue_backlog`
- `oldest_ready_age_high`
- `claim_latency_high`
- `dead_letter_present`

## 3. Default Policy

The default policy is conservative and meant to be tuned per deployment:

- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MIN_WORKERS=1`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MAX_WORKERS=16`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_TARGET_QUEUE_DEPTH_PER_WORKER=4`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_SCALE_OUT_READY_AGE_SECONDS=15`
- `TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_SCALE_OUT_CLAIM_LATENCY_MS=1000`

Interpretation:

- backlog depth drives the base worker recommendation
- high oldest-ready age adds pressure to scale out faster
- high claim latency adds pressure to scale out faster
- dead-letter depth does not directly increase worker count, but it raises alert pressure

## 4. Alert Strategy

The service also derives operator-facing alert states from queue telemetry.

Default thresholds:

- `TRADINGAGENTS_SERVICE_WORKER_ALERT_READY_AGE_SECONDS=60`
- `TRADINGAGENTS_SERVICE_WORKER_ALERT_CLAIM_LATENCY_MS=5000`
- `TRADINGAGENTS_SERVICE_WORKER_ALERT_DEAD_LETTER_DEPTH=1`

Current alert codes:

- `queue_oldest_ready_age_high`
- `queue_claim_latency_high`
- `dead_letter_depth_high`
- `worker_capacity_saturated`

Prometheus exposes them as:

- `tradingagents_alert_state{code="...",severity="..."}`

## 5. Operational Endpoints

These endpoints support day-2 operations when Redis dispatch is enabled:

- `GET /operations/advisory`
- `GET /jobs/{job_id}/inspection`
- `GET /jobs/dead-letter`
- `GET /jobs/dead-letter/{job_id}`
- `POST /jobs/dead-letter/{job_id}/retry`
- `POST /jobs/dead-letter/retry`
- `DELETE /jobs/dead-letter/{job_id}`

Destructive or administrative endpoints should remain protected with `TRADINGAGENTS_SERVICE_ADMIN_TOKEN`.

## 6. Deployment Assets

This repo includes sample operational assets:

- `ops/prometheus/tradingagents_alert_rules.yml`
- `ops/keda/tradingagents_worker_scaledobject.yaml`

Use them as a starting point, not as a production-ready final answer. Thresholds must be tuned to the actual runtime behavior of your models, providers, and worker hardware.