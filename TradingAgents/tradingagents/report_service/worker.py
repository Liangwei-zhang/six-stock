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
from datetime import datetime, timezone
from typing import Callable

from .config import get_service_settings
from .executor import build_runtime_config
from .errors import ServiceError, to_service_error
from .executor import execute_analysis_request
from .job_store import JobStore, SQLiteJobStore, StoredJob
from .observability import log_event
from .redis_metrics import RedisMetricsStore
from .redis_queue import JobQueueTransport, RedisJobQueue
from .redis_store import RedisJobStore
from .report_artifacts import JobReportArtifactManager, build_report_translation_context
from .result_webhooks import ResultWebhookConfig, ResultWebhookNotifier, build_analysis_job_from_stored_job, build_result_from_stored_job
from .schemas import AnalyzeRequest, AnalyzeResponse
from .sqlite_metrics import SQLiteMetricsStore

logger = logging.getLogger(__name__)


class JobExecutionCanceled(Exception):
    pass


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


class SQLiteQueueWorker:
    def __init__(
        self,
        *,
        job_store: JobStore,
        max_retries: int = 0,
        execution_backend: str = "thread",
        job_timeout_seconds: int = 0,
        process_worker_executor: str = "tradingagents.report_service.executor:execute_analysis_to_payload",
        python_executable: str | None = None,
        poll_interval_ms: int = 250,
        execute_analysis: Callable[[AnalyzeRequest], AnalyzeResponse] | None = None,
        reconcile_running_jobs: bool = True,
        metrics_store: SQLiteMetricsStore | RedisMetricsStore | None = None,
        dispatch_backend: str = "sqlite",
        result_webhook_notifier: ResultWebhookNotifier | None = None,
        report_artifact_manager: JobReportArtifactManager | None = None,
        report_translation_enabled: bool = False,
    ) -> None:
        self._job_store = job_store
        self._max_retries = max_retries
        self._execution_backend = execution_backend
        self._job_timeout_seconds = job_timeout_seconds
        self._process_worker_executor = process_worker_executor
        self._python_executable = python_executable or sys.executable
        self._poll_interval_ms = max(1, poll_interval_ms)
        self._metrics_store = metrics_store
        if self._metrics_store is None and isinstance(job_store, SQLiteJobStore):
            self._metrics_store = SQLiteMetricsStore(job_store.path)
        self._dispatch_backend = dispatch_backend
        self._result_webhook_notifier = result_webhook_notifier
        self._report_artifact_manager = report_artifact_manager
        self._report_translation_enabled = report_translation_enabled
        self._execute_analysis = execute_analysis or (
            lambda request: execute_analysis_request(
                request,
                metrics_store=self._metrics_store,
                source="job",
            )
        )
        if reconcile_running_jobs:
            interrupted_count = self._job_store.mark_incomplete_jobs_interrupted(
                _isoformat(_utc_now()) or "",
                statuses=("running",),
            )
            if interrupted_count:
                log_event(
                    logger,
                    logging.WARNING,
                    "jobs_reconciled_after_worker_restart",
                    interrupted_jobs=interrupted_count,
                    store_path=self._job_store.path,
                    dispatch_backend=self._dispatch_backend,
                )

    def run_forever(self) -> None:
        while True:
            processed = self.process_next_job()
            if not processed:
                time.sleep(self._poll_interval_ms / 1000)

    def process_next_job(self) -> bool:
        claimed = self._job_store.claim_next_queued_job(_isoformat(_utc_now()) or "")
        if claimed is None:
            return False

        return self._process_claimed_job(claimed)

    def _on_job_succeeded(
        self,
        job_id: str,
        request: AnalyzeRequest,
        result: AnalyzeResponse,
    ) -> None:
        self._notify_terminal_job(job_id)

    def _on_job_failed(
        self,
        job_id: str,
        request: AnalyzeRequest,
        error: ServiceError,
    ) -> None:
        self._notify_terminal_job(job_id)

    def _on_job_canceled(self, job_id: str, request: AnalyzeRequest) -> None:
        self._notify_terminal_job(job_id)

    def _on_job_missing(self, job_id: str) -> None:
        return None

    def _process_claimed_job(self, claimed: StoredJob) -> bool:
        request = AnalyzeRequest.model_validate(claimed.request_payload)
        log_event(
            logger,
            logging.INFO,
            "job_started",
            job_id=claimed.job_id,
            request_id=request.request_id,
            ticker=request.ticker,
            dispatch_backend=self._dispatch_backend,
        )
        started_perf = time.perf_counter()
        current = claimed

        while True:
            try:
                result = self._execute_job_attempt(current, request)
            except JobExecutionCanceled:
                self._on_job_canceled(current.job_id, request)
                log_event(
                    logger,
                    logging.INFO,
                    "job_canceled",
                    job_id=current.job_id,
                    request_id=request.request_id,
                    ticker=request.ticker,
                    dispatch_backend=self._dispatch_backend,
                )
                return True
            except Exception as exc:
                error = to_service_error(exc, request_id=request.request_id)
                refreshed = self._job_store.get_job(current.job_id)
                if refreshed is None:
                    self._on_job_missing(current.job_id)
                    return True
                if refreshed.status == "canceled" or refreshed.cancel_requested:
                    self._on_job_canceled(current.job_id, request)
                    return True

                if error.retryable and refreshed.attempt_count <= self._max_retries:
                    if self._metrics_store is not None:
                        self._metrics_store.record_job_retry()
                    current = self._job_store.start_retry(
                        current.job_id,
                        _isoformat(_utc_now()) or "",
                    ) or refreshed
                    log_event(
                        logger,
                        logging.WARNING,
                        "job_retrying",
                        job_id=current.job_id,
                        request_id=request.request_id,
                        ticker=request.ticker,
                        attempt_count=refreshed.attempt_count,
                        max_retries=self._max_retries,
                        error_code=error.code,
                        dispatch_backend=self._dispatch_backend,
                    )
                    continue

                finished_at = _utc_now()
                self._job_store.complete_job_failed(
                    job_id=current.job_id,
                    finished_at=_isoformat(finished_at) or "",
                    duration_ms=int((time.perf_counter() - started_perf) * 1000),
                    error_payload=error.to_job_error().model_dump(mode="json"),
                )
                self._on_job_failed(current.job_id, request, error)
                log_event(
                    logger,
                    logging.ERROR,
                    "job_failed",
                    job_id=current.job_id,
                    request_id=request.request_id,
                    ticker=request.ticker,
                    attempt_count=refreshed.attempt_count,
                    error_code=error.code,
                    status_code=error.status_code,
                    dispatch_backend=self._dispatch_backend,
                )
                return True

            refreshed = self._job_store.get_job(current.job_id)
            if refreshed is None:
                self._on_job_missing(current.job_id)
                return True
            if refreshed.status == "canceled" or refreshed.cancel_requested:
                self._on_job_canceled(current.job_id, request)
                return True

            finished_at = _utc_now()
            self._job_store.complete_job_succeeded(
                job_id=current.job_id,
                finished_at=_isoformat(finished_at) or "",
                duration_ms=result.duration_ms,
                result_payload=result.model_dump(mode="json"),
            )
            self._on_job_succeeded(current.job_id, request, result)
            log_event(
                logger,
                logging.INFO,
                "job_succeeded",
                job_id=current.job_id,
                request_id=request.request_id,
                ticker=request.ticker,
                attempt_count=refreshed.attempt_count,
                duration_ms=result.duration_ms,
                dispatch_backend=self._dispatch_backend,
            )
            return True

    def _execute_job_attempt(self, stored_job: StoredJob, request: AnalyzeRequest) -> AnalyzeResponse:
        if self._execution_backend == "process":
            return self._execute_job_attempt_in_process(stored_job.job_id, request)

        current = self._job_store.get_job(stored_job.job_id)
        if current is not None and (current.status == "canceled" or current.cancel_requested):
            raise JobExecutionCanceled()
        return self._execute_analysis(request)

    def _execute_job_attempt_in_process(self, job_id: str, request: AnalyzeRequest) -> AnalyzeResponse:
        if self._metrics_store is not None:
            self._metrics_store.record_analysis_started("job")

        current = self._job_store.get_job(job_id)
        if current is not None and (current.status == "canceled" or current.cancel_requested):
            raise JobExecutionCanceled()

        work_dir = Path(tempfile.mkdtemp(prefix=f"tradingagents-worker-{job_id[:8]}-"))
        request_file = work_dir / "request.json"
        output_file = work_dir / "output.json"
        request_file.write_text(
            json.dumps(request.model_dump(mode="json"), sort_keys=True),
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
        started_perf = time.perf_counter()

        try:
            while True:
                if process.poll() is not None:
                    break

                current = self._job_store.get_job(job_id)
                if current is not None and (current.status == "canceled" or current.cancel_requested):
                    self._terminate_process(process)
                    raise JobExecutionCanceled()

                if (
                    self._job_timeout_seconds > 0
                    and (time.perf_counter() - started_perf) >= self._job_timeout_seconds
                ):
                    self._terminate_process(process)
                    if self._metrics_store is not None:
                        self._metrics_store.record_analysis_failed(
                            "job",
                            self._job_timeout_seconds * 1000,
                            "analysis_timeout",
                        )
                    raise ServiceError(
                        status_code=504,
                        code="analysis_timeout",
                        message=f"analysis exceeded timeout of {self._job_timeout_seconds} seconds",
                        request_id=request.request_id,
                        retryable=True,
                    )

                time.sleep(self._poll_interval_ms / 1000)

            current = self._job_store.get_job(job_id)
            if current is not None and (current.status == "canceled" or current.cancel_requested):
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
                    request_id=request.request_id,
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
            if self._metrics_store is not None:
                self._metrics_store.record_analysis_failed(
                    "job",
                    0,
                    str(error_payload.get("code") or "worker_failed"),
                )
            error = ServiceError(
                status_code=int(payload.get("status_code", 500)),
                code=str(error_payload.get("code") or "worker_failed"),
                message=str(error_payload.get("message") or "worker failed"),
                request_id=request.request_id,
                retryable=bool(error_payload.get("retryable", True)),
            )
            raise error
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

    def _notify_terminal_job(self, job_id: str) -> None:
        stored_job = self._job_store.get_job(job_id)
        if stored_job is None or stored_job.status not in {"succeeded", "failed", "canceled"}:
            return

        if self._report_artifact_manager is not None:
            request = AnalyzeRequest.model_validate(stored_job.request_payload)
            result = build_result_from_stored_job(stored_job)
            translation_context = None
            if result is not None:
                translation_context = build_report_translation_context(
                    runtime_config=build_runtime_config(request),
                    enabled=self._report_translation_enabled,
                )
            try:
                self._report_artifact_manager.ensure_markdown_report(
                    job=build_analysis_job_from_stored_job(stored_job),
                    result=result,
                    translation_context=translation_context,
                )
            except Exception as exc:
                log_event(
                    logger,
                    logging.WARNING,
                    "job_report_artifact_generation_failed",
                    job_id=stored_job.job_id,
                    request_id=stored_job.request_id,
                    ticker=request.ticker,
                    dispatch_backend=self._dispatch_backend,
                    error_message=str(exc),
                )

        if self._result_webhook_notifier is None:
            return

        self._result_webhook_notifier.notify_terminal_stored_job(stored_job)


class RedisQueueWorker(SQLiteQueueWorker):
    def __init__(
        self,
        *,
        job_queue: JobQueueTransport,
        visibility_timeout_seconds: int = 120,
        max_delivery_attempts: int = 3,
        **kwargs,
    ) -> None:
        super().__init__(dispatch_backend="redis", **kwargs)
        self._job_queue = job_queue
        self._visibility_timeout_seconds = max(1, visibility_timeout_seconds)
        self._max_delivery_attempts = max(1, max_delivery_attempts)

    def process_next_job(self) -> bool:
        self._reconcile_expired_jobs()

        job_id = self._job_queue.dequeue(lease_seconds=self._visibility_timeout_seconds)
        if job_id is None:
            return False

        stored_job = self._job_store.get_job(job_id)
        if stored_job is None:
            self._job_queue.acknowledge(job_id)
            return True
        if stored_job.status in {"succeeded", "failed", "canceled"}:
            self._job_queue.acknowledge(job_id)
            return True
        if stored_job.status != "queued":
            self._job_queue.acknowledge(job_id)
            return True

        started = self._job_store.start_job(job_id, _isoformat(_utc_now()) or "")
        if started is None:
            self._job_queue.acknowledge(job_id)
            return True
        if started.status != "running":
            self._job_queue.acknowledge(job_id)
            return True

        if self._metrics_store is not None:
            self._metrics_store.record_queue_claimed(
                _duration_between(started.created_at, _utc_now())
            )

        return self._process_claimed_job(started)

    def _process_claimed_job(self, claimed: StoredJob) -> bool:
        stop_heartbeat = threading.Event()
        heartbeat = threading.Thread(
            target=self._lease_heartbeat_loop,
            args=(claimed.job_id, stop_heartbeat),
            daemon=True,
        )
        heartbeat.start()

        try:
            return super()._process_claimed_job(claimed)
        finally:
            stop_heartbeat.set()
            heartbeat.join(timeout=1.0)

    def _lease_heartbeat_loop(self, job_id: str, stop_event: threading.Event) -> None:
        interval_seconds = max(
            0.2,
            min(self._visibility_timeout_seconds / 3, self._poll_interval_ms / 1000),
        )
        while not stop_event.wait(interval_seconds):
            self._job_queue.extend_lease(
                job_id,
                lease_seconds=self._visibility_timeout_seconds,
            )

    def _reconcile_expired_jobs(self, now_timestamp: float | None = None) -> None:
        expired_job_ids = self._job_queue.reclaim_expired_leases(now_timestamp=now_timestamp)
        if not expired_job_ids:
            return

        for job_id in expired_job_ids:
            stored_job = self._job_store.get_job(job_id)
            if stored_job is None or stored_job.status in {"succeeded", "failed", "canceled"}:
                self._job_queue.acknowledge(job_id)
                continue

            delivery_count = self._job_queue.delivery_count(job_id)
            if delivery_count >= self._max_delivery_attempts:
                finished_at = _utc_now()
                error_payload = {
                    "code": "job_dead_lettered",
                    "message": "job exceeded Redis visibility timeout delivery budget",
                    "retryable": False,
                }
                dead_lettered = self._job_store.dead_letter_job(
                    job_id=job_id,
                    finished_at=_isoformat(finished_at) or "",
                    duration_ms=_duration_between(stored_job.started_at, finished_at),
                    error_payload=error_payload,
                )
                self._job_queue.dead_letter(
                    job_id,
                    reason_code="job_dead_lettered",
                    reason_message="job exceeded Redis visibility timeout delivery budget",
                    dead_lettered_at=_isoformat(finished_at) or "",
                    delivery_count=delivery_count,
                )
                if self._metrics_store is not None:
                    self._metrics_store.record_jobs_dead_lettered(1)
                log_event(
                    logger,
                    logging.ERROR,
                    "job_dead_lettered_after_visibility_timeout",
                    job_id=job_id,
                    request_id=dead_lettered.request_id if dead_lettered is not None else stored_job.request_id,
                    ticker=(dead_lettered or stored_job).request_payload.get("ticker"),
                    delivery_count=delivery_count,
                    dispatch_backend="redis",
                )
                continue

            requeued = self._job_store.requeue_job(job_id)
            self._job_queue.requeue(job_id)
            if self._metrics_store is not None:
                self._metrics_store.record_queue_reclaimed(1)
            log_event(
                logger,
                logging.WARNING,
                "job_requeued_after_visibility_timeout",
                job_id=job_id,
                request_id=requeued.request_id if requeued is not None else stored_job.request_id,
                ticker=(requeued or stored_job).request_payload.get("ticker"),
                delivery_count=delivery_count,
                dispatch_backend="redis",
            )

    def _on_job_succeeded(
        self,
        job_id: str,
        request: AnalyzeRequest,
        result: AnalyzeResponse,
    ) -> None:
        self._job_queue.acknowledge(job_id)
        super()._on_job_succeeded(job_id, request, result)

    def _on_job_failed(
        self,
        job_id: str,
        request: AnalyzeRequest,
        error: ServiceError,
    ) -> None:
        self._job_queue.dead_letter(
            job_id,
            reason_code=error.code,
            reason_message=error.message,
            dead_lettered_at=_isoformat(_utc_now()) or "",
        )
        if self._metrics_store is not None:
            self._metrics_store.record_jobs_dead_lettered(1)
        log_event(
            logger,
            logging.WARNING,
            "job_dead_lettered",
            job_id=job_id,
            request_id=request.request_id,
            ticker=request.ticker,
            error_code=error.code,
            dispatch_backend="redis",
        )
        super()._on_job_failed(job_id, request, error)

    def _on_job_canceled(self, job_id: str, request: AnalyzeRequest) -> None:
        self._job_queue.acknowledge(job_id)
        super()._on_job_canceled(job_id, request)

    def _on_job_missing(self, job_id: str) -> None:
        self._job_queue.acknowledge(job_id)


def main() -> None:
    settings = get_service_settings()
    if settings.job_dispatch_backend not in {"sqlite", "redis"}:
        raise ValueError(
            "tradingagents-worker requires TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND=sqlite or redis"
        )
    if settings.job_dispatch_backend == "sqlite" and settings.job_store_path is None:
        raise ValueError(
            "TRADINGAGENTS_SERVICE_JOB_STORE_PATH must be set to run tradingagents-worker"
        )

    logging.basicConfig(level=getattr(logging, settings.log_level.upper(), logging.INFO))
    report_artifact_manager = JobReportArtifactManager(settings.report_artifacts_dir)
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
    if settings.job_dispatch_backend == "sqlite":
        common_kwargs = {
            "job_store": SQLiteJobStore(settings.job_store_path or ""),
            "max_retries": settings.job_max_retries,
            "execution_backend": settings.job_execution_backend,
            "job_timeout_seconds": settings.job_timeout_seconds,
            "poll_interval_ms": settings.worker_poll_interval_ms,
            "result_webhook_notifier": result_webhook_notifier,
            "report_artifact_manager": report_artifact_manager,
            "report_translation_enabled": settings.report_translation_enabled,
            "metrics_store": SQLiteMetricsStore(
                settings.job_store_path or "",
                settings.metrics_history_size,
            ),
        }
    else:
        common_kwargs = {
            "job_store": RedisJobStore.from_url(
                settings.redis_url,
                settings.redis_queue_name,
            ),
            "max_retries": settings.job_max_retries,
            "execution_backend": settings.job_execution_backend,
            "job_timeout_seconds": settings.job_timeout_seconds,
            "poll_interval_ms": settings.worker_poll_interval_ms,
            "result_webhook_notifier": result_webhook_notifier,
            "report_artifact_manager": report_artifact_manager,
            "report_translation_enabled": settings.report_translation_enabled,
            "metrics_store": RedisMetricsStore.from_url(
                settings.redis_url,
                settings.redis_queue_name,
                settings.metrics_history_size,
            ),
            "visibility_timeout_seconds": settings.redis_visibility_timeout_seconds,
            "max_delivery_attempts": settings.redis_max_delivery_attempts,
        }
    if settings.job_dispatch_backend == "sqlite":
        worker = SQLiteQueueWorker(**common_kwargs)
    else:
        worker = RedisQueueWorker(
            job_queue=RedisJobQueue.from_url(
                settings.redis_url,
                settings.redis_queue_name,
            ),
            **common_kwargs,
        )
    worker.run_forever()


if __name__ == "__main__":
    main()