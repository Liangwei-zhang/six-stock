from __future__ import annotations

import json
import logging
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Mapping
from urllib.request import Request, urlopen

from .job_store import StoredJob
from .observability import log_event
from .report_artifacts import JobReportArtifactManager, build_stock_projection
from .schemas import (
    AnalysisJob,
    AnalyzeRequest,
    AnalyzeResponse,
    JobError,
    JobResultWebhookEvent,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ResultWebhookConfig:
    webhook_url: str
    timeout_seconds: int = 5
    auth_token: str | None = None


def build_analysis_job_from_stored_job(stored_job: StoredJob) -> AnalysisJob:
    request = AnalyzeRequest.model_validate(stored_job.request_payload)
    return AnalysisJob(
        job_id=stored_job.job_id,
        request_id=stored_job.request_id,
        status=stored_job.status,
        ticker=request.ticker,
        analysis_date=request.analysis_date.isoformat(),
        selected_analysts=list(request.selected_analysts),
        attempt_count=stored_job.attempt_count,
        created_at=stored_job.created_at,
        started_at=stored_job.started_at,
        finished_at=stored_job.finished_at,
        duration_ms=stored_job.duration_ms,
        error=(JobError.model_validate(stored_job.error_payload) if stored_job.error_payload else None),
    )


def build_result_from_stored_job(stored_job: StoredJob) -> AnalyzeResponse | None:
    if stored_job.result_payload is None:
        return None
    return AnalyzeResponse.model_validate(stored_job.result_payload)


class ResultWebhookNotifier:
    def __init__(
        self,
        *,
        config: ResultWebhookConfig,
        report_artifact_manager: JobReportArtifactManager | None = None,
        include_full_result_payload: bool = False,
    ) -> None:
        self._config = config
        self._report_artifact_manager = report_artifact_manager
        self._include_full_result_payload = include_full_result_payload

    def notify_terminal(
        self,
        *,
        job: AnalysisJob,
        result: AnalyzeResponse | None,
    ) -> None:
        event = JobResultWebhookEvent(
            event="job_terminal",
            delivered_at=datetime.now(timezone.utc).isoformat(),
            projection=build_stock_projection(
                job=job,
                result=result,
                report_artifact_manager=self._report_artifact_manager,
                include_full_result_payload=self._include_full_result_payload,
            ),
        )
        threading.Thread(
            target=self._dispatch,
            args=(event,),
            daemon=True,
        ).start()

    def notify_terminal_stored_job(self, stored_job: StoredJob) -> None:
        self.notify_terminal(
            job=build_analysis_job_from_stored_job(stored_job),
            result=build_result_from_stored_job(stored_job),
        )

    def _dispatch(self, event: JobResultWebhookEvent) -> None:
        headers = {
            "Content-Type": "application/json",
            "X-TradingAgents-Event": event.event,
        }
        if self._config.auth_token:
            headers["Authorization"] = f"Bearer {self._config.auth_token}"

        payload = json.dumps(event.model_dump(mode="json"), sort_keys=True).encode("utf-8")

        try:
            status_code = self._post_json(
                self._config.webhook_url,
                payload,
                headers,
                self._config.timeout_seconds,
            )
        except Exception as exc:
            log_event(
                logger,
                logging.ERROR,
                "result_webhook_delivery_failed",
                webhook_url=self._config.webhook_url,
                request_id=event.projection.request_id,
                job_id=event.projection.job_id,
                tradingagents_status=event.projection.tradingagents_status,
                error_message=str(exc),
            )
            return

        log_event(
            logger,
            logging.INFO,
            "result_webhook_delivered",
            webhook_url=self._config.webhook_url,
            request_id=event.projection.request_id,
            job_id=event.projection.job_id,
            tradingagents_status=event.projection.tradingagents_status,
            status_code=status_code,
        )

    def _post_json(
        self,
        url: str,
        payload: bytes,
        headers: Mapping[str, str],
        timeout_seconds: int,
    ) -> int:
        request = Request(
            url,
            data=payload,
            headers=dict(headers),
            method="POST",
        )
        with urlopen(request, timeout=timeout_seconds) as response:
            status_code = int(getattr(response, "status", response.getcode()))

        if not 200 <= status_code < 300:
            raise RuntimeError(f"webhook returned HTTP {status_code}")
        return status_code