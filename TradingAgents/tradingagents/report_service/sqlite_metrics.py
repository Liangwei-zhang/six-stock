from __future__ import annotations

import sqlite3
import threading
from pathlib import Path
from typing import Mapping

from .observability import _build_latency_stats, render_prometheus_metrics
from .schemas import JobStatusCounts, QueueMetrics, ServiceStatsResponse, TokenUsage


class SQLiteMetricsStore:
    def __init__(self, path: str, history_size: int = 200) -> None:
        self._path = Path(path)
        self._lock = threading.Lock()
        self._history_size = max(1, history_size)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self._path, timeout=30)
        connection.row_factory = sqlite3.Row
        return connection

    def _initialize(self) -> None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS metrics_counters (
                    key TEXT PRIMARY KEY,
                    value INTEGER NOT NULL DEFAULT 0
                )
                """
            )
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS metrics_error_counts (
                    code TEXT PRIMARY KEY,
                    count INTEGER NOT NULL DEFAULT 0
                )
                """
            )
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS metrics_latency_samples (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    duration_ms INTEGER NOT NULL
                )
                """
            )
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS metrics_queue_claim_latency_samples (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    duration_ms INTEGER NOT NULL
                )
                """
            )

    def record_analysis_started(self, source: str) -> None:
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "analyze_requests_total", 1)
            if source == "sync":
                self._increment_counter(connection, "active_sync_requests", 1)

    def record_analysis_succeeded(
        self,
        source: str,
        duration_ms: int,
        token_usage: Mapping[str, int],
    ) -> None:
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "analyze_requests_succeeded", 1)
            self._append_latency_sample(connection, duration_ms)
            for key in ("llm_calls", "tool_calls", "tokens_in", "tokens_out"):
                self._increment_counter(
                    connection,
                    f"token_usage_{key}",
                    int(token_usage.get(key, 0)),
                )
            if source == "sync":
                self._decrement_counter_min_zero(connection, "active_sync_requests")

    def record_analysis_failed(self, source: str, duration_ms: int, error_code: str) -> None:
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "analyze_requests_failed", 1)
            self._append_latency_sample(connection, duration_ms)
            self._increment_error_count(connection, error_code)
            if source == "sync":
                self._decrement_counter_min_zero(connection, "active_sync_requests")

    def record_busy_rejection(self, error_code: str) -> None:
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "analyze_busy_rejections", 1)
            self._increment_error_count(connection, error_code)

    def record_job_submitted(self) -> None:
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "jobs_submitted_total", 1)

    def record_job_retry(self) -> None:
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "job_retries_total", 1)

    def record_jobs_pruned(self, count: int) -> None:
        if count <= 0:
            return
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "jobs_pruned_total", count)

    def record_queue_claimed(self, wait_ms: int) -> None:
        with self._lock, self._connect() as connection:
            self._append_queue_claim_latency_sample(connection, wait_ms)

    def record_queue_reclaimed(self, count: int = 1) -> None:
        if count <= 0:
            return
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "queue_reclaimed_total", count)

    def record_jobs_dead_lettered(self, count: int = 1) -> None:
        if count <= 0:
            return
        with self._lock, self._connect() as connection:
            self._increment_counter(connection, "jobs_dead_lettered_total", count)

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
        with self._lock, self._connect() as connection:
            counters = self._load_counters(connection)
            latency_rows = connection.execute(
                "SELECT duration_ms FROM metrics_latency_samples ORDER BY id ASC"
            ).fetchall()
            queue_claim_rows = connection.execute(
                "SELECT duration_ms FROM metrics_queue_claim_latency_samples ORDER BY id ASC"
            ).fetchall()
            error_rows = connection.execute(
                "SELECT code, count FROM metrics_error_counts ORDER BY code ASC"
            ).fetchall()

        latency_stats = _build_latency_stats([int(row["duration_ms"]) for row in latency_rows])
        queue_claim_latency_stats = _build_latency_stats(
            [int(row["duration_ms"]) for row in queue_claim_rows]
        )
        token_usage = TokenUsage(
            llm_calls=int(counters.get("token_usage_llm_calls", 0)),
            tool_calls=int(counters.get("token_usage_tool_calls", 0)),
            tokens_in=int(counters.get("token_usage_tokens_in", 0)),
            tokens_out=int(counters.get("token_usage_tokens_out", 0)),
        )
        error_counts = {str(row["code"]): int(row["count"]) for row in error_rows}
        merged_queue_metrics = (queue_metrics or QueueMetrics()).model_copy(
            update={
                "reclaimed_total": int(counters.get("queue_reclaimed_total", 0)),
                "dead_lettered_total": int(counters.get("jobs_dead_lettered_total", 0)),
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
            active_sync_requests=int(counters.get("active_sync_requests", 0)),
            analyze_requests_total=int(counters.get("analyze_requests_total", 0)),
            analyze_requests_succeeded=int(counters.get("analyze_requests_succeeded", 0)),
            analyze_requests_failed=int(counters.get("analyze_requests_failed", 0)),
            analyze_busy_rejections=int(counters.get("analyze_busy_rejections", 0)),
            jobs_total=jobs_total,
            jobs_submitted_total=int(counters.get("jobs_submitted_total", 0)),
            job_retries_total=int(counters.get("job_retries_total", 0)),
            jobs_pruned_total=int(counters.get("jobs_pruned_total", 0)),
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

    def _increment_counter(self, connection: sqlite3.Connection, key: str, delta: int) -> None:
        connection.execute(
            """
            INSERT INTO metrics_counters (key, value)
            VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = value + excluded.value
            """,
            (key, delta),
        )

    def _decrement_counter_min_zero(self, connection: sqlite3.Connection, key: str) -> None:
        connection.execute(
            """
            INSERT INTO metrics_counters (key, value)
            VALUES (?, 0)
            ON CONFLICT(key) DO UPDATE SET value = CASE WHEN value > 0 THEN value - 1 ELSE 0 END
            """,
            (key,),
        )

    def _increment_error_count(self, connection: sqlite3.Connection, code: str) -> None:
        connection.execute(
            """
            INSERT INTO metrics_error_counts (code, count)
            VALUES (?, 1)
            ON CONFLICT(code) DO UPDATE SET count = count + 1
            """,
            (code,),
        )

    def _append_latency_sample(self, connection: sqlite3.Connection, duration_ms: int) -> None:
        connection.execute(
            "INSERT INTO metrics_latency_samples (duration_ms) VALUES (?)",
            (int(duration_ms),),
        )
        connection.execute(
            """
            DELETE FROM metrics_latency_samples
            WHERE id NOT IN (
                SELECT id
                FROM metrics_latency_samples
                ORDER BY id DESC
                LIMIT ?
            )
            """,
            (self._history_size,),
        )

    def _append_queue_claim_latency_sample(
        self,
        connection: sqlite3.Connection,
        duration_ms: int,
    ) -> None:
        connection.execute(
            "INSERT INTO metrics_queue_claim_latency_samples (duration_ms) VALUES (?)",
            (int(max(0, duration_ms)),),
        )
        connection.execute(
            """
            DELETE FROM metrics_queue_claim_latency_samples
            WHERE id NOT IN (
                SELECT id
                FROM metrics_queue_claim_latency_samples
                ORDER BY id DESC
                LIMIT ?
            )
            """,
            (self._history_size,),
        )

    def _load_counters(self, connection: sqlite3.Connection) -> dict[str, int]:
        rows = connection.execute(
            "SELECT key, value FROM metrics_counters"
        ).fetchall()
        return {str(row["key"]): int(row["value"]) for row in rows}