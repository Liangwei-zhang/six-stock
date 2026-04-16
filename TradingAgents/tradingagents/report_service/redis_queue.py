from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
import json
import logging
import time
from typing import Protocol
from uuid import uuid4

from .errors import ServiceError
from .job_store import DuplicateRequestIdError, JobStore
from .observability import MetricsStore, log_event
from .result_webhooks import ResultWebhookNotifier
from .schemas import AnalyzeRequest, AnalysisJob, DeadLetterEntry, DeadLetterListResponse, DeadLetterRetryBatchItem, DeadLetterRetryBatchResponse, JobDeletionResponse, JobError, JobInspectionResponse, QueueMetrics
from .sqlite_queue import SQLiteQueueJobManager, _isoformat, _utc_now


@dataclass(frozen=True)
class DeadLetterRecord:
    job_id: str
    reason_code: str
    reason_message: str
    dead_lettered_at: str
    delivery_count: int = 0


class JobQueueTransport(Protocol):
    def enqueue(self, job_id: str) -> None: ...

    def dequeue(self, *, lease_seconds: int) -> str | None: ...

    def acknowledge(self, job_id: str) -> None: ...

    def extend_lease(self, job_id: str, *, lease_seconds: int) -> None: ...

    def reclaim_expired_leases(self, *, now_timestamp: float | None = None) -> tuple[str, ...]: ...

    def delivery_count(self, job_id: str) -> int: ...

    def requeue(self, job_id: str) -> None: ...

    def dead_letter(
        self,
        job_id: str,
        *,
        reason_code: str,
        reason_message: str,
        dead_lettered_at: str,
        delivery_count: int | None = None,
    ) -> None: ...

    def list_dead_letters(self, *, limit: int = 20) -> tuple[DeadLetterRecord, ...]: ...

    def get_dead_letter(self, job_id: str) -> DeadLetterRecord | None: ...

    def clear_dead_letter(self, job_id: str) -> bool: ...

    def stats(self) -> QueueMetrics: ...


class RedisJobQueue:
    def __init__(self, redis_client, queue_name: str) -> None:
        self._redis = redis_client
        self._queue_name = queue_name.rstrip(":")

    @classmethod
    def from_url(cls, redis_url: str, queue_name: str) -> "RedisJobQueue":
        from redis import Redis

        return cls(Redis.from_url(redis_url, decode_responses=True), queue_name)

    def enqueue(self, job_id: str) -> None:
        self._redis.lpush(self._ready_key, job_id)

    def dequeue(self, *, lease_seconds: int) -> str | None:
        value = self._redis.rpoplpush(self._ready_key, self._inflight_key)
        if value is None:
            return None

        job_id = self._decode(value)
        self._redis.zadd(
            self._lease_key,
            {job_id: time.time() + max(1, lease_seconds)},
        )
        self._redis.hincrby(self._delivery_count_key, job_id, 1)
        return job_id

    def acknowledge(self, job_id: str) -> None:
        self._redis.lrem(self._inflight_key, 1, job_id)
        self._redis.zrem(self._lease_key, job_id)
        self._redis.hdel(self._delivery_count_key, job_id)

    def extend_lease(self, job_id: str, *, lease_seconds: int) -> None:
        self._redis.zadd(
            self._lease_key,
            {job_id: time.time() + max(1, lease_seconds)},
        )

    def reclaim_expired_leases(self, *, now_timestamp: float | None = None) -> tuple[str, ...]:
        effective_now = time.time() if now_timestamp is None else float(now_timestamp)
        expired_job_ids = tuple(
            self._decode(value)
            for value in self._redis.zrangebyscore(self._lease_key, float("-inf"), effective_now)
        )
        for job_id in expired_job_ids:
            self._redis.zrem(self._lease_key, job_id)
            self._redis.lrem(self._inflight_key, 1, job_id)
        return expired_job_ids

    def delivery_count(self, job_id: str) -> int:
        return int(self._redis.hget(self._delivery_count_key, job_id) or 0)

    def requeue(self, job_id: str) -> None:
        self._redis.rpush(self._ready_key, job_id)

    def dead_letter(
        self,
        job_id: str,
        *,
        reason_code: str,
        reason_message: str,
        dead_lettered_at: str,
        delivery_count: int | None = None,
    ) -> None:
        effective_delivery_count = self.delivery_count(job_id) if delivery_count is None else delivery_count
        self._redis.lrem(self._ready_key, 1, job_id)
        self._redis.lrem(self._inflight_key, 1, job_id)
        self._redis.zrem(self._lease_key, job_id)
        self._redis.hset(
            self._dead_letter_key,
            job_id,
            json.dumps(
                {
                    "job_id": job_id,
                    "reason_code": reason_code,
                    "reason_message": reason_message,
                    "dead_lettered_at": dead_lettered_at,
                    "delivery_count": effective_delivery_count,
                },
                sort_keys=True,
            ),
        )
        self._redis.hdel(self._delivery_count_key, job_id)

    def list_dead_letters(self, *, limit: int = 20) -> tuple[DeadLetterRecord, ...]:
        payload = self._redis.hgetall(self._dead_letter_key)
        records = [
            self._parse_dead_letter_record(raw_job_id, raw_payload)
            for raw_job_id, raw_payload in payload.items()
        ]
        records.sort(
            key=lambda record: (record.dead_lettered_at, record.job_id),
            reverse=True,
        )
        return tuple(records[: max(1, limit)])

    def get_dead_letter(self, job_id: str) -> DeadLetterRecord | None:
        payload = self._redis.hget(self._dead_letter_key, job_id)
        if payload is None:
            return None
        return self._parse_dead_letter_record(job_id, payload)

    def clear_dead_letter(self, job_id: str) -> bool:
        return self._redis.hdel(self._dead_letter_key, job_id) > 0

    def stats(self) -> QueueMetrics:
        return QueueMetrics(
            ready_depth=self._redis.llen(self._ready_key),
            inflight_depth=self._redis.llen(self._inflight_key),
            dead_letter_depth=self._redis.hlen(self._dead_letter_key),
        )

    @property
    def _ready_key(self) -> str:
        return self._queue_name

    @property
    def _inflight_key(self) -> str:
        return f"{self._queue_name}:inflight"

    @property
    def _lease_key(self) -> str:
        return f"{self._queue_name}:leases"

    @property
    def _delivery_count_key(self) -> str:
        return f"{self._queue_name}:delivery-counts"

    @property
    def _dead_letter_key(self) -> str:
        return f"{self._queue_name}:dead-letter"

    def _decode(self, value) -> str:
        if isinstance(value, bytes):
            return value.decode("utf-8")
        return str(value)

    def _parse_dead_letter_record(self, job_id, payload) -> DeadLetterRecord:
        normalized_job_id = self._decode(job_id)
        raw_payload = json.loads(self._decode(payload))
        return DeadLetterRecord(
            job_id=str(raw_payload.get("job_id") or normalized_job_id),
            reason_code=str(raw_payload.get("reason_code") or "job_dead_lettered"),
            reason_message=str(raw_payload.get("reason_message") or "job was dead-lettered"),
            dead_lettered_at=str(raw_payload.get("dead_lettered_at") or ""),
            delivery_count=int(raw_payload.get("delivery_count") or 0),
        )


class RedisQueueJobManager(SQLiteQueueJobManager):
    def __init__(
        self,
        *,
        job_store: JobStore,
        job_queue: JobQueueTransport,
        metrics_store: MetricsStore | None = None,
        execution_backend: str = "thread",
        retention_seconds: int = 0,
        result_webhook_notifier: ResultWebhookNotifier | None = None,
    ) -> None:
        super().__init__(
            job_store=job_store,
            metrics_store=metrics_store,
            execution_backend=execution_backend,
            retention_seconds=retention_seconds,
            dispatch_backend="redis",
            result_webhook_notifier=result_webhook_notifier,
        )
        self._job_queue = job_queue

    def queue_metrics(self) -> QueueMetrics:
        base_metrics = super().queue_metrics()
        transport_metrics = self._job_queue.stats()
        return base_metrics.model_copy(
            update={
                "ready_depth": transport_metrics.ready_depth,
                "inflight_depth": transport_metrics.inflight_depth,
                "dead_letter_depth": transport_metrics.dead_letter_depth,
            }
        )

    def list_dead_letters(self, limit: int = 20) -> DeadLetterListResponse:
        records = self._job_queue.list_dead_letters(limit=limit)
        items: list[DeadLetterEntry] = []
        for record in records:
            stored_job = self._job_store.get_job(record.job_id)
            items.append(
                DeadLetterEntry(
                    job_id=record.job_id,
                    reason_code=record.reason_code,
                    reason_message=record.reason_message,
                    dead_lettered_at=record.dead_lettered_at,
                    delivery_count=record.delivery_count,
                    job=(self._to_job_response(stored_job) if stored_job is not None else None),
                )
            )

        return DeadLetterListResponse(
            items=items,
            total=self._job_queue.stats().dead_letter_depth,
            limit=limit,
        )

    def get_dead_letter(self, job_id: str) -> DeadLetterEntry:
        record = self._job_queue.get_dead_letter(job_id)
        if record is None:
            raise KeyError(job_id)

        stored_job = self._job_store.get_job(record.job_id)
        return DeadLetterEntry(
            job_id=record.job_id,
            reason_code=record.reason_code,
            reason_message=record.reason_message,
            dead_lettered_at=record.dead_lettered_at,
            delivery_count=record.delivery_count,
            job=(self._to_job_response(stored_job) if stored_job is not None else None),
        )

    def retry_dead_letter(self, job_id: str) -> AnalysisJob:
        dead_letter_record = self._job_queue.get_dead_letter(job_id)
        if dead_letter_record is None:
            raise KeyError(job_id)

        stored_job = self._job_store.requeue_failed_job(job_id)
        if stored_job is None:
            raise KeyError(job_id)
        if stored_job.status != "queued":
            raise ServiceError(
                status_code=409,
                code="job_not_retriable",
                message=f"job in status '{stored_job.status}' cannot be retried from the dead-letter queue",
                request_id=stored_job.request_id,
                retryable=False,
            )

        self._job_queue.clear_dead_letter(job_id)
        self._job_queue.enqueue(job_id)
        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "job_dead_letter_retried",
            job_id=job_id,
            request_id=stored_job.request_id,
            ticker=stored_job.request_payload.get("ticker"),
            reason_code=dead_letter_record.reason_code,
            dispatch_backend="redis",
        )
        return self._to_job_response(stored_job)

    def retry_dead_letters(
        self,
        job_ids: list[str] | None = None,
        limit: int = 20,
    ) -> DeadLetterRetryBatchResponse:
        requested_job_ids = (
            list(job_ids)
            if job_ids
            else [item.job_id for item in self.list_dead_letters(limit=limit).items]
        )
        items: list[DeadLetterRetryBatchItem] = []
        retried_count = 0

        for job_id in requested_job_ids:
            try:
                job = self.retry_dead_letter(job_id)
            except KeyError:
                items.append(
                    DeadLetterRetryBatchItem(
                        job_id=job_id,
                        status="failed",
                        error=JobError(
                            code="job_not_found",
                            message="dead-letter job not found",
                            retryable=False,
                        ),
                    )
                )
                continue
            except ServiceError as exc:
                items.append(
                    DeadLetterRetryBatchItem(
                        job_id=job_id,
                        status="failed",
                        error=exc.to_job_error(),
                    )
                )
                continue

            retried_count += 1
            items.append(
                DeadLetterRetryBatchItem(
                    job_id=job_id,
                    status="retried",
                    job=job,
                )
            )

        return DeadLetterRetryBatchResponse(
            requested_count=len(requested_job_ids),
            retried_count=retried_count,
            failed_count=len(requested_job_ids) - retried_count,
            items=items,
        )

    def delete_dead_letter(self, job_id: str) -> JobDeletionResponse:
        if self._job_queue.get_dead_letter(job_id) is None:
            raise KeyError(job_id)
        return self.delete_job(job_id)

    def inspect_job(self, job_id: str) -> JobInspectionResponse:
        base = super().inspect_job(job_id)
        dead_letter_record = self._job_queue.get_dead_letter(job_id)
        dead_letter_entry = None
        queue_delivery_count = self._job_queue.delivery_count(job_id)
        if dead_letter_record is not None:
            dead_letter_entry = DeadLetterEntry(
                job_id=dead_letter_record.job_id,
                reason_code=dead_letter_record.reason_code,
                reason_message=dead_letter_record.reason_message,
                dead_lettered_at=dead_letter_record.dead_lettered_at,
                delivery_count=dead_letter_record.delivery_count,
                job=base.job,
            )
            queue_delivery_count = dead_letter_record.delivery_count

        return base.model_copy(
            update={
                "queue_delivery_count": queue_delivery_count,
                "dead_letter": dead_letter_entry,
            }
        )

    def delete_job(self, job_id: str) -> JobDeletionResponse:
        deleted = super().delete_job(job_id)
        self._job_queue.clear_dead_letter(job_id)
        return deleted

    def _prune_jobs(self, older_than_seconds: int | None = None) -> int:
        effective_seconds = self._retention_seconds if older_than_seconds is None else older_than_seconds
        if effective_seconds <= 0 and older_than_seconds is None:
            return 0

        cutoff = _utc_now() - timedelta(seconds=max(0, effective_seconds))
        prunable_ids: list[str] = []
        for stored_job in self._job_store.load_jobs():
            if stored_job.status not in {"succeeded", "failed", "canceled"}:
                continue

            reference_time = datetime.fromisoformat(stored_job.finished_at or stored_job.created_at)
            if reference_time > cutoff:
                continue
            prunable_ids.append(stored_job.job_id)

        if not prunable_ids:
            return 0

        deleted = self._job_store.delete_jobs(prunable_ids)
        if deleted > 0:
            for job_id in prunable_ids:
                self._job_queue.clear_dead_letter(job_id)

        if deleted > 0 and self._metrics_store is not None:
            self._metrics_store.record_jobs_pruned(deleted)

        if deleted > 0:
            log_event(
                logging.getLogger(__name__),
                logging.INFO,
                "jobs_pruned",
                pruned_count=deleted,
                older_than_seconds=max(0, effective_seconds),
                dispatch_backend="redis",
            )

        return deleted

    def submit(self, request: AnalyzeRequest) -> AnalysisJob:
        request_id = request.request_id or uuid4().hex
        normalized_request = request.model_copy(update={"request_id": request_id})

        self._prune_jobs()

        existing = self._job_store.get_job_by_request_id(request_id)
        if existing is not None:
            log_event(
                logging.getLogger(__name__),
                logging.INFO,
                "job_reused",
                job_id=existing.job_id,
                request_id=request_id,
                ticker=existing.request_payload.get("ticker"),
            )
            return self._to_job_response(existing)

        job_id = uuid4().hex
        try:
            created = self._job_store.create_job(
                job_id=job_id,
                request_id=request_id,
                created_at=_isoformat(_utc_now()) or "",
                request_payload=normalized_request.model_dump(mode="json"),
            )
        except DuplicateRequestIdError:
            existing = self._job_store.get_job_by_request_id(request_id)
            if existing is None:
                raise
            return self._to_job_response(existing)

        self._job_queue.enqueue(job_id)

        if self._metrics_store is not None:
            self._metrics_store.record_job_submitted()

        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "job_submitted",
            job_id=job_id,
            request_id=request_id,
            ticker=normalized_request.ticker,
            dispatch_backend="redis",
        )
        return self._to_job_response(created)