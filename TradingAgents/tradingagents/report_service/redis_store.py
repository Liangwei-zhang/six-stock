from __future__ import annotations

from datetime import datetime
import json
import threading
from typing import Any

from .job_store import DuplicateRequestIdError, StoredJob


class RedisJobStore:
    def __init__(
        self,
        redis_client,
        *,
        namespace: str,
        description: str,
    ) -> None:
        self._redis = redis_client
        self._namespace = namespace.rstrip(":")
        self._description = description
        self._lock = threading.RLock()

    @classmethod
    def from_url(cls, redis_url: str, queue_name: str) -> "RedisJobStore":
        from redis import Redis

        return cls(
            Redis.from_url(redis_url, decode_responses=True),
            namespace=queue_name,
            description=f"{redis_url}#{queue_name}",
        )

    @property
    def path(self) -> str:
        return self._description

    def save_job(
        self,
        *,
        job_id: str,
        request_id: str,
        status: str,
        created_at: str,
        started_at: str | None,
        finished_at: str | None,
        duration_ms: int | None,
        attempt_count: int,
        request_payload: dict[str, Any],
        result_payload: dict[str, Any] | None,
        error_payload: dict[str, Any] | None,
        cancel_requested: bool = False,
    ) -> None:
        with self._lock:
            self._redis.set(self._request_key(request_id), job_id)
            self._redis.hset(
                self._job_key(job_id),
                mapping=self._job_mapping(
                    job_id=job_id,
                    request_id=request_id,
                    status=status,
                    created_at=created_at,
                    started_at=started_at,
                    finished_at=finished_at,
                    duration_ms=duration_ms,
                    attempt_count=attempt_count,
                    request_payload=request_payload,
                    result_payload=result_payload,
                    error_payload=error_payload,
                    cancel_requested=cancel_requested,
                ),
            )
            self._redis.zadd(
                self._index_key,
                {job_id: self._created_score(created_at)},
            )

    def create_job(
        self,
        *,
        job_id: str,
        request_id: str,
        created_at: str,
        request_payload: dict[str, Any],
    ) -> StoredJob:
        with self._lock:
            if not self._redis.set(self._request_key(request_id), job_id, nx=True):
                raise DuplicateRequestIdError(request_id)

            self._redis.hset(
                self._job_key(job_id),
                mapping=self._job_mapping(
                    job_id=job_id,
                    request_id=request_id,
                    status="queued",
                    created_at=created_at,
                    started_at=None,
                    finished_at=None,
                    duration_ms=None,
                    attempt_count=0,
                    request_payload=request_payload,
                    result_payload=None,
                    error_payload=None,
                    cancel_requested=False,
                ),
            )
            self._redis.zadd(
                self._index_key,
                {job_id: self._created_score(created_at)},
            )

        job = self.get_job(job_id)
        if job is None:
            raise KeyError(job_id)
        return job

    def load_jobs(self) -> list[StoredJob]:
        with self._lock:
            job_ids = self._redis.zrange(self._index_key, 0, -1)

        jobs: list[StoredJob] = []
        for raw_job_id in job_ids:
            job = self.get_job(self._decode(raw_job_id))
            if job is not None:
                jobs.append(job)
        return jobs

    def get_job(self, job_id: str) -> StoredJob | None:
        with self._lock:
            payload = self._redis.hgetall(self._job_key(job_id))
        if not payload:
            return None
        return self._mapping_to_job(payload)

    def get_job_by_request_id(self, request_id: str) -> StoredJob | None:
        with self._lock:
            job_id = self._redis.get(self._request_key(request_id))
        if job_id is None:
            return None
        return self.get_job(self._decode(job_id))

    def claim_next_queued_job(self, started_at: str) -> StoredJob | None:
        for stored_job in self.load_jobs():
            if stored_job.status != "queued":
                continue
            started = self.start_job(stored_job.job_id, started_at)
            if started is not None and started.status == "running":
                return started
        return None

    def start_job(self, job_id: str, started_at: str) -> StoredJob | None:
        with self._lock:
            current = self.get_job(job_id)
            if current is None or current.status != "queued":
                return current
            self._redis.hset(
                self._job_key(job_id),
                mapping={
                    "status": "running",
                    "started_at": started_at,
                    "finished_at": "",
                    "duration_ms": "",
                    "attempt_count": str(current.attempt_count + 1),
                    "error_json": "",
                    "cancel_requested": "0",
                },
            )
        return self.get_job(job_id)

    def start_retry(self, job_id: str, started_at: str) -> StoredJob | None:
        with self._lock:
            current = self.get_job(job_id)
            if current is None or current.status != "running":
                return current
            self._redis.hset(
                self._job_key(job_id),
                mapping={
                    "started_at": started_at,
                    "finished_at": "",
                    "duration_ms": "",
                    "attempt_count": str(current.attempt_count + 1),
                    "error_json": "",
                    "cancel_requested": "0",
                },
            )
        return self.get_job(job_id)

    def requeue_job(self, job_id: str) -> StoredJob | None:
        with self._lock:
            current = self.get_job(job_id)
            if current is None or current.status not in {"queued", "running"}:
                return current
            self._redis.hset(
                self._job_key(job_id),
                mapping={
                    "status": "queued",
                    "started_at": "",
                    "finished_at": "",
                    "duration_ms": "",
                    "result_json": "",
                    "error_json": "",
                    "cancel_requested": "0",
                },
            )
        return self.get_job(job_id)

    def requeue_failed_job(self, job_id: str) -> StoredJob | None:
        with self._lock:
            current = self.get_job(job_id)
            if current is None or current.status != "failed":
                return current
            self._redis.hset(
                self._job_key(job_id),
                mapping={
                    "status": "queued",
                    "started_at": "",
                    "finished_at": "",
                    "duration_ms": "",
                    "result_json": "",
                    "error_json": "",
                    "cancel_requested": "0",
                },
            )
        return self.get_job(job_id)

    def dead_letter_job(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        error_payload: dict[str, Any],
    ) -> StoredJob | None:
        with self._lock:
            current = self.get_job(job_id)
            if current is None or current.status not in {"queued", "running"}:
                return current
            self._redis.hset(
                self._job_key(job_id),
                mapping={
                    "status": "failed",
                    "finished_at": finished_at,
                    "duration_ms": str(duration_ms),
                    "result_json": "",
                    "error_json": json.dumps(error_payload, sort_keys=True),
                    "cancel_requested": "0",
                },
            )
        return self.get_job(job_id)

    def cancel_job(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        allow_running: bool,
    ) -> StoredJob | None:
        with self._lock:
            current = self.get_job(job_id)
            if current is None:
                return None
            if current.status == "canceled":
                return current

            allowed_statuses = {"queued"}
            if allow_running:
                allowed_statuses.add("running")
            if current.status not in allowed_statuses:
                return current

            self._redis.hset(
                self._job_key(job_id),
                mapping={
                    "status": "canceled",
                    "finished_at": finished_at,
                    "duration_ms": str(duration_ms),
                    "error_json": json.dumps(
                        {
                            "code": "job_canceled",
                            "message": (
                                "job was canceled during execution"
                                if current.status == "running"
                                else "job was canceled before execution"
                            ),
                            "retryable": True,
                        },
                        sort_keys=True,
                    ),
                    "cancel_requested": "1",
                },
            )
        return self.get_job(job_id)

    def complete_job_succeeded(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        result_payload: dict[str, Any],
    ) -> StoredJob | None:
        with self._lock:
            current = self.get_job(job_id)
            if current is None or current.status != "running":
                return current
            self._redis.hset(
                self._job_key(job_id),
                mapping={
                    "status": "succeeded",
                    "finished_at": finished_at,
                    "duration_ms": str(duration_ms),
                    "result_json": json.dumps(result_payload, sort_keys=True),
                    "error_json": "",
                    "cancel_requested": "0",
                },
            )
        return self.get_job(job_id)

    def complete_job_failed(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        error_payload: dict[str, Any],
    ) -> StoredJob | None:
        with self._lock:
            current = self.get_job(job_id)
            if current is None or current.status != "running":
                return current
            self._redis.hset(
                self._job_key(job_id),
                mapping={
                    "status": "failed",
                    "finished_at": finished_at,
                    "duration_ms": str(duration_ms),
                    "error_json": json.dumps(error_payload, sort_keys=True),
                    "cancel_requested": "0",
                },
            )
        return self.get_job(job_id)

    def delete_jobs(self, job_ids: list[str]) -> int:
        deleted = 0
        with self._lock:
            for job_id in job_ids:
                current = self.get_job(job_id)
                if current is None:
                    continue
                self._redis.delete(self._job_key(job_id), self._request_key(current.request_id))
                self._redis.zrem(self._index_key, job_id)
                deleted += 1
        return deleted

    def mark_incomplete_jobs_interrupted(
        self,
        finished_at: str,
        statuses: tuple[str, ...] = ("queued", "running"),
    ) -> int:
        if not statuses:
            return 0

        interrupted = 0
        error_payload = json.dumps(
            {
                "code": "job_interrupted",
                "message": "job was interrupted by service restart",
                "retryable": True,
            },
            sort_keys=True,
        )
        with self._lock:
            for stored_job in self.load_jobs():
                if stored_job.status not in statuses:
                    continue
                self._redis.hset(
                    self._job_key(stored_job.job_id),
                    mapping={
                        "status": "failed",
                        "finished_at": finished_at,
                        "duration_ms": str(stored_job.duration_ms or 0),
                        "error_json": error_payload,
                        "cancel_requested": "0",
                    },
                )
                interrupted += 1
        return interrupted

    def _job_key(self, job_id: str) -> str:
        return f"{self._namespace}:job:{job_id}"

    def _request_key(self, request_id: str) -> str:
        return f"{self._namespace}:request:{request_id}"

    @property
    def _index_key(self) -> str:
        return f"{self._namespace}:index"

    def _created_score(self, created_at: str) -> float:
        return datetime.fromisoformat(created_at).timestamp()

    def _job_mapping(
        self,
        *,
        job_id: str,
        request_id: str,
        status: str,
        created_at: str,
        started_at: str | None,
        finished_at: str | None,
        duration_ms: int | None,
        attempt_count: int,
        request_payload: dict[str, Any],
        result_payload: dict[str, Any] | None,
        error_payload: dict[str, Any] | None,
        cancel_requested: bool,
    ) -> dict[str, str]:
        return {
            "job_id": job_id,
            "request_id": request_id,
            "status": status,
            "created_at": created_at,
            "started_at": started_at or "",
            "finished_at": finished_at or "",
            "duration_ms": "" if duration_ms is None else str(duration_ms),
            "attempt_count": str(attempt_count),
            "request_json": json.dumps(request_payload, sort_keys=True),
            "result_json": json.dumps(result_payload, sort_keys=True) if result_payload is not None else "",
            "error_json": json.dumps(error_payload, sort_keys=True) if error_payload is not None else "",
            "cancel_requested": "1" if cancel_requested else "0",
        }

    def _mapping_to_job(self, payload: dict[str, Any]) -> StoredJob:
        normalized = {self._decode(key): self._decode(value) for key, value in payload.items()}
        return StoredJob(
            job_id=normalized["job_id"],
            request_id=normalized["request_id"],
            status=normalized["status"],
            created_at=normalized["created_at"],
            started_at=normalized["started_at"] or None,
            finished_at=normalized["finished_at"] or None,
            duration_ms=int(normalized["duration_ms"]) if normalized["duration_ms"] else None,
            attempt_count=int(normalized.get("attempt_count", "0") or 0),
            request_payload=json.loads(normalized["request_json"]),
            result_payload=json.loads(normalized["result_json"]) if normalized.get("result_json") else None,
            error_payload=json.loads(normalized["error_json"]) if normalized.get("error_json") else None,
            cancel_requested=normalized.get("cancel_requested", "0") == "1",
        )

    def _decode(self, value: Any) -> str:
        if isinstance(value, bytes):
            return value.decode("utf-8")
        return str(value)