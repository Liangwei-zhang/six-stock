from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from domains.signals.repository import SignalRepository
from infra.core.errors import AppError
from infra.db.session import get_db_session

router = APIRouter(prefix="/signals", tags=["signals"])


class PublicStrategyBreakdownCandidateResponse(BaseModel):
    strategy: str
    source: str = "heuristic"
    source_strategy: str | None = None
    rank: int | None = None
    ranking_score: float | None = None
    combined_score: float | None = None
    signal_fit_score: float | None = None
    regime_bias: float | None = None
    degradation_penalty: float | None = None
    stable: bool = False
    market_regime_detail: str | None = None
    regime_duration_bars: int | None = None
    strategy_weight: float | None = None
    calibration_version: str | None = None


class PublicAlertDecisionResponse(BaseModel):
    decision_level: str | None = None
    persist_allowed: bool | None = None
    publish_allowed: bool | None = None
    escalate_allowed: bool | None = None
    suppressed_reasons: list[str] = Field(default_factory=list)
    deferred_reasons: list[str] = Field(default_factory=list)
    composite_score: float | None = None
    current_signal_score: float | None = None
    ranking_score: float | None = None
    combined_score: float | None = None
    signal_fit_score: float | None = None
    regime_bias: float | None = None
    degradation_penalty: float | None = None
    calibrated_prob: float | None = None
    disagreement_score: float | None = None
    available_sources: list[str] = Field(default_factory=list)
    degraded: bool | None = None
    direction_votes: dict[str, str] = Field(default_factory=dict)
    weights_used: dict[str, float] = Field(default_factory=dict)
    source_availability: dict[str, bool] = Field(default_factory=dict)
    score_components: dict[str, float] = Field(default_factory=dict)


class PublicModelForecastResponse(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    source: str | None = None
    model_name: str | None = None
    model_version: str | None = None
    timeframe: str | None = None
    mode: str | None = None
    direction: str | None = None
    confidence: float | None = None
    probability: float | None = None
    predicted_return_pct: float | None = None
    target_price: float | None = None
    expected_volatility: float | None = None
    risk_reward_ratio: float | None = None
    horizon_bars: int | None = None
    context_bars: int | None = None
    sample_count: int | None = None
    generated_at: str | None = None
    notes: list[str] = Field(default_factory=list)


class PublicKronosSignalResponse(BaseModel):
    source: str | None = None
    direction: str | None = None
    confidence: float | None = None
    probability: float | None = None
    predicted_return_pct: float | None = None
    target_price: float | None = None
    horizon_bars: int | None = None
    context_bars: int | None = None
    sample_count: int | None = None
    generated_at: str | None = None


class PublicFinGPTSignalResponse(BaseModel):
    source: str | None = None
    sentiment: str | None = None
    confidence: float | None = None
    headline_count: int | None = None
    summary: str | None = None
    generated_at: str | None = None


class PublicGateAdjustmentResponse(BaseModel):
    action: str | None = None
    score_delta: float | None = None
    reasoning: str | None = None


class PublicTradingAgentsReviewResponse(BaseModel):
    review_id: str | None = None
    symbol: str | None = None
    trigger: str | None = None
    final_action: str | None = None
    confidence: float | None = None
    thesis: str | None = None
    key_risks: list[str] = Field(default_factory=list)
    supporting_signals: list[str] = Field(default_factory=list)
    valuation_view: str | None = None
    timing_view: str | None = None
    report_markdown: str | None = None
    gate_adjustment: PublicGateAdjustmentResponse | None = None


class PublicExpertSignalsResponse(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    version: str | None = None
    model_forecast: PublicModelForecastResponse | None = None
    kronos_signal: PublicKronosSignalResponse | None = None
    fingpt_signal: PublicFinGPTSignalResponse | None = None
    factor_snapshot: dict[str, Any] | None = None
    tradingagents_review: PublicTradingAgentsReviewResponse | None = None
    alert_decision: PublicAlertDecisionResponse | None = None
    meta_gate: PublicAlertDecisionResponse | None = None


class PublicSignalStrategyBreakdownResponse(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    signal_id: int
    symbol: str
    signal_type: str
    strategy_window: str | None = None
    market_regime: str | None = None
    market_regime_detail: str | None = None
    regime_duration_bars: int | None = None
    regime_metrics: dict[str, float] = Field(default_factory=dict)
    regime_reasons: list[str] = Field(default_factory=list)
    calibration_version: str | None = None
    calibration_source: str | None = None
    calibration_effective_from: datetime | None = None
    selected_strategy: str | None = None
    selection_source: str | None = None
    source_strategy: str | None = None
    selected_candidate: PublicStrategyBreakdownCandidateResponse | None = None
    candidates: list[PublicStrategyBreakdownCandidateResponse] = Field(default_factory=list)
    alert_decision: PublicAlertDecisionResponse | None = None
    model_forecast: PublicModelForecastResponse | None = None
    expert_signals: PublicExpertSignalsResponse | None = None
    generated_at: datetime


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _as_list_of_dicts(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, dict)]


def _as_string_list(value: Any) -> list[str]:
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def _parse_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)
    if isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is None:
            return parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    return None


def _float_or_none(value: Any) -> float | None:
    if value in (None, ""):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _int_or_none(value: Any) -> int | None:
    if value in (None, ""):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        try:
            return int(float(value))
        except (TypeError, ValueError):
            return None


def _candidate_payload(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "strategy": str(item.get("strategy") or "unknown"),
        "source": str(item.get("source") or "heuristic"),
        "source_strategy": str(item.get("source_strategy") or item.get("strategy") or "unknown"),
        "rank": int(item.get("rank")) if item.get("rank") not in (None, "") else None,
        "ranking_score": float(item.get("ranking_score")) if item.get("ranking_score") not in (None, "") else None,
        "combined_score": float(item.get("combined_score")) if item.get("combined_score") not in (None, "") else None,
        "signal_fit_score": float(item.get("signal_fit_score")) if item.get("signal_fit_score") not in (None, "") else None,
        "regime_bias": float(item.get("regime_bias")) if item.get("regime_bias") not in (None, "") else None,
        "degradation_penalty": float(item.get("degradation_penalty")) if item.get("degradation_penalty") not in (None, "") else None,
        "stable": bool(item.get("stable", False)),
        "market_regime_detail": str(item.get("market_regime_detail")).strip() if item.get("market_regime_detail") else None,
        "regime_duration_bars": int(item.get("regime_duration_bars")) if item.get("regime_duration_bars") not in (None, "") else None,
        "strategy_weight": float(item.get("strategy_weight")) if item.get("strategy_weight") not in (None, "") else None,
        "calibration_version": str(item.get("calibration_version")).strip() if item.get("calibration_version") else None,
    }


def _alert_decision_payload(value: Any) -> dict[str, Any] | None:
    payload = _as_dict(value)
    if not payload:
        return None
    normalized: dict[str, Any] = {
        "decision_level": str(payload.get("decision_level")).strip() if payload.get("decision_level") not in (None, "") else None,
        "persist_allowed": bool(payload["persist_allowed"]) if "persist_allowed" in payload else None,
        "publish_allowed": bool(payload["publish_allowed"]) if "publish_allowed" in payload else None,
        "escalate_allowed": bool(payload["escalate_allowed"]) if "escalate_allowed" in payload else None,
        "suppressed_reasons": _as_string_list(payload.get("suppressed_reasons")),
        "deferred_reasons": _as_string_list(payload.get("deferred_reasons")),
        "source_availability": {
            str(key): bool(inner)
            for key, inner in _as_dict(payload.get("source_availability")).items()
        },
        "available_sources": _as_string_list(payload.get("available_sources")),
        "degraded": bool(payload["degraded"]) if "degraded" in payload else None,
        "direction_votes": {
            str(key): str(inner).strip()
            for key, inner in _as_dict(payload.get("direction_votes")).items()
            if str(inner).strip()
        },
        "weights_used": {
            str(key): float(inner)
            for key, inner in _as_dict(payload.get("weights_used")).items()
            if _float_or_none(inner) is not None
        },
        "score_components": {
            str(key): float(inner)
            for key, inner in _as_dict(payload.get("score_components")).items()
            if _float_or_none(inner) is not None
        },
    }
    for key in (
        "composite_score",
        "current_signal_score",
        "ranking_score",
        "combined_score",
        "signal_fit_score",
        "regime_bias",
        "degradation_penalty",
        "calibrated_prob",
        "disagreement_score",
    ):
        normalized[key] = _float_or_none(payload.get(key))
    return normalized


def _model_forecast_payload(value: Any) -> dict[str, Any] | None:
    payload = _as_dict(value)
    if not payload:
        return None
    normalized: dict[str, Any] = {}
    for key in ("source", "model_name", "model_version", "timeframe", "mode", "direction", "generated_at"):
        if payload.get(key) not in (None, ""):
            normalized[key] = str(payload.get(key)).strip()
    for key in (
        "confidence",
        "probability",
        "predicted_return_pct",
        "target_price",
        "expected_volatility",
        "risk_reward_ratio",
    ):
        normalized[key] = _float_or_none(payload.get(key))
    for key in ("horizon_bars", "context_bars", "sample_count"):
        normalized[key] = _int_or_none(payload.get(key))
    normalized["notes"] = _as_string_list(payload.get("notes"))
    return normalized


def _kronos_signal_payload(value: Any) -> dict[str, Any] | None:
    payload = _as_dict(value)
    if not payload:
        return None
    return {
        "source": str(payload.get("source")).strip() if payload.get("source") not in (None, "") else None,
        "direction": str(payload.get("direction")).strip() if payload.get("direction") not in (None, "") else None,
        "confidence": _float_or_none(payload.get("confidence")),
        "probability": _float_or_none(payload.get("probability")),
        "predicted_return_pct": _float_or_none(payload.get("predicted_return_pct")),
        "target_price": _float_or_none(payload.get("target_price")),
        "horizon_bars": _int_or_none(payload.get("horizon_bars")),
        "context_bars": _int_or_none(payload.get("context_bars")),
        "sample_count": _int_or_none(payload.get("sample_count")),
        "generated_at": str(payload.get("generated_at")).strip() if payload.get("generated_at") not in (None, "") else None,
    }


def _fingpt_signal_payload(value: Any) -> dict[str, Any] | None:
    payload = _as_dict(value)
    if not payload:
        return None
    return {
        "source": str(payload.get("source")).strip() if payload.get("source") not in (None, "") else None,
        "sentiment": str(payload.get("sentiment")).strip() if payload.get("sentiment") not in (None, "") else None,
        "confidence": _float_or_none(payload.get("confidence")),
        "headline_count": _int_or_none(payload.get("headline_count")),
        "summary": str(payload.get("summary")).strip() if payload.get("summary") not in (None, "") else None,
        "generated_at": str(payload.get("generated_at")).strip() if payload.get("generated_at") not in (None, "") else None,
    }


def _gate_adjustment_payload(value: Any) -> dict[str, Any] | None:
    payload = _as_dict(value)
    if not payload:
        return None
    return {
        "action": str(payload.get("action")).strip() if payload.get("action") not in (None, "") else None,
        "score_delta": _float_or_none(payload.get("score_delta")),
        "reasoning": str(payload.get("reasoning")).strip() if payload.get("reasoning") not in (None, "") else None,
    }


def _tradingagents_review_payload(value: Any) -> dict[str, Any] | None:
    payload = _as_dict(value)
    if not payload:
        return None
    return {
        "review_id": str(payload.get("review_id")).strip() if payload.get("review_id") not in (None, "") else None,
        "symbol": str(payload.get("symbol")).strip() if payload.get("symbol") not in (None, "") else None,
        "trigger": str(payload.get("trigger")).strip() if payload.get("trigger") not in (None, "") else None,
        "final_action": str(payload.get("final_action")).strip() if payload.get("final_action") not in (None, "") else None,
        "confidence": _float_or_none(payload.get("confidence")),
        "thesis": str(payload.get("thesis")).strip() if payload.get("thesis") not in (None, "") else None,
        "key_risks": _as_string_list(payload.get("key_risks")),
        "supporting_signals": _as_string_list(payload.get("supporting_signals")),
        "valuation_view": str(payload.get("valuation_view")).strip() if payload.get("valuation_view") not in (None, "") else None,
        "timing_view": str(payload.get("timing_view")).strip() if payload.get("timing_view") not in (None, "") else None,
        "report_markdown": str(payload.get("report_markdown")).strip() if payload.get("report_markdown") not in (None, "") else None,
        "gate_adjustment": _gate_adjustment_payload(payload.get("gate_adjustment")),
    }


def _expert_signals_payload(metadata: dict[str, Any]) -> dict[str, Any] | None:
    payload = _as_dict(metadata.get("expert_signals"))
    result_payload = _as_dict(metadata.get("result_payload"))
    normalized = {
        "version": str(payload.get("version")).strip() if payload.get("version") not in (None, "") else "v1",
        "model_forecast": _model_forecast_payload(
            payload.get("model_forecast") or metadata.get("model_forecast")
        ),
        "kronos_signal": _kronos_signal_payload(
            payload.get("kronos") or payload.get("kronos_signal") or metadata.get("kronos_signal")
        ),
        "fingpt_signal": _fingpt_signal_payload(
            payload.get("fingpt") or payload.get("fingpt_signal") or metadata.get("fingpt_signal")
        ),
        "factor_snapshot": _as_dict(payload.get("factor_snapshot")) or None,
        "tradingagents_review": _tradingagents_review_payload(
            payload.get("tradingagents_review")
            or metadata.get("tradingagents_review")
            or result_payload.get("structured_review")
        ),
        "alert_decision": _alert_decision_payload(
            payload.get("alert_decision") or metadata.get("alert_decision")
        ),
        "meta_gate": _alert_decision_payload(
            payload.get("meta_gate") or payload.get("alert_decision") or metadata.get("alert_decision")
        ),
    }
    return normalized if any(value is not None for value in normalized.values()) else None


@router.get("/{signal_id}/strategy-breakdown", response_model=PublicSignalStrategyBreakdownResponse)
async def get_signal_strategy_breakdown(
    signal_id: int,
    db: AsyncSession = Depends(get_db_session),
) -> PublicSignalStrategyBreakdownResponse:
    signal = await SignalRepository(db).get_signal(signal_id)
    if signal is None:
        raise AppError(
            code="signal_not_found",
            message="Signal not found",
            status_code=404,
        )

    metadata = SignalRepository._load_metadata(signal)
    strategy_selection = _as_dict(metadata.get("strategy_selection"))
    calibration_snapshot = _as_dict(metadata.get("calibration_snapshot"))
    model_forecast = _as_dict(metadata.get("model_forecast"))
    candidates = _as_list_of_dicts(metadata.get("strategy_candidates"))
    if strategy_selection and not candidates:
        candidates = [strategy_selection]

    selected_candidate = _candidate_payload(strategy_selection) if strategy_selection else None
    alert_decision_payload = _alert_decision_payload(metadata.get("alert_decision"))
    model_forecast_payload = _model_forecast_payload(model_forecast)
    expert_signals_payload = _expert_signals_payload(metadata)

    return PublicSignalStrategyBreakdownResponse(
        signal_id=int(signal.id),
        symbol=str(signal.symbol),
        signal_type=str(getattr(signal.signal_type, "value", signal.signal_type)),
        strategy_window=str(metadata.get("strategy_window")).strip() if metadata.get("strategy_window") else None,
        market_regime=str(metadata.get("market_regime")).strip() if metadata.get("market_regime") else None,
        market_regime_detail=str(metadata.get("market_regime_detail")).strip() if metadata.get("market_regime_detail") else None,
        regime_duration_bars=int(metadata.get("regime_duration_bars")) if metadata.get("regime_duration_bars") not in (None, "") else None,
        regime_metrics={
            str(key): float(value)
            for key, value in _as_dict(metadata.get("regime_metrics")).items()
            if value not in (None, "")
        },
        regime_reasons=[str(item).strip() for item in list(metadata.get("regime_reasons") or []) if str(item).strip()],
        calibration_version=(
            str(
                metadata.get("calibration_version")
                or strategy_selection.get("calibration_version")
                or calibration_snapshot.get("version")
                or ""
            ).strip()
            or None
        ),
        calibration_source=str(calibration_snapshot.get("source")).strip() if calibration_snapshot.get("source") else None,
        calibration_effective_from=_parse_datetime(
            calibration_snapshot.get("effective_from") or calibration_snapshot.get("effective_at")
        ),
        selected_strategy=str(strategy_selection.get("strategy")).strip() if strategy_selection.get("strategy") else None,
        selection_source=str(strategy_selection.get("source")).strip() if strategy_selection.get("source") else None,
        source_strategy=str(strategy_selection.get("source_strategy")).strip() if strategy_selection.get("source_strategy") else None,
        selected_candidate=(
            PublicStrategyBreakdownCandidateResponse(**selected_candidate)
            if selected_candidate is not None
            else None
        ),
        candidates=[PublicStrategyBreakdownCandidateResponse(**_candidate_payload(item)) for item in candidates],
        alert_decision=(
            PublicAlertDecisionResponse(**alert_decision_payload)
            if alert_decision_payload is not None
            else None
        ),
        model_forecast=(
            PublicModelForecastResponse(**model_forecast_payload)
            if model_forecast_payload is not None
            else None
        ),
        expert_signals=(
            PublicExpertSignalsResponse(**expert_signals_payload)
            if expert_signals_payload is not None
            else None
        ),
        generated_at=signal.generated_at,
    )
