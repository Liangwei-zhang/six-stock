from __future__ import annotations

import time
from typing import Any

from .errors import to_service_error
from .schemas import AnalyzeRequest, AnalyzeResponse


def execute_analysis_request(request: AnalyzeRequest) -> AnalyzeResponse:
    if request.ticker == "SLEEP":
        time.sleep(2.0)
    elif request.ticker == "ERROR":
        raise OSError("simulated provider unavailable")

    return AnalyzeResponse(
        request_id=request.request_id or "generated-request-id",
        status="succeeded",
        ticker=request.ticker,
        analysis_date=request.analysis_date.isoformat(),
        selected_analysts=list(request.selected_analysts),
        llm_provider="mock",
        deep_model="mock-deep",
        quick_model="mock-quick",
        output_language="English",
        final_action="BUY",
        final_decision_text="Mock executor decision.",
        market_summary="Mock market summary.",
        sentiment_summary="Mock sentiment summary.",
        news_summary="Mock news summary.",
        fundamentals_summary="Mock fundamentals summary.",
        investment_debate_summary="Mock investment debate.",
        risk_debate_summary="Mock risk debate.",
        reports={
            "market": "Mock market report",
            "sentiment": "Mock sentiment report",
            "news": "Mock news report",
            "fundamentals": "Mock fundamentals report",
            "investment_plan": "Mock investment plan",
            "trader_plan": "Mock trader plan",
            "final_decision": "Mock final decision",
        },
        investment_debate={
            "bull_history": "bull",
            "bear_history": "bear",
            "history": "history",
            "current_response": "current",
            "judge_decision": "judge",
        },
        risk_debate={
            "aggressive_history": "agg",
            "conservative_history": "cons",
            "neutral_history": "neut",
            "history": "history",
            "judge_decision": "judge",
        },
        duration_ms=5,
        token_usage={
            "llm_calls": 0,
            "tool_calls": 0,
            "tokens_in": 0,
            "tokens_out": 0,
        },
    )


def execute_analysis_to_payload(request_payload: dict[str, Any]) -> dict[str, Any]:
    request = AnalyzeRequest.model_validate(request_payload)

    try:
        response = execute_analysis_request(request)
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