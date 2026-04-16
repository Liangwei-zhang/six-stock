from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from importlib.metadata import PackageNotFoundError, version
from urllib.parse import urlparse


def _env_flag(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _positive_int_env(name: str, default: int) -> int:
    value = os.getenv(name)
    if value is None:
        return default

    try:
        parsed = int(value)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer") from exc

    if parsed < 1:
        raise ValueError(f"{name} must be >= 1")

    return parsed


def _nonnegative_int_env(name: str, default: int) -> int:
    value = os.getenv(name)
    if value is None:
        return default

    try:
        parsed = int(value)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer") from exc

    if parsed < 0:
        raise ValueError(f"{name} must be >= 0")

    return parsed


def _port_env(name: str, default: int) -> int:
    port = _positive_int_env(name, default)
    if port > 65535:
        raise ValueError(f"{name} must be <= 65535")
    return port


def _optional_http_url_env(name: str) -> str | None:
    value = os.getenv(name)
    if value is None:
        return None

    normalized = value.strip()
    if not normalized:
        return None

    parsed = urlparse(normalized)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"{name} must be an absolute http(s) URL")
    return normalized


def _detect_version() -> str:
    try:
        return version("tradingagents")
    except PackageNotFoundError:
        return "0.0.0-dev"


@dataclass(frozen=True)
class ServiceSettings:
    title: str
    version: str
    host: str
    port: int
    reload: bool
    log_level: str
    job_execution_backend: str
    job_workers: int
    job_max_retries: int
    job_timeout_seconds: int
    job_retention_seconds: int
    max_concurrent_sync_analyses: int
    metrics_history_size: int
    report_artifacts_dir: str = "runtime_reports/generated"
    report_translation_enabled: bool = False
    execution_mode: str = "live"
    job_store_path: str | None = None
    admin_token: str | None = None
    job_dispatch_backend: str = "local"
    worker_poll_interval_ms: int = 250
    redis_url: str = "redis://127.0.0.1:6379/0"
    redis_queue_name: str = "tradingagents:jobs"
    redis_visibility_timeout_seconds: int = 120
    redis_max_delivery_attempts: int = 3
    result_webhook_url: str | None = None
    result_webhook_timeout_seconds: int = 5
    result_webhook_auth_token: str | None = None
    worker_autoscaling_min_workers: int = 1
    worker_autoscaling_max_workers: int = 16
    worker_autoscaling_target_queue_depth_per_worker: int = 4
    worker_autoscaling_scale_out_ready_age_seconds: int = 15
    worker_autoscaling_scale_out_claim_latency_ms: int = 1000
    worker_alert_ready_age_seconds: int = 60
    worker_alert_claim_latency_ms: int = 5000
    worker_alert_dead_letter_depth: int = 1


def _job_execution_backend(name: str, default: str) -> str:
    value = os.getenv(name, default).strip().lower()
    if value not in {"thread", "process"}:
        raise ValueError(f"{name} must be one of: thread, process")
    return value


def _job_dispatch_backend(name: str, default: str) -> str:
    value = os.getenv(name, default).strip().lower()
    if value not in {"local", "sqlite", "redis"}:
        raise ValueError(f"{name} must be one of: local, sqlite, redis")
    return value


def _execution_mode(name: str, default: str) -> str:
    value = os.getenv(name, default).strip().lower()
    if value not in {"live", "mock"}:
        raise ValueError(f"{name} must be one of: live, mock")
    return value


@lru_cache(maxsize=1)
def get_service_settings() -> ServiceSettings:
    settings = ServiceSettings(
        title=os.getenv("TRADINGAGENTS_SERVICE_TITLE", "TradingAgents Service"),
        version=os.getenv("TRADINGAGENTS_SERVICE_VERSION", _detect_version()),
        host=os.getenv("TRADINGAGENTS_SERVICE_HOST", "0.0.0.0"),
        port=_port_env("TRADINGAGENTS_SERVICE_PORT", 8020),
        reload=_env_flag("TRADINGAGENTS_SERVICE_RELOAD", False),
        log_level=os.getenv("TRADINGAGENTS_SERVICE_LOG_LEVEL", "info"),
        execution_mode=_execution_mode(
            "TRADINGAGENTS_SERVICE_EXECUTION_MODE",
            "live",
        ),
        job_execution_backend=_job_execution_backend(
            "TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND",
            "thread",
        ),
        job_workers=_positive_int_env("TRADINGAGENTS_SERVICE_JOB_WORKERS", 2),
        job_max_retries=_nonnegative_int_env(
            "TRADINGAGENTS_SERVICE_JOB_MAX_RETRIES",
            0,
        ),
        job_timeout_seconds=_nonnegative_int_env(
            "TRADINGAGENTS_SERVICE_JOB_TIMEOUT_SECONDS",
            0,
        ),
        job_retention_seconds=_nonnegative_int_env(
            "TRADINGAGENTS_SERVICE_JOB_RETENTION_SECONDS",
            0,
        ),
        max_concurrent_sync_analyses=_positive_int_env(
            "TRADINGAGENTS_SERVICE_MAX_CONCURRENT_SYNC_ANALYSES",
            2,
        ),
        metrics_history_size=_positive_int_env(
            "TRADINGAGENTS_SERVICE_METRICS_HISTORY_SIZE",
            200,
        ),
        report_artifacts_dir=(
            os.getenv(
                "TRADINGAGENTS_SERVICE_REPORTS_DIR",
                "runtime_reports/generated",
            ).strip()
            or "runtime_reports/generated"
        ),
        report_translation_enabled=_env_flag(
            "TRADINGAGENTS_SERVICE_REPORT_TRANSLATION_ENABLED",
            False,
        ),
        job_store_path=(
            os.getenv("TRADINGAGENTS_SERVICE_JOB_STORE_PATH", "").strip() or None
        ),
        admin_token=(
            os.getenv("TRADINGAGENTS_SERVICE_ADMIN_TOKEN", "").strip() or None
        ),
        job_dispatch_backend=_job_dispatch_backend(
            "TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND",
            "local",
        ),
        worker_poll_interval_ms=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_POLL_INTERVAL_MS",
            250,
        ),
        redis_url=os.getenv(
            "TRADINGAGENTS_SERVICE_REDIS_URL",
            "redis://127.0.0.1:6379/0",
        ).strip(),
        redis_queue_name=os.getenv(
            "TRADINGAGENTS_SERVICE_REDIS_QUEUE_NAME",
            "tradingagents:jobs",
        ).strip(),
        redis_visibility_timeout_seconds=_positive_int_env(
            "TRADINGAGENTS_SERVICE_REDIS_VISIBILITY_TIMEOUT_SECONDS",
            120,
        ),
        redis_max_delivery_attempts=_positive_int_env(
            "TRADINGAGENTS_SERVICE_REDIS_MAX_DELIVERY_ATTEMPTS",
            3,
        ),
        result_webhook_url=_optional_http_url_env(
            "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL"
        ),
        result_webhook_timeout_seconds=_positive_int_env(
            "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_TIMEOUT_SECONDS",
            5,
        ),
        result_webhook_auth_token=(
            os.getenv("TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN", "").strip() or None
        ),
        worker_autoscaling_min_workers=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MIN_WORKERS",
            1,
        ),
        worker_autoscaling_max_workers=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MAX_WORKERS",
            16,
        ),
        worker_autoscaling_target_queue_depth_per_worker=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_TARGET_QUEUE_DEPTH_PER_WORKER",
            4,
        ),
        worker_autoscaling_scale_out_ready_age_seconds=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_SCALE_OUT_READY_AGE_SECONDS",
            15,
        ),
        worker_autoscaling_scale_out_claim_latency_ms=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_SCALE_OUT_CLAIM_LATENCY_MS",
            1000,
        ),
        worker_alert_ready_age_seconds=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_ALERT_READY_AGE_SECONDS",
            60,
        ),
        worker_alert_claim_latency_ms=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_ALERT_CLAIM_LATENCY_MS",
            5000,
        ),
        worker_alert_dead_letter_depth=_positive_int_env(
            "TRADINGAGENTS_SERVICE_WORKER_ALERT_DEAD_LETTER_DEPTH",
            1,
        ),
    )

    if settings.job_dispatch_backend == "sqlite" and settings.job_store_path is None:
        raise ValueError(
            "TRADINGAGENTS_SERVICE_JOB_STORE_PATH must be set when TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=sqlite"
        )

    if settings.job_dispatch_backend == "redis" and not settings.redis_url:
        raise ValueError(
            "TRADINGAGENTS_SERVICE_REDIS_URL must be set when TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=redis"
        )

    if settings.job_dispatch_backend == "redis" and not settings.redis_queue_name:
        raise ValueError(
            "TRADINGAGENTS_SERVICE_REDIS_QUEUE_NAME must be set when TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=redis"
        )

    if settings.worker_autoscaling_max_workers < settings.worker_autoscaling_min_workers:
        raise ValueError(
            "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MAX_WORKERS must be >= TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MIN_WORKERS"
        )

    return settings