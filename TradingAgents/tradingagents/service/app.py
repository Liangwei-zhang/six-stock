from __future__ import annotations

import logging
import sys

from fastapi import FastAPI

from tradingagents.report_service.app import create_app as _create_report_service_app

from .config import ServiceSettings, get_service_settings
from .env import load_project_dotenv
from .errors import ServiceError, to_service_error
from .execution_trace import ExecutionTraceArtifactManager
from .executor import build_runtime_config, execute_analysis_request as _execute_analysis
from .job_store import SQLiteJobStore
from .jobs import JobManager
from .observability import MetricsStore, PROMETHEUS_CONTENT_TYPE, log_event, render_prometheus_metrics
from .operations import build_operational_advisory
from .redis_metrics import RedisMetricsStore
from .redis_queue import RedisJobQueue, RedisQueueJobManager
from .redis_store import RedisJobStore
from .report_artifacts import (
    JobReportArtifactManager,
    REPORT_HTML_CONTENT_TYPE,
    REPORT_MARKDOWN_CONTENT_TYPE,
    TERMINAL_JOB_STATUSES,
    build_report_translation_context,
    build_stock_projection,
    render_job_report_html,
    render_markdown_document_html,
    strip_think_blocks,
)
from .result_webhooks import ResultWebhookConfig, ResultWebhookNotifier
from .sqlite_metrics import SQLiteMetricsStore
from .sqlite_queue import SQLiteQueueJobManager
from .video_studio import (
    create_video_studio_package,
    discover_video_packages,
    download_video_studio_remote_candidate,
    load_video_studio_package,
    render_video_studio_package,
    render_video_studio_page,
    resolve_video_studio_media_response,
    save_video_studio_material_selection,
    save_video_studio_shot_overrides,
    search_video_studio_remote_candidates,
)

load_project_dotenv()


def create_app(settings: ServiceSettings | None = None) -> FastAPI:
    return _create_report_service_app(
        settings,
        dependency_module=sys.modules[__name__],
    )


app = create_app()


def main() -> None:
    import uvicorn

    settings = get_service_settings()
    logging.basicConfig(level=getattr(logging, settings.log_level.upper(), logging.INFO))
    uvicorn.run(
        "tradingagents.service.app:app",
        host=settings.host,
        port=settings.port,
        reload=settings.reload,
        log_level=settings.log_level,
    )


if __name__ == "__main__":
    main()