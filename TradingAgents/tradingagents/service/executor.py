from __future__ import annotations

from typing import Any

from tradingagents.report_service import executor as report_executor
from tradingagents.report_service.executor import build_runtime_config

from .config import ServiceSettings, get_service_settings
from .observability import MetricsStore
from .schemas import AnalyzeRequest, AnalyzeResponse


def execute_analysis_request(
    request: AnalyzeRequest,
    metrics_store: MetricsStore | None = None,
    source: str = "sync",
    settings: ServiceSettings | None = None,
) -> AnalyzeResponse:
    return report_executor.execute_analysis_request(
        request,
        metrics_store=metrics_store,
        source=source,
        settings=settings or get_service_settings(),
    )


def execute_analysis_to_payload(request_payload: dict[str, Any]) -> dict[str, Any]:
    request = AnalyzeRequest.model_validate(request_payload)
    try:
        response = execute_analysis_request(
            request,
            metrics_store=None,
            source="job",
        )
        return {
            "status": "succeeded",
            "result": response.model_dump(mode="json"),
        }
    except Exception as exc:
        error = report_executor.to_service_error(exc, request_id=request.request_id)
        return {
            "status": "failed",
            "error": error.to_job_error().model_dump(mode="json"),
            "status_code": error.status_code,
        }


__all__ = [
    "build_runtime_config",
    "execute_analysis_request",
    "execute_analysis_to_payload",
    "get_service_settings",
]
