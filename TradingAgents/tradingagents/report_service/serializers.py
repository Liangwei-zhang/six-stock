from __future__ import annotations

from typing import Any, Mapping

from .schemas import (
    AnalyzeRequest,
    AnalyzeResponse,
    AnalysisJob,
    InvestmentDebateDetails,
    ReportSections,
    RiskDebateDetails,
    StockAnalysisProjection,
    TokenUsage,
)

SUMMARY_CHAR_LIMIT = 1200
KNOWN_ACTIONS = ("BUY", "OVERWEIGHT", "HOLD", "UNDERWEIGHT", "SELL")


def _as_text(value: Any) -> str | None:
    if value is None:
        return None
    text = value if isinstance(value, str) else str(value)
    text = text.strip()
    return text or None


def _preview(text: str | None, max_chars: int = SUMMARY_CHAR_LIMIT) -> str | None:
    normalized = _as_text(text)
    if normalized is None:
        return None
    if len(normalized) <= max_chars:
        return normalized
    return normalized[: max_chars - 3].rstrip() + "..."


def _normalize_final_action(value: str) -> str:
    candidate = _as_text(value)
    if candidate is None:
        return "UNKNOWN"

    upper_candidate = candidate.upper()
    for action in KNOWN_ACTIONS:
        if action in upper_candidate:
            return action
    return upper_candidate


def _mapping(value: Any) -> Mapping[str, Any]:
    if isinstance(value, Mapping):
        return value
    return {}


def serialize_analysis_response(
    *,
    request_id: str,
    request: AnalyzeRequest,
    final_state: Mapping[str, Any],
    final_action: str,
    runtime_config: Mapping[str, Any],
    stats: Mapping[str, int],
    duration_ms: int,
) -> AnalyzeResponse:
    investment_state = _mapping(final_state.get("investment_debate_state"))
    risk_state = _mapping(final_state.get("risk_debate_state"))

    reports = ReportSections(
        market=_as_text(final_state.get("market_report")),
        sentiment=_as_text(final_state.get("sentiment_report")),
        news=_as_text(final_state.get("news_report")),
        fundamentals=_as_text(final_state.get("fundamentals_report")),
        investment_plan=_as_text(final_state.get("investment_plan")),
        trader_plan=_as_text(final_state.get("trader_investment_plan")),
        final_decision=_as_text(final_state.get("final_trade_decision")),
    )

    investment_debate = InvestmentDebateDetails(
        bull_history=_as_text(investment_state.get("bull_history")),
        bear_history=_as_text(investment_state.get("bear_history")),
        history=_as_text(investment_state.get("history")),
        current_response=_as_text(investment_state.get("current_response")),
        judge_decision=_as_text(investment_state.get("judge_decision")),
    )

    risk_debate = RiskDebateDetails(
        aggressive_history=_as_text(risk_state.get("aggressive_history")),
        conservative_history=_as_text(risk_state.get("conservative_history")),
        neutral_history=_as_text(risk_state.get("neutral_history")),
        history=_as_text(risk_state.get("history")),
        judge_decision=_as_text(risk_state.get("judge_decision")),
    )

    return AnalyzeResponse(
        request_id=request_id,
        status="succeeded",
        ticker=request.ticker,
        analysis_date=request.analysis_date.isoformat(),
        selected_analysts=list(request.selected_analysts),
        llm_provider=str(runtime_config.get("llm_provider", "")),
        deep_model=str(runtime_config.get("deep_think_llm", "")),
        quick_model=str(runtime_config.get("quick_think_llm", "")),
        output_language=_as_text(runtime_config.get("output_language")),
        final_action=_normalize_final_action(final_action),
        final_decision_text=reports.final_decision,
        market_summary=_preview(reports.market),
        sentiment_summary=_preview(reports.sentiment),
        news_summary=_preview(reports.news),
        fundamentals_summary=_preview(reports.fundamentals),
        investment_debate_summary=_preview(
            investment_debate.judge_decision
            or investment_debate.current_response
            or investment_debate.history
        ),
        risk_debate_summary=_preview(
            risk_debate.judge_decision or risk_debate.history
        ),
        reports=reports,
        investment_debate=investment_debate,
        risk_debate=risk_debate,
        duration_ms=duration_ms,
        token_usage=TokenUsage(**stats),
    )


def serialize_stock_analysis_projection(
    *,
    job: AnalysisJob,
    result: AnalyzeResponse | None,
    include_full_result_payload: bool = True,
    trace_uri: str | None = None,
    report_uri: str | None = None,
    result_uri: str | None = None,
) -> StockAnalysisProjection:
    decision_summary = None
    if result is not None:
        decision_summary = _preview(
            result.final_decision_text
            or result.investment_debate_summary
            or result.risk_debate_summary
            or result.market_summary
            or result.news_summary
            or result.fundamentals_summary
        )

    return StockAnalysisProjection(
        request_id=job.request_id,
        job_id=job.job_id,
        ticker=job.ticker,
        analysis_date=job.analysis_date,
        tradingagents_status=job.status,
        completed_at=job.finished_at,
        final_action=result.final_action if result is not None else None,
        decision_summary=decision_summary,
        market_summary=result.market_summary if result is not None else None,
        sentiment_summary=result.sentiment_summary if result is not None else None,
        news_summary=result.news_summary if result is not None else None,
        fundamentals_summary=result.fundamentals_summary if result is not None else None,
        investment_debate_summary=(result.investment_debate_summary if result is not None else None),
        risk_debate_summary=result.risk_debate_summary if result is not None else None,
        llm_provider=result.llm_provider if result is not None else None,
        deep_model=result.deep_model if result is not None else None,
        quick_model=result.quick_model if result is not None else None,
        duration_ms=(result.duration_ms if result is not None else job.duration_ms),
        error_code=job.error.code if job.error is not None else None,
        error_message=job.error.message if job.error is not None else None,
        trace_uri=trace_uri,
        report_uri=report_uri,
        result_uri=result_uri,
        result_payload=(result if include_full_result_payload else None),
        youtube_video_id=result.youtube_video_id if result is not None else None,
        youtube_url=result.youtube_url if result is not None else None,
    )