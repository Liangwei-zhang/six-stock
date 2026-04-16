# Project Boundary Refactor Proposal

Last updated: 2026-04-10

## Recommendation

Keep a single repository for now, but split the codebase into two explicit product boundaries:

- Report product: market analysis, report generation, async jobs, external integration APIs
- Media product: report-to-video packaging, capture, narration, rendering, and YouTube publishing

Do not keep the current mixed layout long term.
Do not split into two separate repositories yet.

The right near-term shape is one repository with shared contracts and two deployable units.

## Why This Is The Right Intermediate State

The current repository already contains most of the necessary building blocks:

- analysis core under `tradingagents/agents`, `tradingagents/dataflows`, `tradingagents/graph`, and `tradingagents/llm_clients`
- report and async service orchestration under `tradingagents/service`
- video tooling under `tradingagents/video`

However, the boundary is not clean yet:

- video code still imports service-layer helpers
- service code directly orchestrates video workflows
- report markdown is acting as both display output and integration contract

If the repository is split too early, every output shape change will become a cross-repository coordination problem.

## Target Repository Shape

Recommended target layout:

```text
TradingAgents/
  apps/
    report-service/
      README.md
      app.py
      worker.py
    media-service/
      README.md
      app.py
      worker.py
  tradingagents/
    core/
      agents/
      dataflows/
      graph/
      llm_clients/
      default_config.py
    reports/
      artifacts.py
      markdown.py
      html.py
      translation.py
      schemas.py
    media/
      cli.py
      generator.py
      capture.py
      materials.py
      remote_materials.py
      render.py
      tts.py
      workflow.py
      youtube.py
      oneclick.py
    report_service/
      app.py
      config.py
      env.py
      executor.py
      jobs.py
      worker.py
      job_store.py
      queues/
      observability/
      integrations/
    media_service/
      app.py
      studio.py
      pipeline.py
      publish.py
    contracts/
      analysis_result.py
      report_bundle.py
      media_package.py
  integration/
    stock/
  ops/
    report-service/
    media-service/
  docs/
```

## What Each Boundary Owns

### 1. Core

`tradingagents/core` owns the reusable analysis engine:

- multi-agent market analysis logic
- provider adapters
- graph execution
- baseline runtime configuration

This layer should not know anything about FastAPI, video rendering, Playwright, FFmpeg, or YouTube.

### 2. Reports

`tradingagents/reports` owns report artifact generation and rendering:

- structured report bundle generation
- markdown rendering
- HTML rendering
- translation logic
- report bundle schemas

This layer is the bridge between analysis and media.

It should produce a stable artifact bundle, not only a markdown file.

### 3. Report Service

`tradingagents/report_service` owns:

- HTTP API for analysis requests
- async job lifecycle
- queue and store backends
- metrics and operational endpoints
- stock integration endpoints and webhooks

This service consumes `core` and `reports`.

### 4. Media

`tradingagents/media` owns:

- video package generation
- screenshot capture
- scene planning
- TTS
- FFmpeg rendering
- remote materials
- YouTube upload helpers

This layer should consume report bundles only.
It should not import from `report_service`.

### 5. Media Service

`tradingagents/media_service` owns optional service wrappers around media workflows:

- browser studio
- remote render triggers
- package management
- publishing orchestration

This keeps media execution concerns separate from the report API runtime.

### 6. Contracts

`tradingagents/contracts` owns versioned interfaces between report generation and media generation.

At minimum, define:

- `analysis_result.json`
- `report_bundle.json`
- `media_package.json`
- `schema_version`

## Artifact Contract Recommendation

The report product should output a directory bundle such as:

```text
runtime_reports/generated/<request_id>/
  manifest.json
  analysis-result.json
  report.md
  report-zh.md
  report.html
  report-zh.html
  trace.json
```

Suggested rules:

- `manifest.json` is the canonical entry point
- markdown is for humans and editors
- JSON is for downstream automation
- HTML is for preview and screenshot capture
- every bundle includes `schema_version`
- media workflows must depend on `manifest.json` and structured JSON, not infer meaning from markdown headings alone

## Concrete Moves From The Current Layout

### Move Into `tradingagents/reports`

- `tradingagents/service/report_artifacts.py`

Split it over time into:

- `artifacts.py`
- `markdown.py`
- `html.py`
- `translation.py`
- `schemas.py`

### Keep In `tradingagents/report_service`

- `tradingagents/service/app.py`
- `tradingagents/service/jobs.py`
- `tradingagents/service/worker.py`
- `tradingagents/service/job_store.py`
- `tradingagents/service/redis_*`
- `tradingagents/service/sqlite_*`
- `tradingagents/service/result_webhooks.py`

### Keep In `tradingagents/media`

- `tradingagents/video/cli.py`
- `tradingagents/video/generator.py`
- `tradingagents/video/capture.py`
- `tradingagents/video/materials.py`
- `tradingagents/video/remote_materials.py`
- `tradingagents/video/render.py`
- `tradingagents/video/tts.py`
- `tradingagents/video/workflow.py`
- `tradingagents/video/youtube.py`
- `tradingagents/video/oneclick.py`

### Move Into `tradingagents/media_service`

- `tradingagents/service/video_studio.py`
- `tradingagents/service/video_pipeline.py`

## Dependency Rules To Enforce

Allowed:

- `report_service` -> `core`
- `report_service` -> `reports`
- `media_service` -> `media`
- `media_service` -> `reports`
- `media` -> `contracts`
- `reports` -> `contracts`

Not allowed:

- `media` -> `report_service`
- `core` -> `report_service`
- `core` -> `media`
- `report_service` -> `media` except through a narrow service boundary or explicit orchestration adapter

## Immediate Cleanup Items

These are the first changes worth making because they reduce coupling without changing product behavior.

1. Move report rendering helpers out of the service package.
2. Remove `tradingagents.video` imports from `tradingagents.service` wherever the logic is not HTTP-specific.
3. Replace video imports of `service.env` with a neutral shared env helper.
4. Make the video generator accept a report bundle directory as input, not just `report.md`.
5. Define a versioned manifest schema before any repository split discussion.

## Suggested Migration Plan

### Phase 1. Clean Package Boundaries

- create `tradingagents/reports`
- move report artifact rendering there
- add `tradingagents/contracts`
- keep old import paths as compatibility shims during migration

### Phase 2. Make Media Consume Bundles

- generate `manifest.json` and `analysis-result.json`
- teach media tooling to use bundle metadata first
- keep markdown support as a fallback input only

### Phase 3. Split Runtime Concerns

- rename `tradingagents/service` to `tradingagents/report_service`
- move studio and publish endpoints into `tradingagents/media_service`
- separate ops manifests for report and media workloads

### Phase 4. Optional Repository Split

Only consider splitting into separate repositories after all of the following are true:

- contracts are versioned and stable
- media no longer imports report-service internals
- release cadence differs across teams
- deployment ownership is separate
- CI runtime and dependency isolation justify the overhead

## Bottom Line

The best next state is not one mixed project and not two disconnected repositories.

The best next state is:

- one repository
- two product boundaries
- one shared contract layer
- two deployable services when needed

That gives lower coordination cost now and a clean path to a future repository split if the organization actually needs it.