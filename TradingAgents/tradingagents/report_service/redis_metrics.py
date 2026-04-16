from __future__ import annotations

from typing import Mapping

from .observability import _build_latency_stats, render_prometheus_metrics
from .schemas import JobStatusCounts, QueueMetrics, ServiceStatsResponse, TokenUsage


class RedisMetricsStore:
    def __init__(self, redis_client, *, namespace: str, history_size: int = 200) -> None:
        self._redis = redis_client
        self._namespace = namespace.rstrip(":")
        self._history_size = max(1, history_size)

    @classmethod
    def from_url(
        cls,
        redis_url: str,
        queue_name: str,
        history_size: int = 200,
    ) -> "RedisMetricsStore":
        from redis import Redis

        return cls(
            Redis.from_url(redis_url, decode_responses=True),
            namespace=queue_name,
            history_size=history_size,
        )

    def record_analysis_started(self, source: str) -> None:
        self._increment_counter("analyze_requests_total", 1)
        if source == "sync":
            self._increment_counter("active_sync_requests", 1)

    def record_analysis_succeeded(
        self,
        source: str,
        duration_ms: int,
        token_usage: Mapping[str, int],
    ) -> None:
        self._increment_counter("analyze_requests_succeeded", 1)
        self._append_latency_sample(duration_ms)
        for key in ("llm_calls", "tool_calls", "tokens_in", "tokens_out"):
            self._increment_counter(f"token_usage_{key}", int(token_usage.get(key, 0)))
        if source == "sync":
            self._decrement_counter_min_zero("active_sync_requests")

    def record_analysis_failed(self, source: str, duration_ms: int, error_code: str) -> None:
        self._increment_counter("analyze_requests_failed", 1)
        self._append_latency_sample(duration_ms)
        self._increment_error_count(error_code)
        if source == "sync":
            self._decrement_counter_min_zero("active_sync_requests")

    def record_busy_rejection(self, error_code: str) -> None:
        self._increment_counter("analyze_busy_rejections", 1)
        self._increment_error_count(error_code)

    def record_job_submitted(self) -> None:
        self._increment_counter("jobs_submitted_total", 1)

    def record_job_retry(self) -> None:
        self._increment_counter("job_retries_total", 1)

    def record_jobs_pruned(self, count: int) -> None:
        if count <= 0:
            return
        self._increment_counter("jobs_pruned_total", count)

    def record_queue_claimed(self, wait_ms: int) -> None:
        self._append_queue_claim_latency_sample(wait_ms)

    def record_queue_reclaimed(self, count: int = 1) -> None:
        if count <= 0:
            return
        self._increment_counter("queue_reclaimed_total", count)

    def record_jobs_dead_lettered(self, count: int = 1) -> None:
        if count <= 0:
            return
        self._increment_counter("jobs_dead_lettered_total", count)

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
        counters = self._normalize_mapping(self._redis.hgetall(self._counters_key))
        error_counts = {
            key: int(value)
            for key, value in self._normalize_mapping(self._redis.hgetall(self._error_counts_key)).items()
        }
        latency_stats = _build_latency_stats(
            [int(value) for value in self._redis.lrange(self._latency_key, 0, -1)]
        )
        queue_claim_latency_stats = _build_latency_stats(
            [int(value) for value in self._redis.lrange(self._queue_claim_latency_key, 0, -1)]
        )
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
            token_usage_totals=TokenUsage(
                llm_calls=int(counters.get("token_usage_llm_calls", 0)),
                tool_calls=int(counters.get("token_usage_tool_calls", 0)),
                tokens_in=int(counters.get("token_usage_tokens_in", 0)),
                tokens_out=int(counters.get("token_usage_tokens_out", 0)),
            ),
            error_counts=dict(sorted(error_counts.items())),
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

    @property
    def _counters_key(self) -> str:
        return f"{self._namespace}:metrics:counters"

    @property
    def _error_counts_key(self) -> str:
        return f"{self._namespace}:metrics:error-counts"

    @property
    def _latency_key(self) -> str:
        return f"{self._namespace}:metrics:latency"

    @property
    def _queue_claim_latency_key(self) -> str:
        return f"{self._namespace}:metrics:queue-claim-latency"

    def _increment_counter(self, key: str, delta: int) -> None:
        self._redis.hincrby(self._counters_key, key, delta)

    def _decrement_counter_min_zero(self, key: str) -> None:
        current = int(self._redis.hget(self._counters_key, key) or 0)
        next_value = current - 1 if current > 0 else 0
        self._redis.hset(self._counters_key, key, next_value)

    def _increment_error_count(self, code: str) -> None:
        self._redis.hincrby(self._error_counts_key, code, 1)

    def _append_latency_sample(self, duration_ms: int) -> None:
        self._redis.rpush(self._latency_key, int(duration_ms))
        self._redis.ltrim(self._latency_key, -self._history_size, -1)

    def _append_queue_claim_latency_sample(self, duration_ms: int) -> None:
        self._redis.rpush(self._queue_claim_latency_key, int(max(0, duration_ms)))
        self._redis.ltrim(self._queue_claim_latency_key, -self._history_size, -1)

    def _normalize_mapping(self, payload) -> dict[str, str]:
        normalized: dict[str, str] = {}
        for key, value in payload.items():
            normalized[self._decode(key)] = self._decode(value)
        return normalized

    def _decode(self, value) -> str:
        if isinstance(value, bytes):
            return value.decode("utf-8")
        return str(value)