from __future__ import annotations

import json
import logging
import threading
from collections import deque
from math import ceil
from typing import Mapping

from .schemas import JobStatusCounts, LatencyStats, QueueMetrics, ServiceStatsResponse, TokenUsage

PROMETHEUS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"


def log_event(logger: logging.Logger, level: int, event: str, **fields) -> None:
    payload = {"event": event, **fields}
    logger.log(level, json.dumps(payload, default=str, sort_keys=True))


class MetricsStore:
    def __init__(self, history_size: int = 200) -> None:
        self._lock = threading.Lock()
        self._latency_samples: deque[int] = deque(maxlen=max(1, history_size))
        self._queue_claim_latency_samples: deque[int] = deque(maxlen=max(1, history_size))
        self._analyze_requests_total = 0
        self._analyze_requests_succeeded = 0
        self._analyze_requests_failed = 0
        self._analyze_busy_rejections = 0
        self._jobs_submitted_total = 0
        self._job_retries_total = 0
        self._jobs_pruned_total = 0
        self._queue_reclaimed_total = 0
        self._jobs_dead_lettered_total = 0
        self._active_sync_requests = 0
        self._error_counts: dict[str, int] = {}
        self._token_totals = {
            "llm_calls": 0,
            "tool_calls": 0,
            "tokens_in": 0,
            "tokens_out": 0,
        }

    def record_analysis_started(self, source: str) -> None:
        with self._lock:
            self._analyze_requests_total += 1
            if source == "sync":
                self._active_sync_requests += 1

    def record_analysis_succeeded(
        self,
        source: str,
        duration_ms: int,
        token_usage: Mapping[str, int],
    ) -> None:
        with self._lock:
            self._analyze_requests_succeeded += 1
            self._latency_samples.append(duration_ms)
            for key in self._token_totals:
                self._token_totals[key] += int(token_usage.get(key, 0))
            if source == "sync" and self._active_sync_requests > 0:
                self._active_sync_requests -= 1

    def record_analysis_failed(self, source: str, duration_ms: int, error_code: str) -> None:
        with self._lock:
            self._analyze_requests_failed += 1
            self._latency_samples.append(duration_ms)
            self._error_counts[error_code] = self._error_counts.get(error_code, 0) + 1
            if source == "sync" and self._active_sync_requests > 0:
                self._active_sync_requests -= 1

    def record_busy_rejection(self, error_code: str) -> None:
        with self._lock:
            self._analyze_busy_rejections += 1
            self._error_counts[error_code] = self._error_counts.get(error_code, 0) + 1

    def record_job_submitted(self) -> None:
        with self._lock:
            self._jobs_submitted_total += 1

    def record_job_retry(self) -> None:
        with self._lock:
            self._job_retries_total += 1

    def record_jobs_pruned(self, count: int) -> None:
        if count <= 0:
            return
        with self._lock:
            self._jobs_pruned_total += count

    def record_queue_claimed(self, wait_ms: int) -> None:
        with self._lock:
            self._queue_claim_latency_samples.append(max(0, int(wait_ms)))

    def record_queue_reclaimed(self, count: int = 1) -> None:
        if count <= 0:
            return
        with self._lock:
            self._queue_reclaimed_total += count

    def record_jobs_dead_lettered(self, count: int = 1) -> None:
        if count <= 0:
            return
        with self._lock:
            self._jobs_dead_lettered_total += count

    def snapshot(
        self,
        *,
        service: str,
        version: str,
        concurrency_limit: int,
        job_execution_backend: str,
        job_workers: int,
        job_max_retries: int,
        job_timeout_seconds: int,
        job_retention_seconds: int,
        job_status_counts: JobStatusCounts,
        jobs_total: int,
        queue_metrics: QueueMetrics | None = None,
    ) -> ServiceStatsResponse:
        with self._lock:
            latency_stats = _build_latency_stats(list(self._latency_samples))
            queue_claim_latency_stats = _build_latency_stats(list(self._queue_claim_latency_samples))
            token_usage = TokenUsage(**self._token_totals)
            error_counts = dict(sorted(self._error_counts.items()))
            merged_queue_metrics = (queue_metrics or QueueMetrics()).model_copy(
                update={
                    "reclaimed_total": self._queue_reclaimed_total,
                    "dead_lettered_total": self._jobs_dead_lettered_total,
                    "claim_latency_ms": queue_claim_latency_stats,
                }
            )
            return ServiceStatsResponse(
                service=service,
                version=version,
                concurrency_limit=concurrency_limit,
                job_execution_backend=job_execution_backend,
                job_workers=job_workers,
                job_max_retries=job_max_retries,
                job_timeout_seconds=job_timeout_seconds,
                job_retention_seconds=job_retention_seconds,
                active_sync_requests=self._active_sync_requests,
                analyze_requests_total=self._analyze_requests_total,
                analyze_requests_succeeded=self._analyze_requests_succeeded,
                analyze_requests_failed=self._analyze_requests_failed,
                analyze_busy_rejections=self._analyze_busy_rejections,
                jobs_total=jobs_total,
                jobs_submitted_total=self._jobs_submitted_total,
                job_retries_total=self._job_retries_total,
                jobs_pruned_total=self._jobs_pruned_total,
                job_status_counts=job_status_counts,
                queue_metrics=merged_queue_metrics,
                latency_ms=latency_stats,
                token_usage_totals=token_usage,
                error_counts=error_counts,
            )

    def prometheus_text(
        self,
        *,
        service: str,
        version: str,
        concurrency_limit: int,
        job_execution_backend: str,
        job_workers: int,
        job_max_retries: int,
        job_timeout_seconds: int,
        job_retention_seconds: int,
        job_status_counts: JobStatusCounts,
        jobs_total: int,
        queue_metrics: QueueMetrics | None = None,
    ) -> str:
        snapshot = self.snapshot(
            service=service,
            version=version,
            concurrency_limit=concurrency_limit,
            job_execution_backend=job_execution_backend,
            job_workers=job_workers,
            job_max_retries=job_max_retries,
            job_timeout_seconds=job_timeout_seconds,
            job_retention_seconds=job_retention_seconds,
            job_status_counts=job_status_counts,
            jobs_total=jobs_total,
            queue_metrics=queue_metrics,
        )
        return render_prometheus_metrics(snapshot)


def _build_latency_stats(samples: list[int]) -> LatencyStats:
    if not samples:
        return LatencyStats(samples=0)

    ordered = sorted(samples)
    p50_index = ceil(0.50 * len(ordered)) - 1
    p95_index = ceil(0.95 * len(ordered)) - 1

    return LatencyStats(
        samples=len(ordered),
        average_ms=round(sum(ordered) / len(ordered), 2),
        p50_ms=ordered[max(0, p50_index)],
        p95_ms=ordered[max(0, p95_index)],
    )


def render_prometheus_metrics(snapshot: ServiceStatsResponse) -> str:
    lines: list[str] = []

    _append_metric_help(
        lines,
        "tradingagents_service_info",
        "Static TradingAgents service metadata.",
        "gauge",
    )
    lines.append(
        _metric_line(
            "tradingagents_service_info",
            1,
            {
                "service": snapshot.service,
                "version": snapshot.version,
                "job_execution_backend": snapshot.job_execution_backend,
            },
        )
    )

    _append_metric_help(
        lines,
        "tradingagents_concurrency_limit",
        "Configured synchronous analysis concurrency limit.",
        "gauge",
    )
    lines.append(_metric_line("tradingagents_concurrency_limit", snapshot.concurrency_limit))

    _append_metric_help(
        lines,
        "tradingagents_active_sync_requests",
        "Currently active synchronous analysis requests.",
        "gauge",
    )
    lines.append(_metric_line("tradingagents_active_sync_requests", snapshot.active_sync_requests))

    _append_metric_help(
        lines,
        "tradingagents_job_workers",
        "Configured async job worker count.",
        "gauge",
    )
    lines.append(_metric_line("tradingagents_job_workers", snapshot.job_workers))

    _append_metric_help(
        lines,
        "tradingagents_job_max_retries",
        "Configured retry budget for async jobs.",
        "gauge",
    )
    lines.append(_metric_line("tradingagents_job_max_retries", snapshot.job_max_retries))

    _append_metric_help(
        lines,
        "tradingagents_job_timeout_seconds",
        "Configured async job timeout in seconds.",
        "gauge",
    )
    lines.append(_metric_line("tradingagents_job_timeout_seconds", snapshot.job_timeout_seconds))

    _append_metric_help(
        lines,
        "tradingagents_job_retention_seconds",
        "Configured TTL for terminal jobs in seconds.",
        "gauge",
    )
    lines.append(_metric_line("tradingagents_job_retention_seconds", snapshot.job_retention_seconds))

    _append_metric_help(
        lines,
        "tradingagents_analyze_requests_total",
        "Total analysis requests observed by the service.",
        "counter",
    )
    lines.append(_metric_line("tradingagents_analyze_requests_total", snapshot.analyze_requests_total))

    _append_metric_help(
        lines,
        "tradingagents_analyze_requests_succeeded_total",
        "Total successful analysis requests.",
        "counter",
    )
    lines.append(
        _metric_line(
            "tradingagents_analyze_requests_succeeded_total",
            snapshot.analyze_requests_succeeded,
        )
    )

    _append_metric_help(
        lines,
        "tradingagents_analyze_requests_failed_total",
        "Total failed analysis requests.",
        "counter",
    )
    lines.append(
        _metric_line(
            "tradingagents_analyze_requests_failed_total",
            snapshot.analyze_requests_failed,
        )
    )

    _append_metric_help(
        lines,
        "tradingagents_analyze_busy_rejections_total",
        "Total synchronous analyses rejected due to concurrency limits.",
        "counter",
    )
    lines.append(
        _metric_line(
            "tradingagents_analyze_busy_rejections_total",
            snapshot.analyze_busy_rejections,
        )
    )

    _append_metric_help(
        lines,
        "tradingagents_jobs_total",
        "Current number of jobs tracked in memory.",
        "gauge",
    )
    lines.append(_metric_line("tradingagents_jobs_total", snapshot.jobs_total))

    _append_metric_help(
        lines,
        "tradingagents_jobs_submitted_total",
        "Total async jobs submitted.",
        "counter",
    )
    lines.append(_metric_line("tradingagents_jobs_submitted_total", snapshot.jobs_submitted_total))

    _append_metric_help(
        lines,
        "tradingagents_job_retries_total",
        "Total async job retries attempted.",
        "counter",
    )
    lines.append(_metric_line("tradingagents_job_retries_total", snapshot.job_retries_total))

    _append_metric_help(
        lines,
        "tradingagents_jobs_pruned_total",
        "Total terminal jobs pruned from memory and persistence.",
        "counter",
    )
    lines.append(_metric_line("tradingagents_jobs_pruned_total", snapshot.jobs_pruned_total))

    _append_metric_help(
        lines,
        "tradingagents_queue_depth",
        "Current Redis-backed queue depth by state.",
        "gauge",
    )
    lines.append(
        _metric_line(
            "tradingagents_queue_depth",
            snapshot.queue_metrics.ready_depth,
            {"state": "ready"},
        )
    )
    lines.append(
        _metric_line(
            "tradingagents_queue_depth",
            snapshot.queue_metrics.inflight_depth,
            {"state": "inflight"},
        )
    )
    lines.append(
        _metric_line(
            "tradingagents_queue_depth",
            snapshot.queue_metrics.dead_letter_depth,
            {"state": "dead_letter"},
        )
    )

    _append_metric_help(
        lines,
        "tradingagents_queue_oldest_ready_age_seconds",
        "Age in seconds of the oldest ready queue item.",
        "gauge",
    )
    if snapshot.queue_metrics.oldest_ready_age_seconds is not None:
        lines.append(
            _metric_line(
                "tradingagents_queue_oldest_ready_age_seconds",
                snapshot.queue_metrics.oldest_ready_age_seconds,
            )
        )

    _append_metric_help(
        lines,
        "tradingagents_queue_reclaimed_total",
        "Total Redis queue leases reclaimed after visibility timeout expiry.",
        "counter",
    )
    lines.append(
        _metric_line(
            "tradingagents_queue_reclaimed_total",
            snapshot.queue_metrics.reclaimed_total,
        )
    )

    _append_metric_help(
        lines,
        "tradingagents_jobs_dead_lettered_total",
        "Total jobs moved into the dead-letter queue.",
        "counter",
    )
    lines.append(
        _metric_line(
            "tradingagents_jobs_dead_lettered_total",
            snapshot.queue_metrics.dead_lettered_total,
        )
    )

    _append_metric_help(
        lines,
        "tradingagents_queue_claim_latency_ms",
        "Latency statistics for queued work before a worker claims it.",
        "gauge",
    )
    queue_claim_values = {
        "average": snapshot.queue_metrics.claim_latency_ms.average_ms,
        "p50": snapshot.queue_metrics.claim_latency_ms.p50_ms,
        "p95": snapshot.queue_metrics.claim_latency_ms.p95_ms,
    }
    for stat_name, value in queue_claim_values.items():
        if value is None:
            continue
        lines.append(
            _metric_line(
                "tradingagents_queue_claim_latency_ms",
                value,
                {"stat": stat_name},
            )
        )

    _append_metric_help(
        lines,
        "tradingagents_queue_claim_latency_samples_total",
        "Number of queue claim latency samples retained in metrics storage.",
        "gauge",
    )
    lines.append(
        _metric_line(
            "tradingagents_queue_claim_latency_samples_total",
            snapshot.queue_metrics.claim_latency_ms.samples,
        )
    )

    _append_metric_help(
        lines,
        "tradingagents_job_status",
        "Current number of jobs by status.",
        "gauge",
    )
    for status_name, count in snapshot.job_status_counts.model_dump().items():
        lines.append(
            _metric_line(
                "tradingagents_job_status",
                count,
                {"status": status_name},
            )
        )

    _append_metric_help(
        lines,
        "tradingagents_latency_ms",
        "Observed service latency statistics in milliseconds.",
        "gauge",
    )
    latency_values = {
        "average": snapshot.latency_ms.average_ms,
        "p50": snapshot.latency_ms.p50_ms,
        "p95": snapshot.latency_ms.p95_ms,
    }
    for stat_name, value in latency_values.items():
        if value is None:
            continue
        lines.append(
            _metric_line(
                "tradingagents_latency_ms",
                value,
                {"stat": stat_name},
            )
        )

    _append_metric_help(
        lines,
        "tradingagents_latency_samples_total",
        "Number of latency samples retained in the in-memory store.",
        "gauge",
    )
    lines.append(_metric_line("tradingagents_latency_samples_total", snapshot.latency_ms.samples))

    _append_metric_help(
        lines,
        "tradingagents_token_usage_total",
        "Aggregated token and call usage totals.",
        "counter",
    )
    for usage_name, value in snapshot.token_usage_totals.model_dump().items():
        lines.append(
            _metric_line(
                "tradingagents_token_usage_total",
                value,
                {"kind": usage_name},
            )
        )

    _append_metric_help(
        lines,
        "tradingagents_error_total",
        "Aggregated error totals by error code.",
        "counter",
    )
    for error_code, value in snapshot.error_counts.items():
        lines.append(
            _metric_line(
                "tradingagents_error_total",
                value,
                {"code": error_code},
            )
        )

    if snapshot.operational_advisory is not None:
        _append_metric_help(
            lines,
            "tradingagents_autoscaling_recommended_workers",
            "Recommended worker replica count computed from queue telemetry.",
            "gauge",
        )
        lines.append(
            _metric_line(
                "tradingagents_autoscaling_recommended_workers",
                snapshot.operational_advisory.worker_autoscaling.recommended_workers,
            )
        )

        _append_metric_help(
            lines,
            "tradingagents_autoscaling_reason",
            "Autoscaling recommendation reasons derived from queue telemetry.",
            "gauge",
        )
        for reason_code in snapshot.operational_advisory.worker_autoscaling.reason_codes:
            lines.append(
                _metric_line(
                    "tradingagents_autoscaling_reason",
                    1,
                    {"code": reason_code},
                )
            )

        _append_metric_help(
            lines,
            "tradingagents_alert_state",
            "Operational alert states derived from queue telemetry.",
            "gauge",
        )
        for alert in snapshot.operational_advisory.alerts:
            lines.append(
                _metric_line(
                    "tradingagents_alert_state",
                    1,
                    {"code": alert.code, "severity": alert.severity},
                )
            )

    return "\n".join(lines) + "\n"


def _append_metric_help(lines: list[str], name: str, description: str, metric_type: str) -> None:
    lines.append(f"# HELP {name} {description}")
    lines.append(f"# TYPE {name} {metric_type}")


def _metric_line(name: str, value: int | float, labels: Mapping[str, str] | None = None) -> str:
    label_text = ""
    if labels:
        encoded_labels = ",".join(
            f'{key}="{_escape_prometheus_label(label_value)}"'
            for key, label_value in sorted(labels.items())
        )
        label_text = f"{{{encoded_labels}}}"
    return f"{name}{label_text} {_format_prometheus_value(value)}"


def _escape_prometheus_label(value: str) -> str:
    return value.replace("\\", "\\\\").replace("\n", "\\n").replace('"', '\\"')


def _format_prometheus_value(value: int | float) -> str:
    if isinstance(value, int):
        return str(value)
    return format(value, "g")