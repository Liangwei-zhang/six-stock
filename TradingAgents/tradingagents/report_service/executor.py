from __future__ import annotations

from copy import deepcopy
import logging
import time
from typing import Any
from uuid import uuid4

from .errors import to_service_error
from .execution_trace import (
    ExecutionTraceArtifactManager,
    ExecutionTraceCallbackHandler,
    build_trace_runtime_config_excerpt,
)
from .observability import MetricsStore, log_event
from .schemas import AnalyzeRequest, AnalyzeResponse
from .serializers import serialize_analysis_response
from .config import ServiceSettings, get_service_settings
from .mock_executor import execute_analysis_request as execute_mock_analysis_request

logger = logging.getLogger(__name__)


def build_runtime_config(request: AnalyzeRequest) -> dict:
    from tradingagents.default_config import DEFAULT_CONFIG

    runtime_config = deepcopy(DEFAULT_CONFIG)
    override_values = request.config_overrides.model_dump(exclude_none=True)

    data_vendors = override_values.pop("data_vendors", None)
    if data_vendors:
        runtime_config["data_vendors"] = {
            **runtime_config.get("data_vendors", {}),
            **data_vendors,
        }

    tool_vendors = override_values.pop("tool_vendors", None)
    if tool_vendors:
        runtime_config["tool_vendors"] = {
            **runtime_config.get("tool_vendors", {}),
            **tool_vendors,
        }

    runtime_config.update(override_values)
    return runtime_config


def execute_analysis_request(
    request: AnalyzeRequest,
    metrics_store: MetricsStore | None = None,
    source: str = "sync",
    settings: ServiceSettings | None = None,
) -> AnalyzeResponse:
    service_settings = settings or get_service_settings()
    request_id = request.request_id or uuid4().hex
    start_time = time.perf_counter()
    runtime_config = build_runtime_config(request)
    trace_manager = ExecutionTraceArtifactManager(service_settings.report_artifacts_dir)

    trace_manager.append_event(
        request_id=request_id,
        event="analysis_started",
        source="executor",
        data={
            "ticker": request.ticker,
            "analysis_date": request.analysis_date.isoformat(),
            "selected_analysts": list(request.selected_analysts),
            "source": source,
            "execution_mode": service_settings.execution_mode,
            "debug": request.debug,
            "publish_video": request.publish_video,
            "runtime_config": build_trace_runtime_config_excerpt(runtime_config),
        },
    )

    if metrics_store is not None:
        metrics_store.record_analysis_started(source)

    log_event(
        logger,
        logging.INFO,
        "analysis_started",
        request_id=request_id,
        ticker=request.ticker,
        source=source,
    )

    try:
        if service_settings.execution_mode == "mock":
            response = execute_mock_analysis_request(request)
            response.request_id = request_id
            response.duration_ms = int((time.perf_counter() - start_time) * 1000)
        else:
            from cli.stats_handler import StatsCallbackHandler
            from tradingagents.graph.trading_graph import TradingAgentsGraph

            stats_handler = StatsCallbackHandler()
            trace_handler = ExecutionTraceCallbackHandler(trace_manager, request_id=request_id)

            graph = TradingAgentsGraph(
                selected_analysts=list(request.selected_analysts),
                debug=request.debug,
                config=runtime_config,
                callbacks=[stats_handler, trace_handler],
            )

            final_state, final_action = graph.propagate(
                request.ticker,
                request.analysis_date.isoformat(),
            )

            duration_ms = int((time.perf_counter() - start_time) * 1000)
            response = serialize_analysis_response(
                request_id=request_id,
                request=request,
                final_state=final_state,
                final_action=final_action,
                runtime_config=runtime_config,
                stats=stats_handler.get_stats(),
                duration_ms=duration_ms,
            )

        trace_manager.append_event(
            request_id=request_id,
            event="analysis_completed",
            source="executor",
            data={
                "ticker": request.ticker,
                "source": source,
                "duration_ms": response.duration_ms,
                "final_action": response.final_action,
                "token_usage": response.token_usage.model_dump(mode="json"),
                "decision_summary": response.final_decision_text
                or response.investment_debate_summary
                or response.risk_debate_summary,
            },
        )

        if metrics_store is not None:
            metrics_store.record_analysis_succeeded(
                source,
                response.duration_ms,
                response.token_usage.model_dump(),
            )

        log_event(
            logger,
            logging.INFO,
            "analysis_completed",
            request_id=request_id,
            ticker=request.ticker,
            source=source,
            duration_ms=response.duration_ms,
            final_action=response.final_action,
        )
        return response
    except Exception as exc:
        service_error = to_service_error(exc, request_id=request_id)
        duration_ms = int((time.perf_counter() - start_time) * 1000)

        trace_manager.append_event(
            request_id=request_id,
            event="analysis_failed",
            source="executor",
            data={
                "ticker": request.ticker,
                "source": source,
                "duration_ms": duration_ms,
                "error_code": service_error.code,
                "status_code": service_error.status_code,
                "message": service_error.message,
            },
        )

        if metrics_store is not None:
            metrics_store.record_analysis_failed(
                source,
                duration_ms,
                service_error.code,
            )

        log_event(
            logger,
            logging.ERROR,
            "analysis_failed",
            request_id=request_id,
            ticker=request.ticker,
            source=source,
            duration_ms=duration_ms,
            error_code=service_error.code,
            status_code=service_error.status_code,
        )
        raise service_error from exc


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
        error = to_service_error(exc, request_id=request.request_id)
        return {
            "status": "failed",
            "error": error.to_job_error().model_dump(mode="json"),
            "status_code": error.status_code,
        }