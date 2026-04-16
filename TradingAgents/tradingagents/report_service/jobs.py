from __future__ import annotations

import json
import logging
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable
from uuid import uuid4

from .executor import build_runtime_config
from .errors import ServiceError, to_service_error
from .job_store import SQLiteJobStore, StoredJob
from .observability import MetricsStore, log_event
from .report_artifacts import JobReportArtifactManager, build_report_translation_context
from .result_webhooks import ResultWebhookNotifier
from .schemas import AnalyzeRequest, AnalyzeResponse, AnalysisJob, JobDeletionResponse, JobError, JobInspectionResponse, JobListResponse, JobPruneResponse, JobResultResponse, JobStatusCounts, QueueMetrics


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _isoformat(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.isoformat()


def _parse_datetime(value: str | None) -> datetime | None:
    if value is None:
        return None
    return datetime.fromisoformat(value)


@dataclass
class JobRecord:
    job_id: str
    request: AnalyzeRequest
    status: str
    created_at: datetime
    attempt_count: int = 0
    started_at: datetime | None = None
    finished_at: datetime | None = None
    duration_ms: int | None = None
    result: AnalyzeResponse | None = None
    error: JobError | None = None
    future: Future | None = None
    process: subprocess.Popen[str] | None = None
    cancel_requested: bool = False


class JobExecutionCanceled(Exception):
    pass


class JobManager:
    def __init__(
        self,
        execute_analysis: Callable[[AnalyzeRequest], AnalyzeResponse],
        max_workers: int = 2,
        max_retries: int = 0,
        metrics_store: MetricsStore | None = None,
        job_store: SQLiteJobStore | None = None,
        execution_backend: str = "thread",
        job_timeout_seconds: int = 0,
        process_worker_executor: str = "tradingagents.report_service.executor:execute_analysis_to_payload",
        python_executable: str | None = None,
        retention_seconds: int = 0,
        result_webhook_notifier: ResultWebhookNotifier | None = None,
        report_artifact_manager: JobReportArtifactManager | None = None,
        report_translation_enabled: bool = False,
    ) -> None:
        self._execute_analysis = execute_analysis
        self._executor = ThreadPoolExecutor(
            max_workers=max_workers,
            thread_name_prefix="tradingagents-job",
        )
        self._lock = threading.Lock()
        self._jobs: dict[str, JobRecord] = {}
        self._request_index: dict[str, str] = {}
        self._metrics_store = metrics_store
        self._max_retries = max_retries
        self._job_store = job_store
        self._execution_backend = execution_backend
        self._job_timeout_seconds = job_timeout_seconds
        self._process_worker_executor = process_worker_executor
        self._python_executable = python_executable or sys.executable
        self._retention_seconds = retention_seconds
        self._result_webhook_notifier = result_webhook_notifier
        self._report_artifact_manager = report_artifact_manager
        self._report_translation_enabled = report_translation_enabled
        self._load_persisted_jobs()
        self._prune_jobs()

    def submit(self, request: AnalyzeRequest) -> AnalysisJob:
        request_id = request.request_id or uuid4().hex
        normalized_request = request.model_copy(update={"request_id": request_id})

        self._prune_jobs()

        with self._lock:
            existing_job_id = self._request_index.get(request_id)
            if existing_job_id is not None:
                existing_record = self._jobs.get(existing_job_id)
                if existing_record is not None:
                    log_event(
                        logging.getLogger(__name__),
                        logging.INFO,
                        "job_reused",
                        job_id=existing_job_id,
                        request_id=request_id,
                        ticker=existing_record.request.ticker,
                    )
                    return self._to_job_response(existing_record)
                self._request_index.pop(request_id, None)

        job_id = uuid4().hex
        record = JobRecord(
            job_id=job_id,
            request=normalized_request,
            status="queued",
            created_at=_utc_now(),
        )

        with self._lock:
            self._jobs[job_id] = record
            self._request_index[request_id] = job_id
            self._persist_job(record)
            record.future = self._executor.submit(self._run_job, job_id)

        self._prune_jobs()

        if self._metrics_store is not None:
            self._metrics_store.record_job_submitted()

        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "job_submitted",
            job_id=job_id,
            request_id=request_id,
            ticker=normalized_request.ticker,
        )

        return self.get_job(job_id)

    def get_job(self, job_id: str) -> AnalysisJob:
        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)
            return self._to_job_response(record)

    def get_result(self, job_id: str) -> JobResultResponse:
        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)
            return JobResultResponse(
                job=self._to_job_response(record),
                result=record.result,
            )

    def get_job_by_request_id(self, request_id: str) -> AnalysisJob:
        with self._lock:
            job_id = self._request_index.get(request_id)
            if job_id is None:
                raise KeyError(request_id)
        return self.get_job(job_id)

    def get_result_by_request_id(self, request_id: str) -> JobResultResponse:
        with self._lock:
            job_id = self._request_index.get(request_id)
            if job_id is None:
                raise KeyError(request_id)
        return self.get_result(job_id)

    def inspect_job(self, job_id: str) -> JobInspectionResponse:
        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)
            return JobInspectionResponse(
                job=self._to_job_response(record),
                request_payload=record.request,
                result_payload=record.result,
                error_payload=record.error,
                cancel_requested=record.cancel_requested,
                dispatch_backend="local",
            )

    def list_jobs(
        self,
        request_id: str | None = None,
        status: str | None = None,
        limit: int = 20,
    ) -> JobListResponse:
        with self._lock:
            records = list(self._jobs.values())

        filtered_records = [
            record
            for record in records
            if (request_id is None or record.request.request_id == request_id)
            and (status is None or record.status == status)
        ]
        filtered_records.sort(key=lambda record: (record.created_at, record.job_id), reverse=True)

        return JobListResponse(
            items=[self._to_job_response(record) for record in filtered_records[:limit]],
            total=len(filtered_records),
            limit=limit,
            request_id=request_id,
            status=status,
        )

    def delete_job(self, job_id: str) -> JobDeletionResponse:
        deleted_record: JobRecord | None = None

        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)

            if record.status not in {"succeeded", "failed", "canceled"}:
                raise ServiceError(
                    status_code=409,
                    code="job_not_deletable",
                    message=f"job in status '{record.status}' cannot be deleted",
                    request_id=record.request.request_id,
                    retryable=False,
                )

            deleted_record = record
            del self._jobs[job_id]

            request_id = record.request.request_id
            if request_id and self._request_index.get(request_id) == job_id:
                del self._request_index[request_id]

        if self._job_store is not None:
            self._job_store.delete_jobs([job_id])

        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "job_deleted",
            job_id=job_id,
            request_id=deleted_record.request.request_id,
            ticker=deleted_record.request.ticker,
            status=deleted_record.status,
        )

        return JobDeletionResponse(job=self._to_job_response(deleted_record))

    def delete_job_by_request_id(self, request_id: str) -> JobDeletionResponse:
        with self._lock:
            job_id = self._request_index.get(request_id)
            if job_id is None:
                raise KeyError(request_id)
        return self.delete_job(job_id)

    def prune_jobs(self, older_than_seconds: int = 0) -> JobPruneResponse:
        pruned_count = self._prune_jobs(older_than_seconds=older_than_seconds)
        return JobPruneResponse(
            pruned_count=pruned_count,
            older_than_seconds=older_than_seconds,
            remaining_jobs_total=self.total_jobs(),
        )

    def cancel(self, job_id: str) -> AnalysisJob:
        canceled_response: AnalysisJob | None = None
        running_process: subprocess.Popen[str] | None = None
        running_request_id: str | None = None
        running_ticker: str | None = None

        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)

            if record.status == "canceled":
                return self._to_job_response(record)

            if record.status == "queued" and record.future is not None and record.future.cancel():
                record.status = "canceled"
                record.finished_at = _utc_now()
                record.duration_ms = 0
                record.error = JobError(
                    code="job_canceled",
                    message="job was canceled before execution",
                    retryable=True,
                )
                self._persist_job(record)

                log_event(
                    logging.getLogger(__name__),
                    logging.INFO,
                    "job_canceled",
                    job_id=job_id,
                    request_id=record.request.request_id,
                    ticker=record.request.ticker,
                )
                canceled_response = self._to_job_response(record)

            if (
                canceled_response is None
                and record.status == "running"
                and self._execution_backend == "process"
            ):
                record.cancel_requested = True
                record.status = "canceled"
                record.finished_at = _utc_now()
                record.duration_ms = _duration_between(record.started_at, record.finished_at)
                record.error = JobError(
                    code="job_canceled",
                    message="job was canceled during execution",
                    retryable=True,
                )
                running_process = record.process
                running_request_id = record.request.request_id
                running_ticker = record.request.ticker
                record.process = None
                self._persist_job(record)
                canceled_response = self._to_job_response(record)

        if canceled_response is not None:
            if running_process is not None:
                self._terminate_process(running_process)

            log_event(
                logging.getLogger(__name__),
                logging.INFO,
                "job_canceled",
                job_id=job_id,
                request_id=running_request_id,
                ticker=running_ticker,
            )
            self._handle_terminal_job(
                job=canceled_response,
                request=record.request,
                result=None,
            )
            self._prune_jobs()
            return canceled_response

        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                raise KeyError(job_id)

            if record.status == "running":
                raise ServiceError(
                    status_code=409,
                    code="job_not_cancelable",
                    message="running jobs cannot be canceled in the in-memory executor",
                    request_id=record.request.request_id,
                    retryable=False,
                )

            if record.status in {"succeeded", "failed"}:
                raise ServiceError(
                    status_code=409,
                    code="job_not_cancelable",
                    message=f"job in status '{record.status}' cannot be canceled",
                    request_id=record.request.request_id,
                    retryable=False,
                )

            raise ServiceError(
                status_code=409,
                code="job_not_cancelable",
                message="job cannot be canceled in its current state",
                request_id=record.request.request_id,
                retryable=False,
            )

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=False)

    def status_counts(self) -> JobStatusCounts:
        counts = {status: 0 for status in JobStatusCounts.model_fields}
        with self._lock:
            for record in self._jobs.values():
                counts[record.status] = counts.get(record.status, 0) + 1
        return JobStatusCounts(**counts)

    def total_jobs(self) -> int:
        with self._lock:
            return len(self._jobs)

    def queue_metrics(self) -> QueueMetrics:
        with self._lock:
            records = list(self._jobs.values())

        oldest_queued_age_seconds: float | None = None
        queued_records = [record for record in records if record.status == "queued"]
        if queued_records:
            oldest_created_at = min(record.created_at for record in queued_records)
            oldest_queued_age_seconds = max(
                0.0,
                (_utc_now() - oldest_created_at).total_seconds(),
            )

        return QueueMetrics(
            ready_depth=len(queued_records),
            inflight_depth=sum(1 for record in records if record.status == "running"),
            oldest_ready_age_seconds=oldest_queued_age_seconds,
        )

    def _run_job(self, job_id: str) -> None:
        with self._lock:
            record = self._jobs[job_id]
            record.status = "running"
            record.started_at = _utc_now()
            self._persist_job(record)

        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "job_started",
            job_id=job_id,
            request_id=record.request.request_id,
            ticker=record.request.ticker,
        )

        started_perf = time.perf_counter()

        while True:
            with self._lock:
                record = self._jobs[job_id]
                record.attempt_count += 1
                attempt_count = record.attempt_count
                record.cancel_requested = False
                self._persist_job(record)

            try:
                result = self._execute_job_attempt(record)
            except JobExecutionCanceled:
                return
            except Exception as exc:
                error = to_service_error(exc, request_id=record.request.request_id)

                if error.retryable and attempt_count <= self._max_retries:
                    if self._metrics_store is not None:
                        self._metrics_store.record_job_retry()

                    log_event(
                        logging.getLogger(__name__),
                        logging.WARNING,
                        "job_retrying",
                        job_id=job_id,
                        request_id=record.request.request_id,
                        ticker=record.request.ticker,
                        attempt_count=attempt_count,
                        max_retries=self._max_retries,
                        error_code=error.code,
                    )
                    continue

                with self._lock:
                    record = self._jobs[job_id]
                    record.status = "failed"
                    record.finished_at = _utc_now()
                    record.duration_ms = int((time.perf_counter() - started_perf) * 1000)
                    record.error = error.to_job_error()
                    self._persist_job(record)
                    terminal_job = self._to_job_response(record)

                log_event(
                    logging.getLogger(__name__),
                    logging.ERROR,
                    "job_failed",
                    job_id=job_id,
                    request_id=record.request.request_id,
                    ticker=record.request.ticker,
                    attempt_count=attempt_count,
                    error_code=error.code,
                    status_code=error.status_code,
                )
                self._handle_terminal_job(
                    job=terminal_job,
                    request=record.request,
                    result=None,
                )
                self._prune_jobs()
                return

            break

        with self._lock:
            record = self._jobs[job_id]
            record.status = "succeeded"
            record.finished_at = _utc_now()
            record.duration_ms = result.duration_ms
            record.result = result
            record.error = None
            self._persist_job(record)
            terminal_job = self._to_job_response(record)
            terminal_result = record.result

        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "job_succeeded",
            job_id=job_id,
            request_id=record.request.request_id,
            ticker=record.request.ticker,
            attempt_count=record.attempt_count,
            duration_ms=result.duration_ms,
        )
        self._handle_terminal_job(
            job=terminal_job,
            request=record.request,
            result=terminal_result,
        )
        self._prune_jobs()

    def _handle_terminal_job(
        self,
        *,
        job: AnalysisJob,
        request: AnalyzeRequest,
        result: AnalyzeResponse | None,
    ) -> None:
        if self._report_artifact_manager is not None:
            translation_context = None
            if result is not None:
                translation_context = build_report_translation_context(
                    runtime_config=build_runtime_config(request),
                    enabled=self._report_translation_enabled,
                )
            try:
                self._report_artifact_manager.ensure_markdown_report(
                    job=job,
                    result=result,
                    translation_context=translation_context,
                )
            except Exception as exc:
                log_event(
                    logging.getLogger(__name__),
                    logging.WARNING,
                    "job_report_artifact_generation_failed",
                    job_id=job.job_id,
                    request_id=job.request_id,
                    ticker=job.ticker,
                    error_message=str(exc),
                )

        if self._result_webhook_notifier is not None:
            self._result_webhook_notifier.notify_terminal(
                job=job,
                result=result,
            )

    def _to_job_response(self, record: JobRecord) -> AnalysisJob:
        return AnalysisJob(
            job_id=record.job_id,
            request_id=record.request.request_id or "",
            status=record.status,
            ticker=record.request.ticker,
            analysis_date=record.request.analysis_date.isoformat(),
            selected_analysts=list(record.request.selected_analysts),
            created_at=_isoformat(record.created_at) or "",
            started_at=_isoformat(record.started_at),
            finished_at=_isoformat(record.finished_at),
            duration_ms=record.duration_ms,
            attempt_count=record.attempt_count,
            error=record.error,
        )

    def _load_persisted_jobs(self) -> None:
        if self._job_store is None:
            return

        interrupted_count = self._job_store.mark_incomplete_jobs_interrupted(
            _isoformat(_utc_now()) or ""
        )
        if interrupted_count:
            log_event(
                logging.getLogger(__name__),
                logging.WARNING,
                "jobs_reconciled_after_restart",
                interrupted_jobs=interrupted_count,
                store_path=self._job_store.path,
            )

        for stored_job in self._job_store.load_jobs():
            record = self._record_from_stored_job(stored_job)
            self._jobs[record.job_id] = record
            request_id = record.request.request_id
            if request_id:
                self._request_index[request_id] = record.job_id

    def _record_from_stored_job(self, stored_job: StoredJob) -> JobRecord:
        return JobRecord(
            job_id=stored_job.job_id,
            request=AnalyzeRequest.model_validate(stored_job.request_payload),
            status=stored_job.status,
            created_at=_parse_datetime(stored_job.created_at) or _utc_now(),
            attempt_count=stored_job.attempt_count,
            started_at=_parse_datetime(stored_job.started_at),
            finished_at=_parse_datetime(stored_job.finished_at),
            duration_ms=stored_job.duration_ms,
            result=(
                AnalyzeResponse.model_validate(stored_job.result_payload)
                if stored_job.result_payload is not None
                else None
            ),
            error=(
                JobError.model_validate(stored_job.error_payload)
                if stored_job.error_payload is not None
                else None
            ),
            cancel_requested=stored_job.cancel_requested,
        )

    def _persist_job(self, record: JobRecord) -> None:
        if self._job_store is None:
            return

        request_id = record.request.request_id or ""
        if not request_id:
            return

        self._job_store.save_job(
            job_id=record.job_id,
            request_id=request_id,
            status=record.status,
            created_at=_isoformat(record.created_at) or "",
            started_at=_isoformat(record.started_at),
            finished_at=_isoformat(record.finished_at),
            duration_ms=record.duration_ms,
            attempt_count=record.attempt_count,
            request_payload=record.request.model_dump(mode="json"),
            result_payload=(
                record.result.model_dump(mode="json")
                if record.result is not None
                else None
            ),
            error_payload=(
                record.error.model_dump(mode="json")
                if record.error is not None
                else None
            ),
            cancel_requested=record.cancel_requested,
        )

    def _prune_jobs(self, older_than_seconds: int | None = None) -> int:
        effective_seconds = self._retention_seconds if older_than_seconds is None else older_than_seconds
        if effective_seconds <= 0 and older_than_seconds is None:
            return 0

        cutoff = _utc_now() - timedelta(seconds=max(0, effective_seconds))
        pruned_job_ids: list[str] = []

        with self._lock:
            for job_id, record in list(self._jobs.items()):
                if record.status not in {"succeeded", "failed", "canceled"}:
                    continue

                reference_time = record.finished_at or record.created_at
                if reference_time > cutoff:
                    continue

                pruned_job_ids.append(job_id)
                del self._jobs[job_id]

                request_id = record.request.request_id
                if request_id and self._request_index.get(request_id) == job_id:
                    del self._request_index[request_id]

        if not pruned_job_ids:
            return 0

        if self._job_store is not None:
            self._job_store.delete_jobs(pruned_job_ids)

        if self._metrics_store is not None:
            self._metrics_store.record_jobs_pruned(len(pruned_job_ids))

        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "jobs_pruned",
            pruned_count=len(pruned_job_ids),
            older_than_seconds=max(0, effective_seconds),
        )
        return len(pruned_job_ids)

    def _execute_job_attempt(self, record: JobRecord) -> AnalyzeResponse:
        if self._execution_backend == "process":
            return self._execute_job_attempt_in_process(record)
        return self._execute_analysis(record.request)

    def _execute_job_attempt_in_process(self, record: JobRecord) -> AnalyzeResponse:
        if self._metrics_store is not None:
            self._metrics_store.record_analysis_started("job")

        with self._lock:
            current_record = self._jobs[record.job_id]
            if current_record.status == "canceled" or current_record.cancel_requested:
                raise JobExecutionCanceled()

        work_dir = Path(tempfile.mkdtemp(prefix=f"tradingagents-job-{record.job_id[:8]}-"))
        request_file = work_dir / "request.json"
        output_file = work_dir / "output.json"
        request_file.write_text(
            json.dumps(record.request.model_dump(mode="json"), sort_keys=True),
            encoding="utf-8",
        )

        command = [
            self._python_executable,
            "-m",
            "tradingagents.report_service.worker_runner",
            str(request_file),
            str(output_file),
            self._process_worker_executor,
        ]

        process = subprocess.Popen(command)
        with self._lock:
            current_record = self._jobs[record.job_id]
            if current_record.status == "canceled" or current_record.cancel_requested:
                self._persist_job(current_record)
                self._terminate_process(process)
                raise JobExecutionCanceled()
            current_record.process = process
            self._persist_job(current_record)

        try:
            try:
                if self._job_timeout_seconds > 0:
                    process.wait(timeout=self._job_timeout_seconds)
                else:
                    process.wait()
            except subprocess.TimeoutExpired as exc:
                self._terminate_process(process)
                with self._lock:
                    current_record = self._jobs[record.job_id]
                    current_record.process = None
                    self._persist_job(current_record)

                message = (
                    f"analysis exceeded timeout of {self._job_timeout_seconds} seconds"
                )
                if self._metrics_store is not None:
                    self._metrics_store.record_analysis_failed(
                        "job",
                        self._job_timeout_seconds * 1000,
                        "analysis_timeout",
                    )
                raise ServiceError(
                    status_code=504,
                    code="analysis_timeout",
                    message=message,
                    request_id=record.request.request_id,
                    retryable=True,
                ) from exc

            with self._lock:
                current_record = self._jobs[record.job_id]
                current_record.process = None
                current_status = current_record.status
                cancel_requested = current_record.cancel_requested
                self._persist_job(current_record)

            if current_status == "canceled" or cancel_requested:
                raise JobExecutionCanceled()

            if not output_file.exists():
                if self._metrics_store is not None:
                    self._metrics_store.record_analysis_failed(
                        "job",
                        0,
                        "worker_failed",
                    )
                raise ServiceError(
                    status_code=500,
                    code="worker_failed",
                    message="subprocess worker exited without producing an output payload",
                    request_id=record.request.request_id,
                    retryable=True,
                )

            payload = json.loads(output_file.read_text(encoding="utf-8"))
            if payload.get("status") == "succeeded":
                result = AnalyzeResponse.model_validate(payload["result"])
                if self._metrics_store is not None:
                    self._metrics_store.record_analysis_succeeded(
                        "job",
                        result.duration_ms,
                        result.token_usage.model_dump(),
                    )
                return result

            error_payload = payload.get("error") or {
                "code": "worker_failed",
                "message": "subprocess worker failed without a structured error payload",
                "retryable": True,
            }
            error = JobError.model_validate(error_payload)
            status_code = int(payload.get("status_code", 500))
            if self._metrics_store is not None:
                self._metrics_store.record_analysis_failed(
                    "job",
                    0,
                    error.code or "worker_failed",
                )
            raise ServiceError(
                status_code=status_code,
                code=error.code or "worker_failed",
                message=error.message,
                request_id=record.request.request_id,
                retryable=error.retryable,
            )
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    def _terminate_process(self, process: subprocess.Popen[str]) -> None:
        if process.poll() is not None:
            return
        process.terminate()
        try:
            process.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=1.0)


def _duration_between(started_at: datetime | None, finished_at: datetime | None) -> int:
    if started_at is None or finished_at is None:
        return 0
    return max(0, int((finished_at - started_at).total_seconds() * 1000))