from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
from html import escape
import logging
import os
from pathlib import Path
import sys
import threading
import time
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, Header, HTTPException, Query, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, StreamingResponse

from tradingagents.graph.analyst_registry import default_selected_analysts, list_analyst_definitions
from tradingagents.llm_clients.model_catalog import get_model_options

from .env import load_project_dotenv

load_project_dotenv()

from .config import ServiceSettings, get_service_settings
from .executor import build_runtime_config, execute_analysis_request as _execute_analysis
from .errors import ServiceError, to_service_error
from .asset_library import (
    build_asset_library_payload,
    render_asset_library_page,
    resolve_report_bundle_file_response,
)
from .execution_trace import ExecutionTraceArtifactManager, build_job_trace_uri
from .job_store import SQLiteJobStore
from .jobs import JobManager
from .observability import MetricsStore, PROMETHEUS_CONTENT_TYPE, log_event, render_prometheus_metrics
from .operations import build_operational_advisory
from .report_artifacts import (
    JobReportArtifactManager,
    REPORT_HTML_CONTENT_TYPE,
    REPORT_MARKDOWN_CONTENT_TYPE,
    TERMINAL_JOB_STATUSES,
    build_report_translation_context,
    build_stock_projection,
    render_markdown_document_html,
    render_job_report_html,
    strip_think_blocks,
)
from .redis_metrics import RedisMetricsStore
from .redis_queue import RedisJobQueue, RedisQueueJobManager
from .redis_store import RedisJobStore
from .result_webhooks import ResultWebhookConfig, ResultWebhookNotifier
from .sqlite_metrics import SQLiteMetricsStore
from .sqlite_queue import SQLiteQueueJobManager
from .video_studio import (
    create_video_studio_package,
    download_video_studio_remote_candidate,
    discover_video_packages,
    load_video_studio_package,
    render_video_studio_package,
    render_video_studio_page,
    resolve_video_studio_media_response,
    save_video_studio_shot_overrides,
    save_video_studio_material_selection,
    search_video_studio_remote_candidates,
)
from .schemas import (
    AnalystCatalogEntry,
    AnalystCatalogResponse,
    AnalysisJob,
    AnalyzeRequest,
    AnalyzeResponse,
    DeadLetterEntry,
    DeadLetterListResponse,
    DeadLetterRetryBatchRequest,
    DeadLetterRetryBatchResponse,
    ExecutionTraceResponse,
    HealthResponse,
    JobDeletionResponse,
    JobInspectionResponse,
    JobListResponse,
    JobPruneResponse,
    JobResultResponse,
    JobStatus,
    OperationalAdvisory,
    QueueMetrics,
    ServiceStatsResponse,
    StockAnalysisProjection,
)

logger = logging.getLogger(__name__)


_CONSOLE_SUBMIT_PROVIDER_PRESETS = (
    ("minimax", "MiniMax", "MINIMAX_API_KEY", "https://api.minimax.io/v1"),
    ("openai", "OpenAI", "OPENAI_API_KEY", "https://api.openai.com/v1"),
)


def _env_var_configured(name: str) -> bool:
    return bool(str(os.getenv(name) or "").strip())


def _build_console_submit_form_state() -> dict[str, object]:
    providers: list[dict[str, object]] = []
    for provider_id, label, api_key_env, backend_url in _CONSOLE_SUBMIT_PROVIDER_PRESETS:
        deep_models = [
            {"label": display, "value": value}
            for display, value in get_model_options(provider_id, "deep")
        ]
        quick_models = [
            {"label": display, "value": value}
            for display, value in get_model_options(provider_id, "quick")
        ]
        providers.append(
            {
                "id": provider_id,
                "label": label,
                "apiKeyEnv": api_key_env,
                "keyConfigured": _env_var_configured(api_key_env),
                "backendUrl": backend_url,
                "deepModels": deep_models,
                "quickModels": quick_models,
                "defaultDeepModel": deep_models[0]["value"] if deep_models else "",
                "defaultQuickModel": quick_models[0]["value"] if quick_models else "",
            }
        )

    default_provider = "minimax" if _env_var_configured("MINIMAX_API_KEY") else "openai"
    return {
        "defaultAnalysisDate": datetime.now(timezone.utc).date().isoformat(),
        "defaultProvider": default_provider,
        "providers": providers,
    }


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _format_sse_message(event: str, payload: dict[str, object]) -> str:
    encoded_payload = json.dumps(payload, separators=(",", ":"), sort_keys=True)
    return f"event: {event}\ndata: {encoded_payload}\n\n"


def _render_root_page(settings: ServiceSettings) -> str:
    initial_state = json.dumps(
        {
            "title": settings.title,
            "version": settings.version,
            "executionMode": settings.execution_mode,
            "jobDispatchBackend": settings.job_dispatch_backend,
            "jobExecutionBackend": settings.job_execution_backend,
            "jobWorkers": settings.job_workers,
            "adminTokenConfigured": settings.admin_token is not None,
            "submitForm": _build_console_submit_form_state(),
        },
        separators=(",", ":"),
    )
    page = """<!doctype html>
<html lang="en">
    <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>__TITLE__</title>
        <style>
            :root {
                color-scheme: light;
                --bg: #f4efe7;
                --bg-deep: #e8dccb;
                --panel: rgba(255, 250, 243, 0.92);
                --panel-strong: #fff7ec;
                --ink: #1a2632;
                --muted: #596979;
                --line: rgba(26, 38, 50, 0.12);
                --accent: #b85c38;
                --accent-deep: #8f3d1f;
                --accent-soft: rgba(184, 92, 56, 0.12);
                --ok: #2e7d5b;
                --warn: #bc7b18;
                --critical: #b43b32;
                --shadow: 0 18px 48px rgba(75, 53, 35, 0.12);
                --radius-xl: 28px;
                --radius-lg: 22px;
                --radius-md: 16px;
            }
            * {
                box-sizing: border-box;
            }
            body {
                margin: 0;
                min-height: 100vh;
                font-family: "Avenir Next", "Trebuchet MS", "Segoe UI", sans-serif;
                color: var(--ink);
                background:
                    radial-gradient(circle at top left, rgba(184, 92, 56, 0.20), transparent 32%),
                    radial-gradient(circle at bottom right, rgba(46, 125, 91, 0.10), transparent 28%),
                    linear-gradient(160deg, #f8f2ea 0%, var(--bg) 52%, var(--bg-deep) 100%);
            }
            body::before {
                content: "";
                position: fixed;
                inset: 0;
                background-image:
                    linear-gradient(rgba(255, 255, 255, 0.12) 1px, transparent 1px),
                    linear-gradient(90deg, rgba(255, 255, 255, 0.12) 1px, transparent 1px);
                background-size: 32px 32px;
                opacity: 0.28;
                pointer-events: none;
            }
            main {
                position: relative;
                z-index: 1;
                width: min(1380px, calc(100vw - 24px));
                margin: 0 auto;
                padding: 22px 0 40px;
            }
            .hero,
            .panel {
                border: 1px solid var(--line);
                background: var(--panel);
                backdrop-filter: blur(10px);
                box-shadow: var(--shadow);
            }
            .hero {
                display: grid;
                gap: 18px;
                padding: 24px;
                border-radius: var(--radius-xl);
                animation: rise 280ms ease-out;
            }
            .hero-top {
                display: flex;
                justify-content: space-between;
                gap: 20px;
                align-items: flex-start;
            }
            .hero-copy {
                display: grid;
                gap: 10px;
                max-width: 64rem;
            }
            .eyebrow {
                margin: 0;
                font: 700 12px/1.2 "Trebuchet MS", "Segoe UI", sans-serif;
                letter-spacing: 0.18em;
                text-transform: uppercase;
                color: var(--accent-deep);
            }
            h1 {
                margin: 0;
                font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
                font-size: clamp(2.2rem, 4.4vw, 4rem);
                line-height: 0.92;
            }
            .subtitle {
                margin: 0;
                color: var(--muted);
                font-size: 1.02rem;
                line-height: 1.7;
            }
            .hero-actions,
            .status-strip,
            .link-list,
            .token-actions,
            .toolbar,
            .inline-actions,
            .status-counts,
            .action-row {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }
            .button,
            button,
            input,
            select {
                font: inherit;
            }
            .button,
            button {
                border: 0;
                border-radius: 999px;
                padding: 10px 14px;
                cursor: pointer;
                transition: transform 120ms ease, background 120ms ease, color 120ms ease;
            }
            .button:hover,
            button:hover {
                transform: translateY(-1px);
            }
            .button,
            .button-primary,
            button.button-primary {
                background: var(--accent);
                color: #fffaf6;
                text-decoration: none;
            }
            .button:hover,
            .button-primary:hover,
            button.button-primary:hover {
                background: var(--accent-deep);
            }
            .button-ghost,
            button.button-ghost {
                background: rgba(255, 255, 255, 0.66);
                color: var(--ink);
                border: 1px solid var(--line);
            }
            .button-ghost:hover,
            button.button-ghost:hover {
                background: #ffffff;
            }
            .button-danger {
                background: rgba(180, 59, 50, 0.12);
                color: var(--critical);
                border: 1px solid rgba(180, 59, 50, 0.18);
            }
            .button-danger:hover {
                background: rgba(180, 59, 50, 0.2);
            }
            .shell-grid {
                display: grid;
                grid-template-columns: minmax(0, 2.25fr) minmax(320px, 1fr);
                gap: 18px;
                margin-top: 18px;
                align-items: start;
            }
            .panel {
                border-radius: var(--radius-lg);
                padding: 20px;
                animation: rise 320ms ease-out;
            }
            .panel + .panel {
                margin-top: 18px;
            }
            .panel-header {
                display: flex;
                justify-content: space-between;
                gap: 12px;
                align-items: flex-start;
                margin-bottom: 16px;
            }
            .panel-title-wrap {
                display: grid;
                gap: 6px;
            }
            .panel-title {
                margin: 0;
                font-size: 1.05rem;
            }
            .panel-note {
                margin: 0;
                color: var(--muted);
                font-size: 0.95rem;
                line-height: 1.55;
            }
            .metric-grid {
                display: grid;
                grid-template-columns: repeat(4, minmax(0, 1fr));
                gap: 12px;
            }
            .metric-card,
            .tone-card,
            .lookup-card,
            .quick-link-card {
                border: 1px solid var(--line);
                border-radius: var(--radius-md);
                background: var(--panel-strong);
            }
            .metric-card {
                padding: 14px;
                display: grid;
                gap: 8px;
            }
            .metric-label {
                color: var(--muted);
                font-size: 0.82rem;
                text-transform: uppercase;
                letter-spacing: 0.08em;
            }
            .metric-value {
                font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
                font-size: 1.58rem;
                line-height: 1;
            }
            .metric-subtext {
                color: var(--muted);
                font-size: 0.9rem;
                min-height: 1.3em;
            }
            .badge {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                min-height: 36px;
                padding: 8px 12px;
                border-radius: 999px;
                font: 700 12px/1.2 "Trebuchet MS", "Segoe UI", sans-serif;
                letter-spacing: 0.02em;
                border: 1px solid transparent;
                background: rgba(255, 255, 255, 0.78);
            }
            .badge--neutral {
                color: var(--ink);
                border-color: var(--line);
            }
            .badge--ok {
                color: var(--ok);
                background: rgba(46, 125, 91, 0.12);
                border-color: rgba(46, 125, 91, 0.18);
            }
            .badge--warn {
                color: var(--warn);
                background: rgba(188, 123, 24, 0.14);
                border-color: rgba(188, 123, 24, 0.18);
            }
            .badge--critical {
                color: var(--critical);
                background: rgba(180, 59, 50, 0.12);
                border-color: rgba(180, 59, 50, 0.2);
            }
            .status-counts {
                margin-top: 16px;
            }
            .tone-card {
                padding: 14px;
                display: grid;
                gap: 10px;
            }
            .tone-list,
            .job-list,
            .dead-letter-list {
                display: grid;
                gap: 10px;
            }
            .alert-item,
            .dead-letter-item {
                border: 1px solid var(--line);
                border-radius: 14px;
                padding: 12px;
                background: rgba(255, 255, 255, 0.72);
            }
            .alert-item--warning {
                border-color: rgba(188, 123, 24, 0.2);
                background: rgba(188, 123, 24, 0.08);
            }
            .alert-item--critical {
                border-color: rgba(180, 59, 50, 0.22);
                background: rgba(180, 59, 50, 0.08);
            }
            .alert-item h3,
            .dead-letter-item h3 {
                margin: 0;
                font-size: 0.96rem;
            }
            .alert-item p,
            .dead-letter-item p,
            .dead-letter-item code,
            .lookup-card p,
            .quick-link-card p {
                margin: 0;
                color: var(--muted);
                line-height: 1.55;
            }
            .quick-link-grid,
            .lookup-grid {
                display: grid;
                gap: 12px;
            }
            .quick-link-card,
            .lookup-card {
                padding: 14px;
                display: grid;
                gap: 10px;
            }
            .quick-link-grid a {
                color: var(--accent-deep);
                text-decoration: none;
                font-weight: 700;
            }
            .quick-link-grid a:hover {
                text-decoration: underline;
            }
            .input-row {
                display: grid;
                gap: 10px;
            }
            .form-grid {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 10px;
            }
            input,
            select {
                width: 100%;
                border-radius: 14px;
                border: 1px solid var(--line);
                background: rgba(255, 255, 255, 0.88);
                color: var(--ink);
                padding: 12px 14px;
            }
            label {
                display: grid;
                gap: 8px;
                font-size: 0.95rem;
            }
            .table-wrap {
                overflow: auto;
                border-radius: var(--radius-md);
                border: 1px solid var(--line);
                background: rgba(255, 255, 255, 0.72);
            }
            table {
                width: 100%;
                border-collapse: collapse;
                min-width: 780px;
            }
            thead th {
                position: sticky;
                top: 0;
                background: #fcf6ed;
                color: var(--muted);
                text-align: left;
                font-size: 0.8rem;
                letter-spacing: 0.06em;
                text-transform: uppercase;
            }
            th,
            td {
                padding: 12px 14px;
                border-bottom: 1px solid var(--line);
                vertical-align: top;
            }
            tbody tr:hover {
                background: rgba(184, 92, 56, 0.04);
            }
            tbody tr:last-child td {
                border-bottom: 0;
            }
            .mono,
            code,
            pre {
                font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
            }
            .mono {
                font-size: 0.86rem;
            }
            .small {
                color: var(--muted);
                font-size: 0.88rem;
            }
            .status-chip {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 90px;
                padding: 7px 10px;
                border-radius: 999px;
                font-size: 0.8rem;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.05em;
                border: 1px solid transparent;
            }
            .status-chip--queued,
            .status-chip--running {
                color: var(--warn);
                background: rgba(188, 123, 24, 0.12);
                border-color: rgba(188, 123, 24, 0.18);
            }
            .status-chip--succeeded {
                color: var(--ok);
                background: rgba(46, 125, 91, 0.12);
                border-color: rgba(46, 125, 91, 0.18);
            }
            .status-chip--failed,
            .status-chip--canceled {
                color: var(--critical);
                background: rgba(180, 59, 50, 0.12);
                border-color: rgba(180, 59, 50, 0.18);
            }
            .action-pill {
                padding: 8px 10px;
                border-radius: 999px;
                background: rgba(255, 255, 255, 0.82);
                border: 1px solid var(--line);
                color: var(--ink);
                font-size: 0.84rem;
            }
            .output {
                min-height: 260px;
                max-height: 540px;
                overflow: auto;
                margin: 0;
                border-radius: var(--radius-md);
                border: 1px solid var(--line);
                background: #1e252c;
                color: #f8f1e7;
                padding: 16px;
                font-size: 0.86rem;
                line-height: 1.5;
            }
            .output[data-tone="error"] {
                border-color: rgba(180, 59, 50, 0.24);
                background: #2b1d1b;
                color: #ffddd8;
            }
            .empty-state {
                color: var(--muted);
                font-style: italic;
            }
            .spacer {
                flex: 1 1 auto;
            }
            @keyframes rise {
                from {
                    opacity: 0;
                    transform: translateY(10px);
                }
                to {
                    opacity: 1;
                    transform: translateY(0);
                }
            }
            @media (max-width: 1080px) {
                .shell-grid {
                    grid-template-columns: 1fr;
                }
                .metric-grid {
                    grid-template-columns: repeat(2, minmax(0, 1fr));
                }
                .form-grid {
                    grid-template-columns: 1fr;
                }
            }
            @media (max-width: 720px) {
                main {
                    width: min(100vw - 16px, 100%);
                    padding-top: 12px;
                }
                .hero,
                .panel {
                    padding: 16px;
                }
                .hero-top,
                .panel-header,
                .toolbar {
                    flex-direction: column;
                }
                .metric-grid {
                    grid-template-columns: 1fr;
                }
                table {
                    min-width: 640px;
                }
            }
        </style>
    </head>
    <body>
        <main>
            <section class="hero">
                <div class="hero-top">
                    <div class="hero-copy">
                        <p class="eyebrow">TradingAgents Service</p>
                        <h1>Management Console</h1>
                        <p class="subtitle">
                            __TITLE__ live operations surface. Inspect health, queue pressure, recent jobs, alerts,
                            and stock-facing projections without bouncing between raw JSON endpoints.
                        </p>
                    </div>
                    <div class="hero-actions">
                        <a class="button" href="/docs">Open API Docs</a>
                        <a class="button button-ghost" href="/library">Asset Library</a>
                        <a class="button button-ghost" href="/studio/video">Video Studio</a>
                        <a class="button button-ghost" href="/redoc">ReDoc</a>
                        <button id="refresh-button" class="button-ghost" type="button">Refresh now</button>
                    </div>
                </div>
                <div class="status-strip">
                    <span id="service-pill" class="badge badge--neutral">Checking service status</span>
                    <span id="refresh-pill" class="badge badge--neutral">Waiting for first refresh</span>
                    <span id="admin-pill" class="badge badge--neutral">Admin controls locked</span>
                </div>
            </section>

            <div class="shell-grid">
                <section>
                    <article class="panel">
                        <div class="panel-header">
                            <div class="panel-title-wrap">
                                <h2 class="panel-title">System Overview</h2>
                                <p class="panel-note">Live summary from <code>/health</code>, <code>/metrics</code>, and <code>/operations/advisory</code>.</p>
                            </div>
                        </div>
                        <div class="metric-grid">
                            <div class="metric-card">
                                <div class="metric-label">Execution mode</div>
                                <div id="metric-mode" class="metric-value">__EXECUTION_MODE__</div>
                                <div id="metric-mode-note" class="metric-subtext">Configured at service startup</div>
                            </div>
                            <div class="metric-card">
                                <div class="metric-label">Dispatch backend</div>
                                <div id="metric-dispatch" class="metric-value">__JOB_DISPATCH_BACKEND__</div>
                                <div id="metric-dispatch-note" class="metric-subtext">Queue transport</div>
                            </div>
                            <div class="metric-card">
                                <div class="metric-label">Execution backend</div>
                                <div id="metric-execution" class="metric-value">__JOB_EXECUTION_BACKEND__</div>
                                <div id="metric-execution-note" class="metric-subtext">Workers: __JOB_WORKERS__</div>
                            </div>
                            <div class="metric-card">
                                <div class="metric-label">Jobs total</div>
                                <div id="metric-jobs-total" class="metric-value">0</div>
                                <div id="metric-jobs-total-note" class="metric-subtext">Tracked across all statuses</div>
                            </div>
                            <div class="metric-card">
                                <div class="metric-label">Active jobs</div>
                                <div id="metric-active-jobs" class="metric-value">0</div>
                                <div id="metric-active-jobs-note" class="metric-subtext">Queued + running</div>
                            </div>
                            <div class="metric-card">
                                <div class="metric-label">Queue ready depth</div>
                                <div id="metric-ready-depth" class="metric-value">0</div>
                                <div id="metric-ready-depth-note" class="metric-subtext">Inflight: 0</div>
                            </div>
                            <div class="metric-card">
                                <div class="metric-label">Failures</div>
                                <div id="metric-failed-jobs" class="metric-value">0</div>
                                <div id="metric-failed-jobs-note" class="metric-subtext">Canceled: 0</div>
                            </div>
                            <div class="metric-card">
                                <div class="metric-label">Recommended workers</div>
                                <div id="metric-workers" class="metric-value">0</div>
                                <div id="metric-workers-note" class="metric-subtext">Autoscaling guidance</div>
                            </div>
                        </div>
                        <div id="status-counts" class="status-counts"></div>
                    </article>

                    <article class="panel">
                        <div class="panel-header">
                            <div class="panel-title-wrap">
                                <h2 class="panel-title">Recent Jobs</h2>
                                <p class="panel-note">Fast operator triage for current queue state and recent terminal outcomes.</p>
                            </div>
                            <div class="toolbar">
                                <label>
                                    Status filter
                                    <select id="job-status-filter">
                                        <option value="all">All statuses</option>
                                        <option value="queued">Queued</option>
                                        <option value="running">Running</option>
                                        <option value="succeeded">Succeeded</option>
                                        <option value="failed">Failed</option>
                                        <option value="canceled">Canceled</option>
                                    </select>
                                </label>
                                <label>
                                    Limit
                                    <select id="job-limit-filter">
                                        <option value="8">8</option>
                                        <option value="12" selected>12</option>
                                        <option value="20">20</option>
                                        <option value="40">40</option>
                                    </select>
                                </label>
                            </div>
                        </div>
                        <div class="table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Created</th>
                                        <th>Ticker</th>
                                        <th>Status</th>
                                        <th>Request ID</th>
                                        <th>Attempts</th>
                                        <th>Duration</th>
                                        <th>Actions</th>
                                    </tr>
                                </thead>
                                <tbody id="jobs-table-body">
                                    <tr>
                                        <td colspan="7" class="empty-state">Loading recent jobs...</td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    </article>

                    <article class="panel">
                        <div class="panel-header">
                            <div class="panel-title-wrap">
                                <h2 class="panel-title">Inspection Output</h2>
                                <p class="panel-note">Use row actions or direct lookup to inspect job status, payloads, and stock projection JSON.</p>
                            </div>
                        </div>
                        <pre id="inspection-output" class="output">Select a job action or run a lookup to inspect payloads.</pre>
                    </article>
                </section>

                <section>
                    <article class="panel">
                        <div class="panel-header">
                            <div class="panel-title-wrap">
                                <h2 class="panel-title">Alerts and Advice</h2>
                                <p class="panel-note">Operational alerts plus autoscaling guidance from the advisory layer.</p>
                            </div>
                        </div>
                        <div class="tone-card">
                            <div id="advisory-summary" class="small">Loading autoscaling guidance...</div>
                            <div id="alert-list" class="tone-list">
                                <div class="empty-state">No alert data loaded yet.</div>
                            </div>
                        </div>
                    </article>

                    <article class="panel">
                        <div class="panel-header">
                            <div class="panel-title-wrap">
                                <h2 class="panel-title">Operator Access</h2>
                                <p class="panel-note">Optional admin token unlocks dead-letter inspection and retry controls in this browser session only.</p>
                            </div>
                        </div>
                        <div class="lookup-grid">
                            <div class="lookup-card">
                                <label>
                                    Admin token
                                    <input id="admin-token-input" type="password" placeholder="Paste X-TradingAgents-Admin-Token if configured" />
                                </label>
                                <div class="token-actions">
                                    <button id="admin-token-apply" class="button-primary" type="button">Apply token</button>
                                    <button id="admin-token-clear" class="button-ghost" type="button">Clear token</button>
                                </div>
                                <p id="admin-token-note">Token state is stored in sessionStorage and never sent unless an admin-only action is triggered.</p>
                            </div>
                            <div class="quick-link-card quick-link-grid">
                                <h3>Quick Links</h3>
                                <a href="/health">GET /health</a>
                                <a href="/metrics">GET /metrics</a>
                                <a href="/metrics/prometheus">GET /metrics/prometheus</a>
                                <a href="/operations/advisory">GET /operations/advisory</a>
                                <a href="/analysis/analysts">GET /analysis/analysts</a>
                                <a href="/jobs/events?limit=10">GET /jobs/events</a>
                                <a href="/docs">Swagger docs</a>
                                <a href="/redoc">ReDoc docs</a>
                            </div>
                        </div>
                    </article>

                    <article class="panel">
                        <div class="panel-header">
                            <div class="panel-title-wrap">
                                <h2 class="panel-title">Submit Analysis</h2>
                                <p class="panel-note">Queue a stock analysis job from the console and switch between MiniMax and OpenAI without editing server-side config files.</p>
                            </div>
                        </div>
                        <div class="lookup-grid">
                            <div class="lookup-card">
                                <div id="submit-provider-status" class="status-strip"></div>
                                <p id="submit-provider-note">Select a provider to load the matching API key env var, model presets, and default base URL.</p>
                                <div class="form-grid">
                                    <label>
                                        Ticker
                                        <input id="submit-ticker-input" type="text" placeholder="NVDA" />
                                    </label>
                                    <label>
                                        Analysis date
                                        <input id="submit-analysis-date-input" type="date" />
                                    </label>
                                    <label>
                                        Request ID (optional)
                                        <input id="submit-request-id-input" type="text" placeholder="stock-ops-nvda-2026-04-12" />
                                    </label>
                                    <label>
                                        Provider
                                        <select id="submit-provider-select"></select>
                                    </label>
                                    <label>
                                        Deep model
                                        <select id="submit-deep-model-select"></select>
                                    </label>
                                    <label>
                                        Quick model
                                        <select id="submit-quick-model-select"></select>
                                    </label>
                                </div>
                                <label style="margin-top: 10px;">
                                    Base URL
                                    <input id="submit-backend-url-input" type="text" placeholder="https://api.minimax.io/v1" />
                                </label>
                                <div class="action-row" style="margin-top: 10px;">
                                    <button id="submit-job-button" class="button-primary" type="button">Queue Analysis Job</button>
                                    <button id="submit-job-reset" class="button-ghost" type="button">Reset Form</button>
                                </div>
                                <p id="submit-job-note">Leave Request ID empty for a fresh run. Reusing the same Request ID returns the existing job instead of executing again. API keys stay on the server and are read from environment variables.</p>
                            </div>
                        </div>
                    </article>

                    <article class="panel">
                        <div class="panel-header">
                            <div class="panel-title-wrap">
                                <h2 class="panel-title">Direct Lookup</h2>
                                <p class="panel-note">Jump to stock projection or job inspection without scanning the full job table.</p>
                            </div>
                        </div>
                        <div class="lookup-grid">
                            <div class="lookup-card">
                                <label>
                                    Request ID
                                    <input id="request-id-input" type="text" placeholder="qa-stock-mock-job-1" />
                                </label>
                                <div class="action-row">
                                    <button id="lookup-request-job" class="button-ghost" type="button">Load Job</button>
                                    <button id="lookup-request-projection" class="button-primary" type="button">Load Projection</button>
                                </div>
                            </div>
                            <div class="lookup-card">
                                <label>
                                    Job ID
                                    <input id="job-id-input" type="text" placeholder="c065dd9a30eb46dfb2b5459d8505f32d" />
                                </label>
                                <div class="action-row">
                                    <button id="lookup-job-inspection" class="button-primary" type="button">Inspect Job</button>
                                    <button id="lookup-job-result" class="button-ghost" type="button">Load Result</button>
                                </div>
                            </div>
                        </div>
                    </article>

                    <article class="panel">
                        <div class="panel-header">
                            <div class="panel-title-wrap">
                                <h2 class="panel-title">Dead Letter Queue</h2>
                                <p class="panel-note">Admin-only when token protection is configured. Retry or remove dead-lettered jobs without leaving the console.</p>
                            </div>
                        </div>
                        <div id="dead-letter-list" class="dead-letter-list">
                            <div class="empty-state">Dead-letter data has not been requested yet.</div>
                        </div>
                    </article>
                </section>
            </div>
        </main>
        <script>
            const initialState = __INITIAL_STATE__;
            const state = {
                adminToken: window.sessionStorage.getItem("tradingagents-admin-token") || "",
                jobStatusFilter: "all",
                jobLimit: 12,
                jobsEventSource: null,
                refreshTimer: null,
            };

            const submitFormConfig = initialState.submitForm || {
                defaultAnalysisDate: new Date().toISOString().slice(0, 10),
                defaultProvider: "openai",
                providers: [],
            };

            const elements = {
                adminPill: document.getElementById("admin-pill"),
                adminTokenApply: document.getElementById("admin-token-apply"),
                adminTokenClear: document.getElementById("admin-token-clear"),
                adminTokenInput: document.getElementById("admin-token-input"),
                adminTokenNote: document.getElementById("admin-token-note"),
                advisorySummary: document.getElementById("advisory-summary"),
                alertList: document.getElementById("alert-list"),
                deadLetterList: document.getElementById("dead-letter-list"),
                inspectionOutput: document.getElementById("inspection-output"),
                jobLimitFilter: document.getElementById("job-limit-filter"),
                jobsTableBody: document.getElementById("jobs-table-body"),
                jobStatusFilter: document.getElementById("job-status-filter"),
                requestIdInput: document.getElementById("request-id-input"),
                jobIdInput: document.getElementById("job-id-input"),
                submitProviderStatus: document.getElementById("submit-provider-status"),
                submitProviderNote: document.getElementById("submit-provider-note"),
                submitTickerInput: document.getElementById("submit-ticker-input"),
                submitAnalysisDateInput: document.getElementById("submit-analysis-date-input"),
                submitRequestIdInput: document.getElementById("submit-request-id-input"),
                submitProviderSelect: document.getElementById("submit-provider-select"),
                submitDeepModelSelect: document.getElementById("submit-deep-model-select"),
                submitQuickModelSelect: document.getElementById("submit-quick-model-select"),
                submitBackendUrlInput: document.getElementById("submit-backend-url-input"),
                submitJobButton: document.getElementById("submit-job-button"),
                submitJobReset: document.getElementById("submit-job-reset"),
                submitJobNote: document.getElementById("submit-job-note"),
                refreshButton: document.getElementById("refresh-button"),
                refreshPill: document.getElementById("refresh-pill"),
                servicePill: document.getElementById("service-pill"),
                statusCounts: document.getElementById("status-counts"),
            };

            const metricElements = {
                activeJobs: document.getElementById("metric-active-jobs"),
                activeJobsNote: document.getElementById("metric-active-jobs-note"),
                dispatch: document.getElementById("metric-dispatch"),
                dispatchNote: document.getElementById("metric-dispatch-note"),
                execution: document.getElementById("metric-execution"),
                executionNote: document.getElementById("metric-execution-note"),
                failedJobs: document.getElementById("metric-failed-jobs"),
                failedJobsNote: document.getElementById("metric-failed-jobs-note"),
                jobsTotal: document.getElementById("metric-jobs-total"),
                jobsTotalNote: document.getElementById("metric-jobs-total-note"),
                mode: document.getElementById("metric-mode"),
                modeNote: document.getElementById("metric-mode-note"),
                readyDepth: document.getElementById("metric-ready-depth"),
                readyDepthNote: document.getElementById("metric-ready-depth-note"),
                workers: document.getElementById("metric-workers"),
                workersNote: document.getElementById("metric-workers-note"),
            };

            elements.adminTokenInput.value = state.adminToken;
            elements.jobLimitFilter.value = String(state.jobLimit);
            resetSubmitForm();

            function escapeHtml(value) {
                return String(value)
                    .replace(/&/g, "&amp;")
                    .replace(/</g, "&lt;")
                    .replace(/>/g, "&gt;")
                    .replace(/\"/g, "&quot;")
                    .replace(/'/g, "&#39;");
            }

            function setBadge(element, tone, text) {
                element.className = `badge badge--${tone}`;
                element.textContent = text;
            }

            function setInspectionOutput(value, tone = "default") {
                elements.inspectionOutput.dataset.tone = tone;
                elements.inspectionOutput.textContent = value;
            }

            function compactNumber(value) {
                if (typeof value !== "number" || Number.isNaN(value)) {
                    return "-";
                }
                return new Intl.NumberFormat().format(value);
            }

            function formatDuration(value) {
                if (value === null || value === undefined) {
                    return "-";
                }
                if (value < 1000) {
                    return `${value} ms`;
                }
                return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)} s`;
            }

            function formatTimestamp(value) {
                if (!value) {
                    return "-";
                }
                const date = new Date(value);
                if (Number.isNaN(date.getTime())) {
                    return value;
                }
                return date.toLocaleString();
            }

            function shortId(value) {
                if (!value) {
                    return "-";
                }
                return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value;
            }

            function getSubmitProviderConfig(providerId) {
                const providers = Array.isArray(submitFormConfig.providers) ? submitFormConfig.providers : [];
                return providers.find((item) => item.id === providerId) || providers[0] || null;
            }

            function setSelectOptions(element, items, preferredValue) {
                const options = Array.isArray(items) ? items : [];
                if (!options.length) {
                    element.innerHTML = "";
                    element.value = "";
                    return;
                }

                const selectedValue = options.some((item) => item.value === preferredValue)
                    ? preferredValue
                    : options[0].value;
                element.innerHTML = options
                    .map((item) => `<option value="${escapeHtml(item.value)}" ${item.value === selectedValue ? "selected" : ""}>${escapeHtml(item.label)}</option>`)
                    .join("");
                element.value = selectedValue;
            }

            function renderSubmitProviderStatus(selectedProviderId) {
                const providers = Array.isArray(submitFormConfig.providers) ? submitFormConfig.providers : [];
                const provider = getSubmitProviderConfig(selectedProviderId);

                elements.submitProviderStatus.innerHTML = providers
                    .map((item) => {
                        const tone = item.keyConfigured ? "ok" : "warn";
                        const suffix = item.id === provider?.id ? " · selected" : "";
                        const text = `${item.label} ${item.keyConfigured ? "key ready" : "key missing"}${suffix}`;
                        return `<span class="badge badge--${tone}">${escapeHtml(text)}</span>`;
                    })
                    .join("");

                if (!provider) {
                    elements.submitProviderNote.textContent = "Provider presets are unavailable for this console session.";
                    return;
                }

                elements.submitProviderNote.textContent = provider.keyConfigured
                    ? `${provider.label} is selected. The service will read ${provider.apiKeyEnv} on the server and use ${provider.backendUrl} by default.`
                    : `${provider.label} is selected, but ${provider.apiKeyEnv} is not configured on the server. Queueing is still allowed, but the job will fail until that key is set.`;
            }

            function syncSubmitProviderControls(forcePreset = false) {
                const provider = getSubmitProviderConfig(elements.submitProviderSelect.value || submitFormConfig.defaultProvider);
                if (!provider) {
                    return;
                }

                if (elements.submitProviderSelect.value !== provider.id) {
                    elements.submitProviderSelect.value = provider.id;
                }

                setSelectOptions(
                    elements.submitDeepModelSelect,
                    provider.deepModels,
                    forcePreset ? provider.defaultDeepModel : elements.submitDeepModelSelect.value,
                );
                setSelectOptions(
                    elements.submitQuickModelSelect,
                    provider.quickModels,
                    forcePreset ? provider.defaultQuickModel : elements.submitQuickModelSelect.value,
                );

                const previousProviderId = elements.submitBackendUrlInput.dataset.providerId || "";
                if (forcePreset || !elements.submitBackendUrlInput.value.trim() || previousProviderId !== provider.id) {
                    elements.submitBackendUrlInput.value = provider.backendUrl;
                }
                elements.submitBackendUrlInput.dataset.providerId = provider.id;

                renderSubmitProviderStatus(provider.id);
            }

            function resetSubmitForm() {
                const providers = Array.isArray(submitFormConfig.providers) ? submitFormConfig.providers : [];
                elements.submitTickerInput.value = "";
                elements.submitRequestIdInput.value = "";
                elements.submitAnalysisDateInput.value = submitFormConfig.defaultAnalysisDate || new Date().toISOString().slice(0, 10);
                elements.submitProviderSelect.innerHTML = providers
                    .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}</option>`)
                    .join("");
                elements.submitProviderSelect.value = getSubmitProviderConfig(submitFormConfig.defaultProvider)?.id || "openai";
                elements.submitBackendUrlInput.value = "";
                syncSubmitProviderControls(true);
                elements.submitJobNote.textContent = "Choose MiniMax or OpenAI. The browser sends only provider and model metadata; API keys stay on the server.";
            }

            async function submitAnalysisJob() {
                const ticker = elements.submitTickerInput.value.trim().toUpperCase();
                const analysisDate = elements.submitAnalysisDateInput.value;
                const provider = getSubmitProviderConfig(elements.submitProviderSelect.value);

                if (!ticker) {
                    setInspectionOutput("Ticker is required for job submission.", "error");
                    elements.submitJobNote.textContent = "Ticker is required for job submission.";
                    return;
                }
                if (!analysisDate) {
                    setInspectionOutput("Analysis date is required for job submission.", "error");
                    elements.submitJobNote.textContent = "Analysis date is required for job submission.";
                    return;
                }
                if (!provider) {
                    setInspectionOutput("Provider presets are unavailable. Refresh the console and try again.", "error");
                    elements.submitJobNote.textContent = "Provider presets are unavailable. Refresh the console and try again.";
                    return;
                }

                const payload = {
                    request_id: elements.submitRequestIdInput.value.trim() || undefined,
                    ticker,
                    analysis_date: analysisDate,
                    config_overrides: {
                        llm_provider: provider.id,
                        deep_think_llm: elements.submitDeepModelSelect.value,
                        quick_think_llm: elements.submitQuickModelSelect.value,
                        backend_url: elements.submitBackendUrlInput.value.trim() || provider.backendUrl,
                    },
                };

                elements.submitJobButton.disabled = true;
                elements.submitJobReset.disabled = true;
                elements.submitJobNote.textContent = `Submitting ${ticker} with ${provider.label}...`;
                setInspectionOutput(`Submitting analysis job for ${ticker} with ${provider.label}...`);

                try {
                    const job = await fetchJson("/jobs", { method: "POST", body: payload });
                    elements.submitRequestIdInput.value = "";
                    elements.requestIdInput.value = job.request_id || "";
                    elements.jobIdInput.value = job.job_id || "";
                    elements.submitJobNote.textContent = `Queued ${job.ticker} with ${provider.label}. Request ${job.request_id} was copied to Direct Lookup; the submit form was reset to a fresh request id.`;
                    setInspectionOutput(JSON.stringify({ submittedPayload: payload, job }, null, 2));
                    connectJobsStream();
                    await refreshDashboard();
                } catch (error) {
                    const message = describeApiError(error);
                    elements.submitJobNote.textContent = `Job submission failed: ${message}`;
                    setInspectionOutput(`Job submission failed: ${message}`, "error");
                } finally {
                    elements.submitJobButton.disabled = false;
                    elements.submitJobReset.disabled = false;
                }
            }

            function statusChip(status) {
                const normalized = status || "unknown";
                return `<span class="status-chip status-chip--${escapeHtml(normalized)}">${escapeHtml(normalized)}</span>`;
            }

            function describeApiError(error) {
                if (!error) {
                    return "Unknown error";
                }
                if (typeof error === "string") {
                    return error;
                }
                const detail = error.data && error.data.detail ? error.data.detail : null;
                if (detail && typeof detail === "object" && detail.message) {
                    return detail.message;
                }
                if (typeof detail === "string") {
                    return detail;
                }
                if (error.data && error.data.message) {
                    return error.data.message;
                }
                if (error.status) {
                    return `HTTP ${error.status}`;
                }
                return "Unknown error";
            }

            async function fetchJson(url, options = {}) {
                const method = options.method || "GET";
                const headers = { Accept: "application/json" };
                if (options.body !== undefined) {
                    headers["Content-Type"] = "application/json";
                }
                if (options.admin && state.adminToken) {
                    headers["X-TradingAgents-Admin-Token"] = state.adminToken;
                }

                const response = await fetch(url, {
                    method,
                    headers,
                    body: options.body === undefined ? undefined : JSON.stringify(options.body),
                });
                const raw = await response.text();
                let data = null;
                if (raw) {
                    try {
                        data = JSON.parse(raw);
                    } catch (error) {
                        data = raw;
                    }
                }
                if (!response.ok) {
                    throw { status: response.status, data };
                }
                return data;
            }

            function renderStatusCounts(counts) {
                const entries = [
                    ["queued", counts.queued],
                    ["running", counts.running],
                    ["succeeded", counts.succeeded],
                    ["failed", counts.failed],
                    ["canceled", counts.canceled],
                ];
                elements.statusCounts.innerHTML = entries
                    .map(([label, value]) => `<span class="action-pill">${escapeHtml(label)}: ${compactNumber(value)}</span>`)
                    .join("");
            }

            function renderOverview(health, metrics, advisory) {
                const counts = metrics.job_status_counts;
                const activeJobs = counts.queued + counts.running;
                const queueMetrics = metrics.queue_metrics || {};
                const workerAdvice = advisory.worker_autoscaling || { recommended_workers: 0, reason_codes: [] };

                metricElements.mode.textContent = health.execution_mode || initialState.executionMode;
                metricElements.modeNote.textContent = `Service ${health.service || initialState.title} v${health.version || initialState.version}`;
                metricElements.dispatch.textContent = metrics.job_execution_backend === "process" && initialState.jobDispatchBackend === "local"
                    ? `${initialState.jobDispatchBackend}`
                    : (initialState.jobDispatchBackend || "local");
                metricElements.dispatchNote.textContent = `Ready ${compactNumber(queueMetrics.ready_depth || 0)} / inflight ${compactNumber(queueMetrics.inflight_depth || 0)}`;
                metricElements.execution.textContent = metrics.job_execution_backend || initialState.jobExecutionBackend;
                metricElements.executionNote.textContent = `Workers: ${compactNumber(metrics.job_workers || initialState.jobWorkers)}`;
                metricElements.jobsTotal.textContent = compactNumber(metrics.jobs_total);
                metricElements.jobsTotalNote.textContent = `Submitted ${compactNumber(metrics.jobs_submitted_total)} total`;
                metricElements.activeJobs.textContent = compactNumber(activeJobs);
                metricElements.activeJobsNote.textContent = `Queued ${compactNumber(counts.queued)} / running ${compactNumber(counts.running)}`;
                metricElements.readyDepth.textContent = compactNumber(queueMetrics.ready_depth || 0);
                metricElements.readyDepthNote.textContent = `Inflight ${compactNumber(queueMetrics.inflight_depth || 0)} / dead letter ${compactNumber(queueMetrics.dead_letter_depth || 0)}`;
                metricElements.failedJobs.textContent = compactNumber(counts.failed);
                metricElements.failedJobsNote.textContent = `Canceled ${compactNumber(counts.canceled)} / retries ${compactNumber(metrics.job_retries_total)}`;
                metricElements.workers.textContent = compactNumber(workerAdvice.recommended_workers || 0);
                metricElements.workersNote.textContent = workerAdvice.reason_codes && workerAdvice.reason_codes.length
                    ? workerAdvice.reason_codes.join(", ")
                    : "No scale-out pressure detected";

                renderStatusCounts(counts);
                elements.advisorySummary.textContent = `Recommended workers: ${workerAdvice.recommended_workers || 0} | target queue depth per worker: ${workerAdvice.target_queue_depth_per_worker || 0} | scale-out age threshold: ${workerAdvice.scale_out_ready_age_seconds || 0}s`;
            }

            function renderAlerts(advisory) {
                const alerts = advisory.alerts || [];
                if (!alerts.length) {
                    elements.alertList.innerHTML = '<div class="empty-state">No active advisory alerts.</div>';
                    return;
                }

                elements.alertList.innerHTML = alerts
                    .map((alert) => `
                        <article class="alert-item alert-item--${escapeHtml(alert.severity)}">
                            <div class="inline-actions">
                                <span class="badge badge--${alert.severity === "critical" ? "critical" : "warn"}">${escapeHtml(alert.code)}</span>
                                <span class="small">${escapeHtml(alert.severity)}</span>
                            </div>
                            <h3>${escapeHtml(alert.message)}</h3>
                            <p>Current: ${escapeHtml(alert.current_value ?? "-")} | Threshold: ${escapeHtml(alert.threshold ?? "-")}</p>
                        </article>
                    `)
                    .join("");
            }

            function renderJobs(jobList) {
                if (!jobList.items || !jobList.items.length) {
                    elements.jobsTableBody.innerHTML = '<tr><td colspan="7" class="empty-state">No jobs match the current filter.</td></tr>';
                    return;
                }

                elements.jobsTableBody.innerHTML = jobList.items
                    .map((job) => {
                        const canCancel = job.status === "queued" || job.status === "running";
                        return `
                            <tr>
                                <td>
                                    <div>${escapeHtml(formatTimestamp(job.created_at))}</div>
                                    <div class="small mono">${escapeHtml(shortId(job.job_id))}</div>
                                </td>
                                <td>
                                    <div>${escapeHtml(job.ticker)}</div>
                                    <div class="small">${escapeHtml(job.analysis_date)}</div>
                                </td>
                                <td>${statusChip(job.status)}</td>
                                <td>
                                    <div class="mono">${escapeHtml(shortId(job.request_id))}</div>
                                    <div class="small">${escapeHtml(job.request_id)}</div>
                                </td>
                                <td>${escapeHtml(String(job.attempt_count))}</td>
                                <td>${escapeHtml(formatDuration(job.duration_ms))}</td>
                                <td>
                                    <div class="action-row">
                                        <button class="button-ghost" type="button" data-action="inspect-job" data-job-id="${escapeHtml(job.job_id)}">Inspect</button>
                                        <button class="button-ghost" type="button" data-action="job-result" data-job-id="${escapeHtml(job.job_id)}">Result</button>
                                        <button class="button-primary" type="button" data-action="projection" data-request-id="${escapeHtml(job.request_id)}">Projection</button>
                                        ${canCancel ? `<button class="button-danger" type="button" data-action="cancel-job" data-job-id="${escapeHtml(job.job_id)}">Cancel</button>` : ""}
                                    </div>
                                </td>
                            </tr>
                        `;
                    })
                    .join("");
            }

            function renderDeadLetters(payload) {
                if (!payload || !payload.items || !payload.items.length) {
                    elements.deadLetterList.innerHTML = '<div class="empty-state">No dead-letter items reported for the current backend.</div>';
                    return;
                }

                elements.deadLetterList.innerHTML = payload.items
                    .map((item) => `
                        <article class="dead-letter-item">
                            <div class="inline-actions">
                                <span class="badge badge--critical">${escapeHtml(item.reason_code)}</span>
                                <span class="small mono">${escapeHtml(shortId(item.job_id))}</span>
                            </div>
                            <h3>${escapeHtml(item.reason_message)}</h3>
                            <p>Delivery count: ${escapeHtml(String(item.delivery_count || 0))} | Dead-lettered at: ${escapeHtml(formatTimestamp(item.dead_lettered_at))}</p>
                            <div class="action-row">
                                <button class="button-primary" type="button" data-action="retry-dead-letter" data-job-id="${escapeHtml(item.job_id)}">Retry</button>
                                <button class="button-danger" type="button" data-action="delete-dead-letter" data-job-id="${escapeHtml(item.job_id)}">Delete</button>
                            </div>
                        </article>
                    `)
                    .join("");
            }

            function buildJobsStreamUrl() {
                const jobsUrl = new URL("/jobs/events", window.location.origin);
                jobsUrl.searchParams.set("limit", String(state.jobLimit));
                if (state.jobStatusFilter !== "all") {
                    jobsUrl.searchParams.set("status", state.jobStatusFilter);
                }
                return jobsUrl.toString();
            }

            function renderDashboardSnapshot(snapshot) {
                const health = snapshot.health || {
                    status: "unknown",
                    service: initialState.title,
                    version: initialState.version,
                    execution_mode: initialState.executionMode,
                };
                const metrics = snapshot.metrics || {};
                const advisory = metrics.operational_advisory || {
                    alerts: [],
                    worker_autoscaling: {
                        recommended_workers: 0,
                        target_queue_depth_per_worker: 0,
                        scale_out_ready_age_seconds: 0,
                        reason_codes: [],
                    },
                };
                const jobs = snapshot.jobs || { items: [] };

                renderOverview(health, metrics, advisory);
                renderAlerts(advisory);
                renderJobs(jobs);

                setBadge(elements.servicePill, health.status === "ok" ? "ok" : "critical", `${health.service} ${health.status}`);
                setBadge(elements.refreshPill, "ok", `Live stream ${new Date().toLocaleTimeString()}`);
            }

            function disconnectJobsStream() {
                if (!state.jobsEventSource) {
                    return;
                }
                state.jobsEventSource.close();
                state.jobsEventSource = null;
            }

            function connectJobsStream() {
                if (!window.EventSource) {
                    return;
                }

                disconnectJobsStream();
                setBadge(elements.refreshPill, "neutral", "Connecting live stream");

                const eventSource = new EventSource(buildJobsStreamUrl());
                state.jobsEventSource = eventSource;

                eventSource.addEventListener("snapshot", (event) => {
                    if (state.jobsEventSource !== eventSource) {
                        return;
                    }
                    try {
                        renderDashboardSnapshot(JSON.parse(event.data));
                    } catch (error) {
                        setBadge(elements.refreshPill, "warn", "Live stream payload error");
                    }
                });

                eventSource.addEventListener("heartbeat", () => {
                    if (state.jobsEventSource !== eventSource) {
                        return;
                    }
                    setBadge(elements.refreshPill, "neutral", `Live stream ${new Date().toLocaleTimeString()}`);
                });

                eventSource.onerror = () => {
                    if (state.jobsEventSource !== eventSource) {
                        return;
                    }
                    setBadge(elements.refreshPill, "warn", "Live stream reconnecting");
                };
            }

            async function loadPayload(label, promiseFactory) {
                setInspectionOutput(`Loading ${label}...`);
                try {
                    const payload = await promiseFactory();
                    setInspectionOutput(JSON.stringify(payload, null, 2));
                } catch (error) {
                    setInspectionOutput(`${label} failed: ${describeApiError(error)}`, "error");
                }
            }

            async function refreshDashboard() {
                elements.refreshButton.disabled = true;
                setBadge(elements.refreshPill, "neutral", "Refreshing console");

                const jobsUrl = new URL("/jobs", window.location.origin);
                jobsUrl.searchParams.set("limit", String(state.jobLimit));
                if (state.jobStatusFilter !== "all") {
                    jobsUrl.searchParams.set("status", state.jobStatusFilter);
                }

                const tasks = [
                    fetchJson("/health"),
                    fetchJson("/metrics"),
                    fetchJson("/operations/advisory"),
                    fetchJson(jobsUrl.pathname + jobsUrl.search),
                ];
                const needsAdminToken = initialState.adminTokenConfigured && !state.adminToken;
                if (needsAdminToken) {
                    tasks.push(Promise.resolve({ skipped: true, reason: "admin token required" }));
                } else {
                    tasks.push(fetchJson("/jobs/dead-letter?limit=6", { admin: true }).catch((error) => ({ error })));
                }

                try {
                    const [health, metrics, advisory, jobs, deadLetters] = await Promise.all(tasks);
                    renderOverview(health, metrics, advisory);
                    renderAlerts(advisory);
                    renderJobs(jobs);

                    setBadge(elements.servicePill, health.status === "ok" ? "ok" : "critical", `${health.service} ${health.status}`);
                    setBadge(elements.refreshPill, "ok", `Last refresh ${new Date().toLocaleTimeString()}`);

                    if (needsAdminToken) {
                        elements.deadLetterList.innerHTML = '<div class="empty-state">Admin token is required to unlock dead-letter inspection on this service.</div>';
                    } else if (deadLetters && deadLetters.error) {
                        const status = deadLetters.error.status || 0;
                        if (status === 409) {
                            elements.deadLetterList.innerHTML = '<div class="empty-state">Dead-letter controls are not available for the current backend.</div>';
                        } else if (status === 401) {
                            elements.deadLetterList.innerHTML = '<div class="empty-state">Admin token rejected. Re-apply a valid token to view dead-letter data.</div>';
                        } else {
                            elements.deadLetterList.innerHTML = `<div class="empty-state">Dead-letter fetch failed: ${escapeHtml(describeApiError(deadLetters.error))}</div>`;
                        }
                    } else {
                        renderDeadLetters(deadLetters);
                    }
                } catch (error) {
                    setBadge(elements.servicePill, "critical", `Refresh failed: ${describeApiError(error)}`);
                    setBadge(elements.refreshPill, "critical", "Console refresh failed");
                    elements.jobsTableBody.innerHTML = `<tr><td colspan="7" class="empty-state">Refresh failed: ${escapeHtml(describeApiError(error))}</td></tr>`;
                    elements.alertList.innerHTML = `<div class="empty-state">Refresh failed: ${escapeHtml(describeApiError(error))}</div>`;
                } finally {
                    syncAdminTokenState();
                    elements.refreshButton.disabled = false;
                }
            }

            function syncAdminTokenState() {
                const hasToken = Boolean(state.adminToken);
                const tokenConfigured = initialState.adminTokenConfigured;
                if (hasToken) {
                    setBadge(elements.adminPill, "ok", "Admin controls unlocked for this tab");
                    elements.adminTokenNote.textContent = "Admin token is active in sessionStorage for this browser tab only.";
                } else if (tokenConfigured) {
                    setBadge(elements.adminPill, "warn", "Admin controls locked until token is provided");
                    elements.adminTokenNote.textContent = "This service is token-protected. Paste the admin token to unlock dead-letter controls.";
                } else {
                    setBadge(elements.adminPill, "neutral", "Admin token not configured on the service");
                    elements.adminTokenNote.textContent = "This service does not currently require an admin token for admin-only endpoints.";
                }
            }

            async function handleJobsTableClick(event) {
                const button = event.target.closest("button[data-action]");
                if (!button) {
                    return;
                }
                const action = button.dataset.action;
                const jobId = button.dataset.jobId;
                const requestId = button.dataset.requestId;

                if (action === "inspect-job" && jobId) {
                    await loadPayload(`inspection for ${jobId}`, () => fetchJson(`/jobs/${encodeURIComponent(jobId)}/inspection`));
                    return;
                }
                if (action === "job-result" && jobId) {
                    await loadPayload(`result for ${jobId}`, () => fetchJson(`/jobs/${encodeURIComponent(jobId)}/result`));
                    return;
                }
                if (action === "projection" && requestId) {
                    await loadPayload(`projection for ${requestId}`, () => fetchJson(`/jobs/by-request/${encodeURIComponent(requestId)}/stock-result`));
                    return;
                }
                if (action === "cancel-job" && jobId) {
                    await loadPayload(`cancel for ${jobId}`, async () => {
                        const payload = await fetchJson(`/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
                        await refreshDashboard();
                        return payload;
                    });
                }
            }

            async function handleDeadLetterClick(event) {
                const button = event.target.closest("button[data-action]");
                if (!button) {
                    return;
                }
                const jobId = button.dataset.jobId;
                if (!jobId) {
                    return;
                }
                if (button.dataset.action === "retry-dead-letter") {
                    await loadPayload(`dead-letter retry for ${jobId}`, async () => {
                        const payload = await fetchJson(`/jobs/dead-letter/${encodeURIComponent(jobId)}/retry`, { method: "POST", admin: true });
                        await refreshDashboard();
                        return payload;
                    });
                    return;
                }
                if (button.dataset.action === "delete-dead-letter") {
                    await loadPayload(`dead-letter delete for ${jobId}`, async () => {
                        const payload = await fetchJson(`/jobs/dead-letter/${encodeURIComponent(jobId)}`, { method: "DELETE", admin: true });
                        await refreshDashboard();
                        return payload;
                    });
                }
            }

            function readLookupValue(element, label) {
                const value = element.value.trim();
                if (!value) {
                    setInspectionOutput(`${label} is required for this lookup.`, "error");
                    return null;
                }
                return value;
            }

            elements.refreshButton.addEventListener("click", () => {
                connectJobsStream();
                refreshDashboard();
            });
            elements.jobStatusFilter.addEventListener("change", () => {
                state.jobStatusFilter = elements.jobStatusFilter.value;
                connectJobsStream();
                refreshDashboard();
            });
            elements.jobLimitFilter.addEventListener("change", () => {
                state.jobLimit = Number(elements.jobLimitFilter.value || 12);
                connectJobsStream();
                refreshDashboard();
            });
            elements.jobsTableBody.addEventListener("click", handleJobsTableClick);
            elements.deadLetterList.addEventListener("click", handleDeadLetterClick);
            elements.adminTokenApply.addEventListener("click", () => {
                state.adminToken = elements.adminTokenInput.value.trim();
                if (state.adminToken) {
                    window.sessionStorage.setItem("tradingagents-admin-token", state.adminToken);
                } else {
                    window.sessionStorage.removeItem("tradingagents-admin-token");
                }
                syncAdminTokenState();
                refreshDashboard();
            });
            elements.adminTokenClear.addEventListener("click", () => {
                state.adminToken = "";
                elements.adminTokenInput.value = "";
                window.sessionStorage.removeItem("tradingagents-admin-token");
                syncAdminTokenState();
                refreshDashboard();
            });
            elements.submitProviderSelect.addEventListener("change", () => {
                syncSubmitProviderControls(true);
            });
            elements.submitJobButton.addEventListener("click", submitAnalysisJob);
            elements.submitJobReset.addEventListener("click", resetSubmitForm);
            document.getElementById("lookup-request-job").addEventListener("click", async () => {
                const requestId = readLookupValue(elements.requestIdInput, "request_id");
                if (!requestId) {
                    return;
                }
                await loadPayload(`job for ${requestId}`, () => fetchJson(`/jobs/by-request/${encodeURIComponent(requestId)}`));
            });
            document.getElementById("lookup-request-projection").addEventListener("click", async () => {
                const requestId = readLookupValue(elements.requestIdInput, "request_id");
                if (!requestId) {
                    return;
                }
                await loadPayload(`stock projection for ${requestId}`, () => fetchJson(`/jobs/by-request/${encodeURIComponent(requestId)}/stock-result`));
            });
            document.getElementById("lookup-job-inspection").addEventListener("click", async () => {
                const jobId = readLookupValue(elements.jobIdInput, "job_id");
                if (!jobId) {
                    return;
                }
                await loadPayload(`inspection for ${jobId}`, () => fetchJson(`/jobs/${encodeURIComponent(jobId)}/inspection`));
            });
            document.getElementById("lookup-job-result").addEventListener("click", async () => {
                const jobId = readLookupValue(elements.jobIdInput, "job_id");
                if (!jobId) {
                    return;
                }
                await loadPayload(`result for ${jobId}`, () => fetchJson(`/jobs/${encodeURIComponent(jobId)}/result`));
            });

            syncAdminTokenState();
            connectJobsStream();
            refreshDashboard();
            state.refreshTimer = window.setInterval(refreshDashboard, 15000);
            window.addEventListener("beforeunload", disconnectJobsStream);
        </script>
    </body>
</html>
"""
    return (
        page.replace("__TITLE__", escape(settings.title))
        .replace("__EXECUTION_MODE__", escape(settings.execution_mode))
        .replace("__JOB_DISPATCH_BACKEND__", escape(settings.job_dispatch_backend))
        .replace("__JOB_EXECUTION_BACKEND__", escape(settings.job_execution_backend))
        .replace("__JOB_WORKERS__", escape(str(settings.job_workers)))
        .replace("__INITIAL_STATE__", initial_state)
    )


def _raise_http_error(error: ServiceError) -> None:
    raise HTTPException(
        status_code=error.status_code,
        detail=error.to_error_response().model_dump(),
    )


def _require_admin_token(settings: ServiceSettings, provided_token: str | None) -> None:
    expected_token = settings.admin_token
    if expected_token is None:
        return

    if provided_token != expected_token:
        _raise_http_error(
            ServiceError(
                status_code=401,
                code="admin_auth_required",
                message="valid admin token required for this endpoint",
                retryable=False,
            )
        )


def create_app(
    settings: ServiceSettings | None = None,
    *,
    dependency_module: object | None = None,
) -> FastAPI:
    dependencies = dependency_module or sys.modules[__name__]
    get_service_settings = dependencies.get_service_settings
    build_runtime_config = dependencies.build_runtime_config
    _execute_analysis = dependencies._execute_analysis
    ServiceError = dependencies.ServiceError
    to_service_error = dependencies.to_service_error
    ExecutionTraceArtifactManager = dependencies.ExecutionTraceArtifactManager
    SQLiteJobStore = dependencies.SQLiteJobStore
    JobManager = dependencies.JobManager
    MetricsStore = dependencies.MetricsStore
    PROMETHEUS_CONTENT_TYPE = dependencies.PROMETHEUS_CONTENT_TYPE
    log_event = dependencies.log_event
    render_prometheus_metrics = dependencies.render_prometheus_metrics
    build_operational_advisory = dependencies.build_operational_advisory
    JobReportArtifactManager = dependencies.JobReportArtifactManager
    REPORT_HTML_CONTENT_TYPE = dependencies.REPORT_HTML_CONTENT_TYPE
    REPORT_MARKDOWN_CONTENT_TYPE = dependencies.REPORT_MARKDOWN_CONTENT_TYPE
    TERMINAL_JOB_STATUSES = dependencies.TERMINAL_JOB_STATUSES
    build_report_translation_context = dependencies.build_report_translation_context
    build_stock_projection = dependencies.build_stock_projection
    render_markdown_document_html = dependencies.render_markdown_document_html
    render_job_report_html = dependencies.render_job_report_html
    strip_think_blocks = dependencies.strip_think_blocks
    RedisMetricsStore = dependencies.RedisMetricsStore
    RedisJobQueue = dependencies.RedisJobQueue
    RedisQueueJobManager = dependencies.RedisQueueJobManager
    RedisJobStore = dependencies.RedisJobStore
    ResultWebhookConfig = dependencies.ResultWebhookConfig
    ResultWebhookNotifier = dependencies.ResultWebhookNotifier
    SQLiteMetricsStore = dependencies.SQLiteMetricsStore
    SQLiteQueueJobManager = dependencies.SQLiteQueueJobManager
    create_video_studio_package = dependencies.create_video_studio_package
    download_video_studio_remote_candidate = dependencies.download_video_studio_remote_candidate
    discover_video_packages = dependencies.discover_video_packages
    load_video_studio_package = dependencies.load_video_studio_package
    render_video_studio_package = dependencies.render_video_studio_package
    render_video_studio_page = dependencies.render_video_studio_page
    resolve_video_studio_media_response = dependencies.resolve_video_studio_media_response
    save_video_studio_shot_overrides = dependencies.save_video_studio_shot_overrides
    save_video_studio_material_selection = dependencies.save_video_studio_material_selection
    search_video_studio_remote_candidates = dependencies.search_video_studio_remote_candidates
    settings = settings or get_service_settings()
    report_artifact_manager = JobReportArtifactManager(settings.report_artifacts_dir)
    execution_trace_manager = ExecutionTraceArtifactManager(settings.report_artifacts_dir)
    result_webhook_notifier = (
        ResultWebhookNotifier(
            config=ResultWebhookConfig(
                webhook_url=settings.result_webhook_url,
                timeout_seconds=settings.result_webhook_timeout_seconds,
                auth_token=settings.result_webhook_auth_token,
            ),
            report_artifact_manager=report_artifact_manager,
            include_full_result_payload=False,
        )
        if settings.result_webhook_url is not None
        else None
    )

    def current_queue_metrics() -> QueueMetrics:
        queue_metrics_getter = getattr(job_manager, "queue_metrics", None)
        if queue_metrics_getter is None:
            return QueueMetrics()
        return queue_metrics_getter()

    def build_stats_snapshot() -> ServiceStatsResponse:
        snapshot = metrics_store.snapshot(
            service=settings.title,
            version=settings.version,
            concurrency_limit=settings.max_concurrent_sync_analyses,
            job_execution_backend=settings.job_execution_backend,
            job_workers=settings.job_workers,
            job_max_retries=settings.job_max_retries,
            job_timeout_seconds=settings.job_timeout_seconds,
            job_retention_seconds=settings.job_retention_seconds,
            job_status_counts=job_manager.status_counts(),
            jobs_total=job_manager.total_jobs(),
            queue_metrics=current_queue_metrics(),
        )
        advisory = build_operational_advisory(
            queue_metrics=snapshot.queue_metrics,
            settings=settings,
        )
        return snapshot.model_copy(
            update={
                "execution_mode": settings.execution_mode,
                "operational_advisory": advisory,
            }
        )

    def set_job_result_response_status(response: Response, job_status: JobStatus) -> None:
        if job_status in {"queued", "running"}:
            response.status_code = status.HTTP_202_ACCEPTED
        elif job_status in {"failed", "canceled"}:
            response.status_code = status.HTTP_409_CONFLICT

    if settings.job_dispatch_backend == "sqlite" and settings.job_store_path:
        metrics_store = SQLiteMetricsStore(
            settings.job_store_path,
            settings.metrics_history_size,
        )
        job_store = SQLiteJobStore(settings.job_store_path)
    elif settings.job_dispatch_backend == "redis":
        metrics_store = RedisMetricsStore.from_url(
            settings.redis_url,
            settings.redis_queue_name,
            settings.metrics_history_size,
        )
        job_store = RedisJobStore.from_url(
            settings.redis_url,
            settings.redis_queue_name,
        )
    else:
        metrics_store = MetricsStore(settings.metrics_history_size)
        job_store = (
            SQLiteJobStore(settings.job_store_path)
            if settings.job_store_path
            else None
        )
    analyze_slots = threading.BoundedSemaphore(settings.max_concurrent_sync_analyses)
    if settings.job_dispatch_backend == "sqlite":
        if job_store is None:
            raise ValueError(
                "TRADINGAGENTS_SERVICE_JOB_STORE_PATH must be set when TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=sqlite"
            )
        job_manager = SQLiteQueueJobManager(
            job_store=job_store,
            metrics_store=metrics_store,
            execution_backend=settings.job_execution_backend,
            retention_seconds=settings.job_retention_seconds,
            result_webhook_notifier=result_webhook_notifier,
        )
    elif settings.job_dispatch_backend == "redis":
        job_manager = RedisQueueJobManager(
            job_store=job_store,
            job_queue=RedisJobQueue.from_url(
                settings.redis_url,
                settings.redis_queue_name,
            ),
            metrics_store=metrics_store,
            execution_backend=settings.job_execution_backend,
            retention_seconds=settings.job_retention_seconds,
            result_webhook_notifier=result_webhook_notifier,
        )
    else:
        job_manager = JobManager(
            lambda request: _execute_analysis(request, metrics_store=metrics_store, source="job"),
            max_workers=settings.job_workers,
            max_retries=settings.job_max_retries,
            metrics_store=metrics_store,
            job_store=job_store,
            execution_backend=settings.job_execution_backend,
            job_timeout_seconds=settings.job_timeout_seconds,
            retention_seconds=settings.job_retention_seconds,
            result_webhook_notifier=result_webhook_notifier,
            report_artifact_manager=report_artifact_manager,
            report_translation_enabled=settings.report_translation_enabled,
        )

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        try:
            yield
        finally:
            job_manager.shutdown()

    application = FastAPI(
        title=settings.title,
        version=settings.version,
        summary="HTTP service wrapper for TradingAgents analysis workflows.",
        description=(
            "First service skeleton for running TradingAgents through a stable HTTP API. "
            "This version exposes health checks, structured metrics, synchronous analysis, "
            "and configurable async job execution for internal integration work."
        ),
        lifespan=lifespan,
    )
    application.state.settings = settings
    application.state.job_manager = job_manager
    application.state.metrics_store = metrics_store
    application.state.report_artifact_manager = report_artifact_manager
    application.state.execution_trace_manager = execution_trace_manager
    runtime_reports_dir = (Path.cwd() / "runtime_reports").resolve()

    def build_stock_projection_response(
        payload: JobResultResponse,
        include_full_result_payload: bool,
    ) -> StockAnalysisProjection:
        return build_stock_projection(
            job=payload.job,
            result=payload.result,
            report_artifact_manager=report_artifact_manager,
            include_full_result_payload=include_full_result_payload,
        )

    def build_analyst_catalog_response() -> AnalystCatalogResponse:
        return AnalystCatalogResponse(
            items=[
                AnalystCatalogEntry(
                    name=definition.name,
                    label=definition.label,
                    description=definition.description,
                    report_field=definition.report_field,
                    order=index,
                )
                for index, definition in enumerate(list_analyst_definitions(), start=1)
            ],
            default_selected_analysts=default_selected_analysts(),
        )

    def build_job_stream_snapshot(
        *,
        request_id: str | None,
        job_status: JobStatus | None,
        limit: int,
    ) -> dict[str, object]:
        return {
            "generated_at": _utc_now_iso(),
            "filters": {
                "request_id": request_id,
                "status": job_status,
                "limit": limit,
            },
            "health": HealthResponse(
                status="ok",
                service=settings.title,
                version=settings.version,
                execution_mode=settings.execution_mode,
            ).model_dump(mode="json"),
            "metrics": build_stats_snapshot().model_dump(mode="json"),
            "jobs": job_manager.list_jobs(
                request_id=request_id,
                status=job_status,
                limit=limit,
            ).model_dump(mode="json"),
        }

    @application.get("/", tags=["system"], include_in_schema=False)
    async def root(request: Request) -> Response:
        accept_header = request.headers.get("accept", "")
        if "application/json" in accept_header and "text/html" not in accept_header:
            return JSONResponse(
                {
                    "service": settings.title,
                    "version": settings.version,
                    "status": "ok",
                    "execution_mode": settings.execution_mode,
                    "health_url": "/health",
                    "docs_url": "/docs",
                    "admin_url": "/admin",
                    "library_url": "/library",
                    "studio_url": "/studio/video",
                }
            )
        return HTMLResponse(_render_root_page(settings))

    @application.get("/admin", tags=["system"], include_in_schema=False)
    async def admin_console() -> HTMLResponse:
        return HTMLResponse(_render_root_page(settings))

    # ── Report-bundle upgrade pipeline ──────────────────────────────────────
    _upgrade_progress: dict[str, object] = {
        "status": "idle",
        "total": 0,
        "upgraded": 0,
        "failed": 0,
        "skipped": 0,
        "started_at": None,
        "finished_at": None,
        "error": None,
    }
    _upgrade_lock = threading.Lock()

    @application.post("/admin/upgrade-reports", tags=["admin"])
    async def upgrade_reports_start(
        concurrency: int = Query(default=2, ge=1, le=5, description="Parallel LLM calls (1-5)"),
        provider: str | None = Query(default=None, description="Override refinement provider (e.g. minimax)"),
        model: str | None = Query(default=None, description="Override refinement model (e.g. MiniMax-M2.5)"),
        retranslate: bool = Query(default=False, description="Also re-translate v3 bundles that are missing Chinese"),
    ) -> JSONResponse:
        """Start an LLM-refinement pass over all stored report bundles.

        Bundles that already carry a v3 marker are skipped.  Poll
        ``GET /admin/upgrade-reports/status`` for live progress.
        Returns 409 if an upgrade is already running.

        Use ``provider=minimax&model=MiniMax-M2.5`` to force MiniMax on all bundles
        regardless of the provider they were originally analyzed with.
        """
        with _upgrade_lock:
            if _upgrade_progress["status"] == "running":
                return JSONResponse(
                    {"status": "already_running", "message": "An upgrade is already in progress."},
                    status_code=409,
                )
            _upgrade_progress.update(
                status="running",
                total=0,
                upgraded=0,
                failed=0,
                skipped=0,
                started_at=_utc_now_iso(),
                finished_at=None,
                error=None,
            )

        from tradingagents.reports.runtime import ReportTranslationContext as _RTC
        override_ctx: _RTC | None = None
        if provider and model:
            override_ctx = _RTC(provider=provider, model=model)
        # Also use the same provider for translation when we're forcing a specific one.
        translation_override_ctx: _RTC | None = None
        if provider and model:
            translation_override_ctx = _RTC(provider=provider, model=model)

        def _on_progress(bundle_id: str, ok: bool, err: str | None) -> None:
            with _upgrade_lock:
                if ok:
                    _upgrade_progress["upgraded"] = int(_upgrade_progress["upgraded"]) + 1
                else:
                    _upgrade_progress["failed"] = int(_upgrade_progress["failed"]) + 1

        def _run() -> None:
            try:
                result = report_artifact_manager.upgrade_all_bundles(
                    concurrency=concurrency,
                    on_progress=_on_progress,
                    refinement_context=override_ctx,
                    translation_context_override=translation_override_ctx,
                    retranslate=retranslate,
                )
                with _upgrade_lock:
                    _upgrade_progress.update(
                        status="done",
                        total=result["total"],
                        upgraded=result["upgraded"],
                        failed=result["failed"],
                        skipped=result["skipped"],
                        finished_at=_utc_now_iso(),
                    )
            except Exception as exc:
                with _upgrade_lock:
                    _upgrade_progress.update(
                        status="done",
                        error=f"{type(exc).__name__}: {exc}",
                        finished_at=_utc_now_iso(),
                    )

        threading.Thread(target=_run, daemon=True, name="bundle-upgrade").start()
        return JSONResponse(
            {
                "status": "started",
                "concurrency": concurrency,
                "refinement_provider": provider or "per-bundle",
                "refinement_model": model or "per-bundle",
                "message": f"Upgrade started with concurrency={concurrency}. Poll /admin/upgrade-reports/status.",
            },
            status_code=202,
        )

    @application.get("/admin/upgrade-reports/status", tags=["admin"])
    async def upgrade_reports_status() -> JSONResponse:
        """Return the current state of the running (or most recent) bundle upgrade."""
        with _upgrade_lock:
            return JSONResponse(dict(_upgrade_progress))

    # ────────────────────────────────────────────────────────────────────────

    @application.get("/library", tags=["system"], include_in_schema=False)
    async def asset_library_console() -> HTMLResponse:
        return HTMLResponse(render_asset_library_page(settings))

    @application.get("/library/api/collections", tags=["library"])
    async def asset_library_payload() -> JSONResponse:
        payload = await run_in_threadpool(build_asset_library_payload, settings)
        return JSONResponse(payload)

    @application.get("/library/api/report-bundles/{bundle_id}/file", tags=["library"], include_in_schema=False)
    async def asset_library_report_bundle_file(
        bundle_id: str,
        path: str = Query(...),
    ) -> FileResponse:
        try:
            return await run_in_threadpool(
                resolve_report_bundle_file_response,
                settings,
                bundle_id=bundle_id,
                relative_path=path,
            )
        except ServiceError as exc:
            _raise_http_error(exc)

    @application.get("/studio/video", tags=["video"], include_in_schema=False)
    async def video_studio_console() -> HTMLResponse:
        return HTMLResponse(render_video_studio_page(settings))

    @application.get("/studio/video/api/packages", tags=["video"])
    async def video_studio_packages() -> JSONResponse:
        return JSONResponse(await run_in_threadpool(discover_video_packages, settings))

    @application.get("/studio/video/api/package", tags=["video"])
    async def video_studio_package(package_dir: str = Query(...)) -> JSONResponse:
        try:
            payload = await run_in_threadpool(load_video_studio_package, settings, package_dir)
        except ServiceError as exc:
            _raise_http_error(exc)
        return JSONResponse(payload)

    @application.post("/studio/video/api/create-package", tags=["video"])
    async def video_studio_create_package(
        payload: dict[str, object],
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JSONResponse:
        _require_admin_token(settings, admin_token)
        try:
            response_payload = await run_in_threadpool(
                create_video_studio_package,
                settings,
                report_path=str(payload.get("reportPath") or ""),
                output_dir=(str(payload.get("outputDir") or "").strip() or None),
                service_base_url=(str(payload.get("serviceBaseUrl") or "").strip() or None),
                target_minutes=float(payload.get("targetMinutes") or 7.25),
                shot_density=str(payload.get("shotDensity") or "detailed"),
                render_template=str(payload.get("renderTemplate") or "editorial_v1"),
                tts_provider=str(payload.get("ttsProvider") or "silent"),
                prepare_render_assets=bool(payload.get("prepareRenderAssets", True)),
                overwrite=bool(payload.get("overwrite", False)),
            )
        except ServiceError as exc:
            _raise_http_error(exc)
        except (TypeError, ValueError):
            _raise_http_error(
                ServiceError(
                    status_code=400,
                    code="video_create_package_invalid",
                    message="reportPath, targetMinutes, shotDensity, or outputDir are invalid",
                    retryable=False,
                )
            )
        return JSONResponse(response_payload)

    @application.get("/studio/video/api/media", include_in_schema=False)
    async def video_studio_media(
        package_dir: str = Query(...),
        relative_path: str = Query(...),
    ) -> FileResponse:
        try:
            return await run_in_threadpool(
                resolve_video_studio_media_response,
                settings,
                package_dir=package_dir,
                relative_path=relative_path,
            )
        except ServiceError as exc:
            _raise_http_error(exc)

    @application.post("/studio/video/api/material-selection", tags=["video"])
    async def video_studio_material_selection(
        payload: dict[str, object],
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JSONResponse:
        _require_admin_token(settings, admin_token)
        try:
            response_payload = await run_in_threadpool(
                save_video_studio_material_selection,
                settings,
                package_dir=str(payload.get("packageDir") or ""),
                scene_index=int(payload.get("sceneIndex") or 0),
                shot_index=int(payload.get("shotIndex") or 0),
                material_relative_path=(
                    str(payload.get("materialRelativePath")).strip()
                    if payload.get("materialRelativePath") not in {None, ""}
                    else None
                ),
            )
        except ServiceError as exc:
            _raise_http_error(exc)
        except (TypeError, ValueError):
            _raise_http_error(
                ServiceError(
                    status_code=400,
                    code="video_material_selection_invalid",
                    message="sceneIndex, shotIndex, and materialRelativePath are invalid",
                    retryable=False,
                )
            )
        return JSONResponse(response_payload)

    @application.post("/studio/video/api/shot-overrides", tags=["video"])
    async def video_studio_shot_overrides(
        payload: dict[str, object],
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JSONResponse:
        _require_admin_token(settings, admin_token)
        try:
            response_payload = await run_in_threadpool(
                save_video_studio_shot_overrides,
                settings,
                package_dir=str(payload.get("packageDir") or ""),
                scene_index=int(payload.get("sceneIndex") or 0),
                shot_index=int(payload.get("shotIndex") or 0),
                overrides=dict(payload.get("overrides") or {}),
            )
        except ServiceError as exc:
            _raise_http_error(exc)
        except (TypeError, ValueError):
            _raise_http_error(
                ServiceError(
                    status_code=400,
                    code="video_shot_overrides_invalid",
                    message="sceneIndex, shotIndex, and overrides are invalid",
                    retryable=False,
                )
            )
        return JSONResponse(response_payload)

    @application.get("/studio/video/api/remote-search", tags=["video"])
    async def video_studio_remote_search(
        package_dir: str = Query(...),
        scene_index: int = Query(...),
        shot_index: int = Query(...),
        provider: str = Query(default="wikimedia"),
        query: str | None = Query(default=None),
        limit: int = Query(default=12),
    ) -> JSONResponse:
        try:
            payload = await run_in_threadpool(
                search_video_studio_remote_candidates,
                settings,
                package_dir=package_dir,
                scene_index=scene_index,
                shot_index=shot_index,
                provider=provider,
                query=query,
                limit=limit,
            )
        except ServiceError as exc:
            _raise_http_error(exc)
        return JSONResponse(payload)

    @application.post("/studio/video/api/remote-download", tags=["video"])
    async def video_studio_remote_download(
        payload: dict[str, object],
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JSONResponse:
        _require_admin_token(settings, admin_token)
        try:
            response_payload = await run_in_threadpool(
                download_video_studio_remote_candidate,
                settings,
                package_dir=str(payload.get("packageDir") or ""),
                scene_index=int(payload.get("sceneIndex") or 0),
                shot_index=int(payload.get("shotIndex") or 0),
                candidate_payload=dict(payload.get("candidate") or {}),
                auto_select=bool(payload.get("autoSelect", True)),
            )
        except ServiceError as exc:
            _raise_http_error(exc)
        except (TypeError, ValueError):
            _raise_http_error(
                ServiceError(
                    status_code=400,
                    code="video_remote_download_invalid",
                    message="packageDir, sceneIndex, shotIndex, and candidate are invalid",
                    retryable=False,
                )
            )
        return JSONResponse(response_payload)

    @application.post("/studio/video/api/render", tags=["video"])
    async def video_studio_render(
        payload: dict[str, object],
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JSONResponse:
        _require_admin_token(settings, admin_token)
        try:
            response_payload = await run_in_threadpool(
                render_video_studio_package,
                settings,
                package_dir=str(payload.get("packageDir") or ""),
            )
        except ServiceError as exc:
            _raise_http_error(exc)
        return JSONResponse(response_payload)

    @application.get("/favicon.ico", include_in_schema=False)
    async def favicon() -> Response:
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @application.get("/sw.js", include_in_schema=False)
    async def service_worker() -> Response:
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @application.get("/health", response_model=HealthResponse, tags=["system"])
    async def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            service=settings.title,
            version=settings.version,
            execution_mode=settings.execution_mode,
        )

    @application.get("/metrics", response_model=ServiceStatsResponse, tags=["system"])
    async def metrics() -> ServiceStatsResponse:
        return await run_in_threadpool(build_stats_snapshot)

    @application.get(
        "/operations/advisory",
        response_model=OperationalAdvisory,
        tags=["system"],
    )
    async def operational_advisory() -> OperationalAdvisory:
        snapshot = await run_in_threadpool(build_stats_snapshot)
        return snapshot.operational_advisory or build_operational_advisory(
            queue_metrics=snapshot.queue_metrics,
            settings=settings,
        )

    @application.get(
        "/metrics/prometheus",
        response_class=PlainTextResponse,
        tags=["system"],
    )
    async def prometheus_metrics() -> PlainTextResponse:
        snapshot = await run_in_threadpool(build_stats_snapshot)
        payload = await run_in_threadpool(render_prometheus_metrics, snapshot)
        return PlainTextResponse(payload, media_type=PROMETHEUS_CONTENT_TYPE)

    @application.post("/analyze", response_model=AnalyzeResponse, tags=["analysis"])
    async def analyze(request: AnalyzeRequest, response: Response) -> AnalyzeResponse:
        normalized_request = request.model_copy(
            update={"request_id": request.request_id or uuid4().hex}
        )
        response.headers["x-request-id"] = normalized_request.request_id or ""

        if not analyze_slots.acquire(blocking=False):
            busy_error = ServiceError(
                status_code=429,
                code="sync_capacity_reached",
                message="Too many concurrent synchronous analyses are running.",
                request_id=normalized_request.request_id,
                retryable=True,
            )
            metrics_store.record_busy_rejection(busy_error.code)
            log_event(
                logger,
                logging.WARNING,
                "analysis_rejected",
                request_id=normalized_request.request_id,
                ticker=normalized_request.ticker,
                error_code=busy_error.code,
            )
            _raise_http_error(busy_error)

        try:
            return await run_in_threadpool(
                _execute_analysis,
                normalized_request,
                metrics_store,
                "sync",
            )
        except ServiceError as exc:
            _raise_http_error(exc)
        finally:
            analyze_slots.release()

    @application.get(
        "/analysis/analysts",
        response_model=AnalystCatalogResponse,
        tags=["analysis"],
    )
    async def list_analysts() -> AnalystCatalogResponse:
        return build_analyst_catalog_response()

    @application.post(
        "/jobs",
        response_model=AnalysisJob,
        status_code=status.HTTP_202_ACCEPTED,
        tags=["jobs"],
    )
    async def submit_job(request: AnalyzeRequest, response: Response) -> AnalysisJob:
        normalized_request = request.model_copy(
            update={"request_id": request.request_id or uuid4().hex}
        )
        response.headers["x-request-id"] = normalized_request.request_id or ""
        return await run_in_threadpool(job_manager.submit, normalized_request)

    @application.get("/jobs", response_model=JobListResponse, tags=["jobs"])
    async def list_jobs(
        request_id: str | None = None,
        job_status: JobStatus | None = Query(default=None, alias="status"),
        limit: int = Query(default=20, ge=1, le=200),
    ) -> JobListResponse:
        return await run_in_threadpool(job_manager.list_jobs, request_id, job_status, limit)

    @application.get(
        "/jobs/events",
        response_class=StreamingResponse,
        tags=["jobs"],
    )
    async def stream_jobs(
        request: Request,
        request_id: str | None = None,
        job_status: JobStatus | None = Query(default=None, alias="status"),
        limit: int = Query(default=20, ge=1, le=200),
        poll_interval_ms: int = Query(default=1000, ge=250, le=10000),
    ) -> StreamingResponse:
        async def event_generator():
            previous_snapshot = ""
            last_emit_monotonic = 0.0
            heartbeat_interval = max(5.0, poll_interval_ms / 1000.0 * 3.0)

            yield "retry: 2000\n\n"

            while True:
                if await request.is_disconnected():
                    break

                snapshot = await run_in_threadpool(
                    build_job_stream_snapshot,
                    request_id=request_id,
                    job_status=job_status,
                    limit=limit,
                )
                encoded_snapshot = json.dumps(
                    snapshot,
                    separators=(",", ":"),
                    sort_keys=True,
                )

                if encoded_snapshot != previous_snapshot:
                    previous_snapshot = encoded_snapshot
                    last_emit_monotonic = time.monotonic()
                    yield f"event: snapshot\ndata: {encoded_snapshot}\n\n"

                    job_items = snapshot.get("jobs", {}).get("items", [])
                    if (
                        request_id is not None
                        and len(job_items) == 1
                        and job_items[0].get("request_id") == request_id
                        and job_items[0].get("status") in TERMINAL_JOB_STATUSES
                    ):
                        break
                elif time.monotonic() - last_emit_monotonic >= heartbeat_interval:
                    last_emit_monotonic = time.monotonic()
                    yield _format_sse_message(
                        "heartbeat",
                        {
                            "generated_at": _utc_now_iso(),
                            "filters": {
                                "request_id": request_id,
                                "status": job_status,
                                "limit": limit,
                            },
                        },
                    )

                await asyncio.sleep(poll_interval_ms / 1000.0)

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @application.post("/jobs/prune", response_model=JobPruneResponse, tags=["jobs"])
    async def prune_jobs(
        older_than_seconds: int = Query(default=0, ge=0),
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JobPruneResponse:
        _require_admin_token(settings, admin_token)
        return await run_in_threadpool(job_manager.prune_jobs, older_than_seconds)

    @application.get(
        "/jobs/dead-letter",
        response_model=DeadLetterListResponse,
        tags=["jobs"],
    )
    async def list_dead_letter_jobs(
        limit: int = Query(default=20, ge=1, le=200),
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> DeadLetterListResponse:
        _require_admin_token(settings, admin_token)
        list_dead_letters = getattr(job_manager, "list_dead_letters", None)
        if list_dead_letters is None:
            return DeadLetterListResponse(items=[], total=0, limit=limit)
        return await run_in_threadpool(list_dead_letters, limit)

    @application.post(
        "/jobs/dead-letter/retry",
        response_model=DeadLetterRetryBatchResponse,
        tags=["jobs"],
    )
    async def retry_dead_letter_jobs(
        batch_request: DeadLetterRetryBatchRequest | None = None,
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> DeadLetterRetryBatchResponse:
        _require_admin_token(settings, admin_token)
        retry_dead_letters = getattr(job_manager, "retry_dead_letters", None)
        if retry_dead_letters is None:
            _raise_http_error(
                ServiceError(
                    status_code=409,
                    code="dead_letter_not_supported",
                    message="dead-letter batch retry is only available when Redis dispatch is enabled",
                    retryable=False,
                )
            )
        request_payload = batch_request or DeadLetterRetryBatchRequest()
        return await run_in_threadpool(
            retry_dead_letters,
            request_payload.job_ids,
            request_payload.limit,
        )

    @application.get(
        "/jobs/dead-letter/{job_id}",
        response_model=DeadLetterEntry,
        tags=["jobs"],
    )
    async def get_dead_letter_job(
        job_id: str,
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> DeadLetterEntry:
        _require_admin_token(settings, admin_token)
        get_dead_letter = getattr(job_manager, "get_dead_letter", None)
        if get_dead_letter is None:
            _raise_http_error(
                ServiceError(
                    status_code=409,
                    code="dead_letter_not_supported",
                    message="dead-letter inspection is only available when Redis dispatch is enabled",
                    retryable=False,
                )
            )
        try:
            return await run_in_threadpool(get_dead_letter, job_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="dead-letter job not found",
                    retryable=False,
                )
            )

    @application.delete(
        "/jobs/dead-letter/{job_id}",
        response_model=JobDeletionResponse,
        tags=["jobs"],
    )
    async def delete_dead_letter_job(
        job_id: str,
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JobDeletionResponse:
        _require_admin_token(settings, admin_token)
        delete_dead_letter = getattr(job_manager, "delete_dead_letter", None)
        if delete_dead_letter is None:
            _raise_http_error(
                ServiceError(
                    status_code=409,
                    code="dead_letter_not_supported",
                    message="dead-letter delete is only available when Redis dispatch is enabled",
                    retryable=False,
                )
            )
        try:
            return await run_in_threadpool(delete_dead_letter, job_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="dead-letter job not found",
                    retryable=False,
                )
            )

    @application.post(
        "/jobs/dead-letter/{job_id}/retry",
        response_model=AnalysisJob,
        status_code=status.HTTP_202_ACCEPTED,
        tags=["jobs"],
    )
    async def retry_dead_letter_job(
        job_id: str,
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> AnalysisJob:
        _require_admin_token(settings, admin_token)
        retry_dead_letter = getattr(job_manager, "retry_dead_letter", None)
        if retry_dead_letter is None:
            _raise_http_error(
                ServiceError(
                    status_code=409,
                    code="dead_letter_not_supported",
                    message="dead-letter retry is only available when Redis dispatch is enabled",
                    retryable=False,
                )
            )
        try:
            return await run_in_threadpool(retry_dead_letter, job_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="dead-letter job not found",
                    retryable=False,
                )
            )
        except ServiceError as exc:
            _raise_http_error(exc)

    @application.get(
        "/jobs/by-request/{request_id}",
        response_model=AnalysisJob,
        tags=["jobs"],
    )
    async def get_job_by_request_id(request_id: str) -> AnalysisJob:
        try:
            return await run_in_threadpool(job_manager.get_job_by_request_id, request_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )

    @application.get(
        "/jobs/by-request/{request_id}/result",
        response_model=JobResultResponse,
        tags=["jobs"],
    )
    async def get_job_result_by_request_id(
        request_id: str,
        response: Response,
    ) -> JobResultResponse:
        try:
            payload = await run_in_threadpool(job_manager.get_result_by_request_id, request_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )

        set_job_result_response_status(response, payload.job.status)

        return payload

    @application.get(
        "/jobs/by-request/{request_id}/stock-result",
        response_model=StockAnalysisProjection,
        tags=["jobs"],
    )
    async def get_stock_result_by_request_id(
        request_id: str,
        response: Response,
        include_full_result_payload: bool = Query(default=True),
    ) -> StockAnalysisProjection:
        try:
            payload = await run_in_threadpool(job_manager.get_result_by_request_id, request_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )

        set_job_result_response_status(response, payload.job.status)
        return await run_in_threadpool(
            build_stock_projection_response,
            payload,
            include_full_result_payload,
        )

    @application.get(
        "/jobs/by-request/{request_id}/trace",
        response_model=ExecutionTraceResponse,
        tags=["jobs"],
    )
    async def get_job_trace_by_request_id(
        request_id: str,
        response: Response,
    ) -> ExecutionTraceResponse:
        events = await run_in_threadpool(execution_trace_manager.load_events, request_id)

        try:
            job = await run_in_threadpool(job_manager.get_job_by_request_id, request_id)
        except KeyError:
            job = None

        if job is not None:
            set_job_result_response_status(response, job.status)

        if not events and job is None:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="trace_not_found",
                    message="execution trace not found",
                    request_id=request_id,
                    retryable=False,
                )
            )

        return ExecutionTraceResponse(
            request_id=request_id,
            trace_uri=build_job_trace_uri(request_id),
            job_status=job.status if job is not None else None,
            available=bool(events),
            items=events,
        )

    @application.get(
        "/jobs/by-request/{request_id}/report",
        response_class=Response,
        tags=["jobs"],
    )
    async def get_job_report_by_request_id(
        request: Request,
        request_id: str,
        format: Literal["auto", "markdown", "html"] = Query(default="auto"),
        lang: Literal["en", "zh"] = Query(default="en"),
    ) -> Response:
        payload = None
        try:
            payload = await run_in_threadpool(job_manager.get_result_by_request_id, request_id)
        except KeyError:
            payload = None

        artifact = None
        if payload is not None and payload.job.status not in TERMINAL_JOB_STATUSES:
            _raise_http_error(
                ServiceError(
                    status_code=409,
                    code="report_not_ready",
                    message="report is only available after the job reaches a terminal state",
                    request_id=payload.job.request_id,
                    retryable=True,
                )
            )

        if payload is not None:
            translation_context = None
            if lang == "zh" and payload.result is not None and settings.report_translation_enabled:
                inspection = await run_in_threadpool(job_manager.inspect_job, payload.job.job_id)
                translation_context = build_report_translation_context(
                    runtime_config=build_runtime_config(inspection.request_payload),
                    enabled=settings.report_translation_enabled,
                )
            artifact = await run_in_threadpool(
                report_artifact_manager.ensure_markdown_report,
                job=payload.job,
                result=payload.result,
                translation_context=translation_context,
            )
        else:
            artifact = await run_in_threadpool(
                report_artifact_manager.find_report_by_request_id,
                request_id,
            )
            if artifact is None:
                _raise_http_error(
                    ServiceError(
                        status_code=404,
                        code="job_not_found",
                        message="job not found",
                    )
                )

        report_path = artifact.markdown_path
        html_path = artifact.html_path
        if lang == "zh":
            report_path = artifact.translated_markdown_path
            html_path = artifact.translated_html_path
            if report_path is None or not report_path.is_file():
                _raise_http_error(
                    ServiceError(
                        status_code=404,
                        code="report_variant_not_found",
                        message="requested report variant was not found",
                    )
                )

        wants_html = format == "html" or (
            format == "auto" and "text/html" in request.headers.get("accept", "")
        )
        if payload is None:
            markdown = await run_in_threadpool(report_path.read_text, "utf-8")
            cleaned_markdown = strip_think_blocks(markdown) or ""
            if wants_html:
                title = "TradingAgents Research Report"
                for line in cleaned_markdown.splitlines():
                    if line.startswith("# "):
                        title = line[2:].strip() or title
                        break

                html = await run_in_threadpool(
                    render_markdown_document_html,
                    title=title,
                    markdown=cleaned_markdown,
                    raw_markdown_uri=f"{request.url.path}?lang={lang}&format=markdown",
                    lead="Archived TradingAgents report artifact loaded directly from disk.",
                    meta_items=[
                        ("Language", "Simplified Chinese" if lang == "zh" else "English"),
                        ("Request ID", request_id),
                        ("Source", report_path.name),
                    ],
                )
                return HTMLResponse(content=html, media_type=REPORT_HTML_CONTENT_TYPE)

            return PlainTextResponse(
                content=cleaned_markdown,
                media_type=REPORT_MARKDOWN_CONTENT_TYPE,
            )

        if lang == "zh":
            markdown = await run_in_threadpool(report_path.read_text, "utf-8")
            cleaned_markdown = strip_think_blocks(markdown) or ""
            if wants_html:
                html = await run_in_threadpool(
                    render_markdown_document_html,
                    title=f"{payload.job.ticker} Analysis Report (Simplified Chinese)",
                    markdown=cleaned_markdown,
                    raw_markdown_uri=f"{request.url.path}?lang=zh&format=markdown",
                    lead="Simplified Chinese translation of the generated TradingAgents research report.",
                    result_uri=artifact.result_uri,
                    meta_items=[
                        ("Language", "Simplified Chinese"),
                        ("Request ID", payload.job.request_id),
                        ("Source", report_path.name),
                    ],
                )
                return HTMLResponse(content=html, media_type=REPORT_HTML_CONTENT_TYPE)

            return PlainTextResponse(
                content=cleaned_markdown,
                media_type=REPORT_MARKDOWN_CONTENT_TYPE,
            )

        if wants_html:
            markdown = await run_in_threadpool(report_path.read_text, "utf-8")
            cleaned_markdown = strip_think_blocks(markdown) or ""
            html = await run_in_threadpool(
                render_markdown_document_html,
                title=f"{payload.job.ticker} Analysis Report",
                markdown=cleaned_markdown,
                raw_markdown_uri=f"{request.url.path}?format=markdown",
                lead="Generated TradingAgents research report.",
                result_uri=artifact.result_uri,
                meta_items=[
                    ("Language", "English"),
                    ("Request ID", payload.job.request_id),
                    ("Source", report_path.name),
                ],
            )
            return HTMLResponse(content=html, media_type=REPORT_HTML_CONTENT_TYPE)

        markdown = await run_in_threadpool(report_path.read_text, "utf-8")
        return PlainTextResponse(content=strip_think_blocks(markdown) or "", media_type=REPORT_MARKDOWN_CONTENT_TYPE)

    @application.get(
        "/reports/runtime/{report_name}",
        response_class=Response,
        tags=["jobs"],
    )
    async def get_runtime_report_by_name(
        request: Request,
        report_name: str,
        format: Literal["auto", "markdown", "html"] = Query(default="auto"),
    ) -> Response:
        candidate_name = Path(report_name).name
        if candidate_name != report_name or not candidate_name.endswith(".md"):
            _raise_http_error(
                ServiceError(
                    status_code=400,
                    code="invalid_report_name",
                    message="report_name must be a markdown filename",
                )
            )

        report_path = (runtime_reports_dir / candidate_name).resolve()
        if report_path.parent != runtime_reports_dir or not report_path.is_file():
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="report_not_found",
                    message="report not found",
                )
            )

        markdown = await run_in_threadpool(report_path.read_text, "utf-8")
        cleaned_markdown = strip_think_blocks(markdown) or ""
        raw_markdown_uri = f"/reports/runtime/{candidate_name}?format=markdown"

        wants_html = format == "html" or (
            format == "auto" and "text/html" in request.headers.get("accept", "")
        )
        if wants_html:
            title = candidate_name.removesuffix(".md").replace("-", " ").strip() or candidate_name
            html = await run_in_threadpool(
                render_markdown_document_html,
                title=title,
                markdown=cleaned_markdown,
                raw_markdown_uri=raw_markdown_uri,
                lead="Single English markdown report rendered for stock-side management viewing.",
                meta_items=[
                    ("Source", candidate_name),
                    ("Format", "English markdown"),
                ],
            )
            return HTMLResponse(content=html, media_type=REPORT_HTML_CONTENT_TYPE)

        return PlainTextResponse(content=cleaned_markdown, media_type=REPORT_MARKDOWN_CONTENT_TYPE)

    @application.delete(
        "/jobs/by-request/{request_id}",
        response_model=JobDeletionResponse,
        tags=["jobs"],
    )
    async def delete_job_by_request_id(
        request_id: str,
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JobDeletionResponse:
        _require_admin_token(settings, admin_token)
        try:
            return await run_in_threadpool(job_manager.delete_job_by_request_id, request_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )
        except ServiceError as exc:
            _raise_http_error(exc)

    @application.get("/jobs/{job_id}", response_model=AnalysisJob, tags=["jobs"])
    async def get_job(job_id: str) -> AnalysisJob:
        try:
            return await run_in_threadpool(job_manager.get_job, job_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )

    @application.get(
        "/jobs/{job_id}/inspection",
        response_model=JobInspectionResponse,
        tags=["jobs"],
    )
    async def inspect_job(job_id: str) -> JobInspectionResponse:
        inspect = getattr(job_manager, "inspect_job", None)
        if inspect is None:
            _raise_http_error(
                ServiceError(
                    status_code=409,
                    code="inspection_not_supported",
                    message="job inspection is not available for this backend",
                    retryable=False,
                )
            )
        try:
            return await run_in_threadpool(inspect, job_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )

    @application.get(
        "/jobs/{job_id}/result",
        response_model=JobResultResponse,
        tags=["jobs"],
    )
    async def get_job_result(job_id: str, response: Response) -> JobResultResponse:
        try:
            payload = await run_in_threadpool(job_manager.get_result, job_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )

        set_job_result_response_status(response, payload.job.status)

        return payload

    @application.delete(
        "/jobs/{job_id}",
        response_model=JobDeletionResponse,
        tags=["jobs"],
    )
    async def delete_job(
        job_id: str,
        admin_token: str | None = Header(default=None, alias="X-TradingAgents-Admin-Token"),
    ) -> JobDeletionResponse:
        _require_admin_token(settings, admin_token)
        try:
            return await run_in_threadpool(job_manager.delete_job, job_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )
        except ServiceError as exc:
            _raise_http_error(exc)

    @application.post(
        "/jobs/{job_id}/cancel",
        response_model=AnalysisJob,
        tags=["jobs"],
    )
    async def cancel_job(job_id: str) -> AnalysisJob:
        try:
            return await run_in_threadpool(job_manager.cancel, job_id)
        except KeyError:
            _raise_http_error(
                ServiceError(
                    status_code=404,
                    code="job_not_found",
                    message="job not found",
                )
            )
        except ServiceError as exc:
            _raise_http_error(exc)

    return application


app = create_app()


def main() -> None:
    import uvicorn

    settings = get_service_settings()
    logging.basicConfig(level=getattr(logging, settings.log_level.upper(), logging.INFO))
    uvicorn.run(
        "tradingagents.report_service.app:app",
        host=settings.host,
        port=settings.port,
        reload=settings.reload,
        log_level=settings.log_level,
    )


if __name__ == "__main__":
    main()