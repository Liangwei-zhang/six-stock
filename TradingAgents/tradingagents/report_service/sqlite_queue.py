from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from .errors import ServiceError
from .job_store import DuplicateRequestIdError, JobStore, StoredJob
from .observability import MetricsStore, log_event
from .result_webhooks import ResultWebhookNotifier
from .schemas import AnalyzeRequest, AnalyzeResponse, AnalysisJob, JobDeletionResponse, JobError, JobInspectionResponse, JobListResponse, JobPruneResponse, JobResultResponse, JobStatusCounts, QueueMetrics


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _isoformat(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.isoformat()


def _duration_between(started_at: str | None, finished_at: datetime) -> int:
    if started_at is None:
        return 0
    started = datetime.fromisoformat(started_at)
    return max(0, int((finished_at - started).total_seconds() * 1000))


class SQLiteQueueJobManager:
    def __init__(
        self,
        *,
        job_store: JobStore,
        metrics_store: MetricsStore | None = None,
        execution_backend: str = "thread",
        retention_seconds: int = 0,
        dispatch_backend: str = "sqlite",
        result_webhook_notifier: ResultWebhookNotifier | None = None,
    ) -> None:
        self._job_store = job_store
        self._metrics_store = metrics_store
        self._execution_backend = execution_backend
        self._retention_seconds = retention_seconds
        self._dispatch_backend = dispatch_backend
        self._result_webhook_notifier = result_webhook_notifier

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

        if self._metrics_store is not None:
            self._metrics_store.record_job_submitted()

        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "job_submitted",
            job_id=job_id,
            request_id=request_id,
            ticker=normalized_request.ticker,
            dispatch_backend=self._dispatch_backend,
        )
        return self._to_job_response(created)

    def get_job(self, job_id: str) -> AnalysisJob:
        stored_job = self._job_store.get_job(job_id)
        if stored_job is None:
            raise KeyError(job_id)
        return self._to_job_response(stored_job)

    def get_result(self, job_id: str) -> JobResultResponse:
        stored_job = self._job_store.get_job(job_id)
        if stored_job is None:
            raise KeyError(job_id)
        return JobResultResponse(
            job=self._to_job_response(stored_job),
            result=self._to_result(stored_job),
        )

    def get_job_by_request_id(self, request_id: str) -> AnalysisJob:
        stored_job = self._job_store.get_job_by_request_id(request_id)
        if stored_job is None:
            raise KeyError(request_id)
        return self._to_job_response(stored_job)

    def get_result_by_request_id(self, request_id: str) -> JobResultResponse:
        stored_job = self._job_store.get_job_by_request_id(request_id)
        if stored_job is None:
            raise KeyError(request_id)
        return JobResultResponse(
            job=self._to_job_response(stored_job),
            result=self._to_result(stored_job),
        )

    def inspect_job(self, job_id: str) -> JobInspectionResponse:
        stored_job = self._job_store.get_job(job_id)
        if stored_job is None:
            raise KeyError(job_id)
        return JobInspectionResponse(
            job=self._to_job_response(stored_job),
            request_payload=AnalyzeRequest.model_validate(stored_job.request_payload),
            result_payload=self._to_result(stored_job),
            error_payload=(JobError.model_validate(stored_job.error_payload) if stored_job.error_payload else None),
            cancel_requested=stored_job.cancel_requested,
            dispatch_backend=self._dispatch_backend,
        )

    def list_jobs(
        self,
        request_id: str | None = None,
        status: str | None = None,
        limit: int = 20,
    ) -> JobListResponse:
        stored_jobs = self._filtered_jobs(request_id=request_id, status=status)
        return JobListResponse(
            items=[self._to_job_response(job) for job in stored_jobs[:limit]],
            total=len(stored_jobs),
            limit=limit,
            request_id=request_id,
            status=status,
        )

    def delete_job(self, job_id: str) -> JobDeletionResponse:
        stored_job = self._job_store.get_job(job_id)
        if stored_job is None:
            raise KeyError(job_id)

        if stored_job.status not in {"succeeded", "failed", "canceled"}:
            raise ServiceError(
                status_code=409,
                code="job_not_deletable",
                message=f"job in status '{stored_job.status}' cannot be deleted",
                request_id=stored_job.request_id,
                retryable=False,
            )

        deleted = self._job_store.delete_jobs([job_id])
        if deleted <= 0:
            raise KeyError(job_id)

        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "job_deleted",
            job_id=job_id,
            request_id=stored_job.request_id,
            ticker=stored_job.request_payload.get("ticker"),
            status=stored_job.status,
        )

        return JobDeletionResponse(job=self._to_job_response(stored_job))

    def delete_job_by_request_id(self, request_id: str) -> JobDeletionResponse:
        stored_job = self._job_store.get_job_by_request_id(request_id)
        if stored_job is None:
            raise KeyError(request_id)
        return self.delete_job(stored_job.job_id)

    def prune_jobs(self, older_than_seconds: int = 0) -> JobPruneResponse:
        pruned_count = self._prune_jobs(older_than_seconds=older_than_seconds)
        return JobPruneResponse(
            pruned_count=pruned_count,
            older_than_seconds=older_than_seconds,
            remaining_jobs_total=self.total_jobs(),
        )

    def cancel(self, job_id: str) -> AnalysisJob:
        while True:
            stored_job = self._job_store.get_job(job_id)
            if stored_job is None:
                raise KeyError(job_id)

            if stored_job.status == "canceled":
                return self._to_job_response(stored_job)

            if stored_job.status == "queued":
                canceled = self._job_store.cancel_job(
                    job_id=job_id,
                    finished_at=_isoformat(_utc_now()) or "",
                    duration_ms=0,
                    allow_running=False,
                )
                if canceled is None:
                    raise KeyError(job_id)
                if canceled.status == "queued":
                    continue
                if self._result_webhook_notifier is not None:
                    self._result_webhook_notifier.notify_terminal(
                        job=self._to_job_response(canceled),
                        result=None,
                    )
                return self._to_job_response(canceled)

            if stored_job.status == "running" and self._execution_backend == "process":
                finished_at = _utc_now()
                canceled = self._job_store.cancel_job(
                    job_id=job_id,
                    finished_at=_isoformat(finished_at) or "",
                    duration_ms=_duration_between(stored_job.started_at, finished_at),
                    allow_running=True,
                )
                if canceled is None:
                    raise KeyError(job_id)
                if canceled.status == "running":
                    continue
                return self._to_job_response(canceled)

            if stored_job.status == "running":
                raise ServiceError(
                    status_code=409,
                    code="job_not_cancelable",
                    message="running jobs cannot be canceled unless the worker uses process execution",
                    request_id=stored_job.request_id,
                    retryable=False,
                )

            if stored_job.status in {"succeeded", "failed"}:
                raise ServiceError(
                    status_code=409,
                    code="job_not_cancelable",
                    message=f"job in status '{stored_job.status}' cannot be canceled",
                    request_id=stored_job.request_id,
                    retryable=False,
                )

            raise ServiceError(
                status_code=409,
                code="job_not_cancelable",
                message="job cannot be canceled in its current state",
                request_id=stored_job.request_id,
                retryable=False,
            )

    def shutdown(self) -> None:
        return None

    def status_counts(self) -> JobStatusCounts:
        counts = {status_name: 0 for status_name in JobStatusCounts.model_fields}
        for stored_job in self._job_store.load_jobs():
            counts[stored_job.status] = counts.get(stored_job.status, 0) + 1
        return JobStatusCounts(**counts)

    def total_jobs(self) -> int:
        return len(self._job_store.load_jobs())

    def queue_metrics(self) -> QueueMetrics:
        stored_jobs = self._job_store.load_jobs()
        queued_jobs = [job for job in stored_jobs if job.status == "queued"]
        oldest_ready_age_seconds: float | None = None
        if queued_jobs:
            oldest_created_at = min(datetime.fromisoformat(job.created_at) for job in queued_jobs)
            oldest_ready_age_seconds = max(
                0.0,
                (_utc_now() - oldest_created_at).total_seconds(),
            )

        return QueueMetrics(
            ready_depth=len(queued_jobs),
            inflight_depth=sum(1 for job in stored_jobs if job.status == "running"),
            oldest_ready_age_seconds=oldest_ready_age_seconds,
        )

    def _filtered_jobs(
        self,
        *,
        request_id: str | None,
        status: str | None,
    ) -> list[StoredJob]:
        stored_jobs = [
            job
            for job in self._job_store.load_jobs()
            if (request_id is None or job.request_id == request_id)
            and (status is None or job.status == status)
        ]
        stored_jobs.sort(key=lambda job: (job.created_at, job.job_id), reverse=True)
        return stored_jobs

    def _prune_jobs(self, older_than_seconds: int | None = None) -> int:
        effective_seconds = self._retention_seconds if older_than_seconds is None else older_than_seconds
        if effective_seconds <= 0 and older_than_seconds is None:
            return 0

        cutoff = _utc_now() - timedelta(seconds=max(0, effective_seconds))
        prunable_ids = []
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
        if deleted > 0 and self._metrics_store is not None:
            self._metrics_store.record_jobs_pruned(deleted)

        if deleted > 0:
            log_event(
                logging.getLogger(__name__),
                logging.INFO,
                "jobs_pruned",
                pruned_count=deleted,
                older_than_seconds=max(0, effective_seconds),
                dispatch_backend=self._dispatch_backend,
            )

        return deleted

    def _to_job_response(self, stored_job: StoredJob) -> AnalysisJob:
        request = AnalyzeRequest.model_validate(stored_job.request_payload)
        return AnalysisJob(
            job_id=stored_job.job_id,
            request_id=stored_job.request_id,
            status=stored_job.status,
            ticker=request.ticker,
            analysis_date=request.analysis_date.isoformat(),
            selected_analysts=list(request.selected_analysts),
            created_at=stored_job.created_at,
            started_at=stored_job.started_at,
            finished_at=stored_job.finished_at,
            duration_ms=stored_job.duration_ms,
            attempt_count=stored_job.attempt_count,
            error=(JobError.model_validate(stored_job.error_payload) if stored_job.error_payload else None),
        )

    def _to_result(self, stored_job: StoredJob) -> AnalyzeResponse | None:
        if stored_job.result_payload is None:
            return None
        return AnalyzeResponse.model_validate(stored_job.result_payload)