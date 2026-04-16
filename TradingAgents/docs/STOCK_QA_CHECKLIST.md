# TradingAgents stock QA Checklist

Last validated: 2026-04-04

## 1. Current Verdict

Current stock-facing release verdict:

- Approved for stock-side integration development in `mock` mode.
- Approved for operator-facing management and triage through the browser management console at `/` and `/admin`.
- Approved for current automated baseline verification.
- Not yet approved as a `live` production release baseline, because a real-provider success path has not been validated on this machine.

Short answer:

- Yes for mock-based integration, downstream development, and internal operator usage.
- Not yet for live production cutover.

## 2. Validation Scope

This pass revalidated both stock contract behavior and the operator experience around the management console.

Validated areas:

- `POST /jobs` acceptance behavior.
- `request_id` idempotency behavior.
- `GET /jobs/by-request/{request_id}/stock-result` projection contract.
- terminal webhook delivery shape for stock receivers.
- browser management console at `/` and `/admin`.
- management console backing data plane: `/health`, `/metrics`, `/operations/advisory`, `/jobs`.
- current automated unittest baseline.

Related documents:

- contract: `docs/STOCK_INTEGRATION_CONTRACT.md`
- design: `docs/STOCK_INTEGRATION_DESIGN.md`
- live go-live checklist: `docs/STOCK_LIVE_GO_LIVE_CHECKLIST.md`
- stock assets: `integration/stock/README.md`

## 3. Validation Environment

- Repository: current local `TradingAgents` workspace state on 2026-04-04.
- Python runtime: local project virtual environment at `./.venv/bin/python`.
- Provider credential state during validation:
  - `OPENAI_API_KEY=UNSET`
  - `GOOGLE_API_KEY=UNSET`
  - `ANTHROPIC_API_KEY=UNSET`
  - `XAI_API_KEY=UNSET`
  - `OPENROUTER_API_KEY=UNSET`
- Automated baseline command:

```bash
./.venv/bin/python -m unittest discover -s tests -v
```

- Automated baseline result:

```text
Ran 87 tests in 7.283s

OK
```

No currently reproduced test-suite regression blocks stock integration work in this pass.

## 4. Validation Matrix

| Check | Result | Evidence | stock or ops impact |
|---|---|---|---|
| Mock health endpoint | PASS | `GET /health` returned `200` with `execution_mode=mock` | stock and operators can positively detect mock environment |
| Mock async submit | PASS | `POST /jobs` returned `202` | stock can use async submit instead of synchronous `/analyze` |
| `request_id` idempotency | PASS | repeated `POST /jobs` for same `request_id` returned the same `job_id` | stock can safely retry submit without duplicating accepted jobs |
| Mock stock projection success | PASS | `GET /jobs/by-request/{request_id}/stock-result` returned `200` with terminal success projection | stock repository, read model, and UI can develop against a stable success payload |
| Mock webhook delivery | PASS | webhook receiver captured auth header, event header, and terminal projection payload | stock webhook receiver contract is implementation-ready |
| Management console HTML | PASS | `/` and `/admin` returned `200` HTML and rendered `Management Console` plus `Recent Jobs` | operators no longer need to work directly from raw JSON-only landing pages |
| Management console data plane | PASS | console backing endpoints returned healthy data and a submitted job appeared in `/jobs` | browser management UI is wired to live service state rather than static placeholders |
| Full unittest baseline | PASS | current suite completed green | no currently reproduced repo-wide regression blocks stock mock integration work |
| Live success path with real credentials | NOT VERIFIED | no provider keys were available in this environment | still required before live production rollout |

## 5. Observed Runtime Results

### Management console smoke

```json
{
  "admin_has_recent_jobs": true,
  "admin_status": 200,
  "execution_mode": "mock",
  "health_status": 200,
  "job_status": "running",
  "jobs_status": 200,
  "jobs_total": 1,
  "metrics_execution_mode": "mock",
  "metrics_status": 200,
  "projection_final_action": "BUY",
  "projection_status": 200,
  "projection_terminal_status": "succeeded",
  "root_has_management_console": true,
  "root_status": 200,
  "submit_status": 202,
  "top_job_request_id": "qa-admin-ui-smoke-1"
}
```

What this means:

- browser operators now land on a real management console instead of a static landing page.
- the console is backed by live service state.
- recent jobs, health, metrics, and projection workflows are usable from the same surface.

### Mock jobs and projection

Validated behavior remains stable:

- mock submit returns `202`
- same `request_id` reuses the same accepted job
- stock projection returns terminal `succeeded`
- `final_action=BUY`
- `result_payload` is populated

### Live mode status

Still not fully validated in this environment.

What is known:

- live startup is healthy when the service boots correctly
- no-credential failure paths are stable and machine-readable

What is still missing:

- one real-provider `live` success path with actual credentials

## 6. UX Assessment

### Improvements now landed

- browser root is now a live management console instead of a mostly static operator page
- `/admin` provides a dedicated management entrypoint
- recent jobs are visible without manually opening JSON endpoints
- operators can inspect job payloads and stock projections from one page
- advisory alerts and autoscaling guidance are surfaced directly in the UI
- optional admin-token flow unlocks dead-letter actions in-browser

### Remaining UX gaps worth addressing next

1. Add pagination and sort controls to `/jobs` so the console can scale past the first 40 records cleanly.
2. Add a lightweight read-only summary endpoint for the console bootstrap to reduce four parallel network calls on every refresh.
3. Add non-destructive confirmation and toast patterns for cancel, retry, and delete actions.
4. Add live charts or short history for queue depth and failure counts, because snapshots alone are weak for trend reading.
5. Replace sessionStorage token handling with reverse-proxy auth or a real internal SSO layer before broad operator rollout.

## 7. stock Acceptance Checklist

### Ready now

- [x] stock can submit async jobs through `POST /jobs`.
- [x] stock can rely on `request_id` idempotency when retrying the same business request.
- [x] stock can poll `GET /jobs/by-request/{request_id}/stock-result` for a stable projection payload.
- [x] stock can consume `succeeded` terminal projections with structured summaries and `result_payload`.
- [x] stock can consume terminal failure projections with `error_code` and `error_message`.
- [x] stock can implement webhook mode with bearer validation and `X-TradingAgents-Event: job_terminal` checks.
- [x] current repository automated baseline is green.
- [x] operators have a usable management surface for health, jobs, alerts, and projection lookup.

### Required before live production release

- [ ] validate one real-provider `live` success path with actual credentials.
- [ ] validate a terminal success webhook from `live` mode against a stock-owned receiver.
- [ ] validate stock persistence end to end in the real stock repository, including insert, terminal upsert, and duplicate webhook handling.
- [ ] validate stock-side alerting or ops views for delayed, failed, and anomalous reconciliation cases.
- [ ] confirm production values for webhook auth token, timeout, retry budget, and polling backoff.

## 8. Release Guidance

Recommended release posture right now:

- proceed with stock integration development, internal demos, and operator training in `mock` mode
- do not declare TradingAgents `live` production-ready for stock until a real-provider success path is validated

## 9. Recommended Next Steps

Highest-value next steps:

1. run one full `live` success-path validation with real provider credentials and archive the resulting success projection
2. add a dedicated stock-facing contract smoke suite for `POST /jobs`, `GET /jobs/by-request/{request_id}/stock-result`, and `job_terminal` webhook payloads
3. add pagination plus a console summary endpoint so the management UI stays fast as job volume grows

For the final pre-production gate, use `docs/STOCK_LIVE_GO_LIVE_CHECKLIST.md` as the canonical signoff checklist.