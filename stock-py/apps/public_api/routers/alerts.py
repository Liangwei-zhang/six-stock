from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from apps.public_api.routers.strategy_breakdown import (
    PublicAlertDecisionResponse,
    PublicExpertSignalsResponse,
    _alert_decision_payload,
    _expert_signals_payload,
)
from domains.signals.repository import SignalRepository
from infra.db.session import get_db_session

router = APIRouter(prefix="/alerts", tags=["alerts"])

DECISION_LEVEL_LABELS = {
    "L1": "L1 立即发布",
    "L2": "L2 重点观察",
    "L3": "L3 记录观察",
    "L4": "L4 等待研报",
    "L5": "L5 抑制",
}


class PublicAlertAnalysisResponse(BaseModel):
    generated_at: str | None = None
    strategy_window: str | None = None
    market_regime: str | None = None
    alert_decision: PublicAlertDecisionResponse | None = None
    expert_signals: PublicExpertSignalsResponse | None = None


class PublicAlertEnvelopeResponse(BaseModel):
    id: str
    signal_id: int
    symbol: str
    type: str
    level: str | None = None
    price: float
    score: float
    reasons: list[str] = Field(default_factory=list)
    message: str
    timestamp: int
    takeProfit: float | None = None
    stopLoss: float | None = None
    publishAllowed: bool | None = None
    escalateAllowed: bool | None = None
    persistAllowed: bool | None = None
    strategyWindow: str | None = None
    marketRegime: str | None = None
    source: str = "stock-py.public-api"
    analysis: PublicAlertAnalysisResponse | None = None


def _signal_type_for_alert(value: Any) -> str:
    normalized = str(getattr(value, "value", value) or "").strip().lower()
    if normalized == "split_buy":
        return "buy"
    if normalized == "split_sell":
        return "sell"
    return normalized or "buy"


def _reason_list(value: Any) -> list[str]:
    if isinstance(value, str):
        return [item.strip() for item in value.split(";") if item.strip()]
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    return []


def _timestamp_ms(value: Any) -> int:
    if isinstance(value, datetime):
        current = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
        return int(current.timestamp() * 1000)
    return int(datetime.now(timezone.utc).timestamp() * 1000)


def _message_for_alert(symbol: str, signal_type: str, level: str | None, score: float) -> str:
    level_label = DECISION_LEVEL_LABELS.get(level or "", level or "alert")
    return f"{symbol} {signal_type.upper()} {level_label} | {score:.1f} pts"


def build_public_alert_payload(signal: Any) -> dict[str, Any]:
    metadata = SignalRepository._load_metadata(signal)
    alert_decision = _alert_decision_payload(metadata.get("alert_decision"))
    expert_signals = _expert_signals_payload(metadata)
    signal_type = _signal_type_for_alert(getattr(signal, "signal_type", None))
    reasons = _reason_list(getattr(signal, "reasoning", None))
    level = str(alert_decision.get("decision_level")).strip() if alert_decision else None
    strategy_window = str(metadata.get("strategy_window")).strip() if metadata.get("strategy_window") else None
    market_regime = str(metadata.get("market_regime")).strip() if metadata.get("market_regime") else None
    timestamp = _timestamp_ms(getattr(signal, "generated_at", None))
    score = float(getattr(signal, "confidence", 0.0) or 0.0)

    analysis_payload = {
        "generated_at": getattr(signal, "generated_at", None).isoformat().replace("+00:00", "Z")
        if isinstance(getattr(signal, "generated_at", None), datetime)
        else None,
        "strategy_window": strategy_window,
        "market_regime": market_regime,
        "alert_decision": alert_decision,
        "expert_signals": expert_signals,
    }

    return {
        "id": f"signal-{int(getattr(signal, 'id'))}",
        "signal_id": int(getattr(signal, "id")),
        "symbol": str(getattr(signal, "symbol")).upper(),
        "type": signal_type,
        "level": level,
        "price": float(getattr(signal, "entry_price")),
        "score": score,
        "reasons": reasons,
        "message": _message_for_alert(
            symbol=str(getattr(signal, "symbol")).upper(),
            signal_type=signal_type,
            level=level,
            score=score,
        ),
        "timestamp": timestamp,
        "takeProfit": float(getattr(signal, "take_profit_1")) if getattr(signal, "take_profit_1", None) is not None else None,
        "stopLoss": float(getattr(signal, "stop_loss")) if getattr(signal, "stop_loss", None) is not None else None,
        "publishAllowed": alert_decision.get("publish_allowed") if alert_decision else None,
        "escalateAllowed": alert_decision.get("escalate_allowed") if alert_decision else None,
        "persistAllowed": alert_decision.get("persist_allowed") if alert_decision else None,
        "strategyWindow": strategy_window,
        "marketRegime": market_regime,
        "source": "stock-py.public-api",
        "analysis": analysis_payload,
    }


@router.get("", response_model=list[PublicAlertEnvelopeResponse])
async def list_alerts(
    limit: int = Query(default=50, ge=1, le=200),
    since_id: int | None = Query(default=None, ge=1),
    symbol: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db_session),
) -> list[PublicAlertEnvelopeResponse]:
    signals = await SignalRepository(db).list_recent_alerts(
        limit=limit,
        since_id=since_id,
        symbol=symbol,
        ascending=since_id is not None,
    )
    return [PublicAlertEnvelopeResponse.model_validate(build_public_alert_payload(signal)) for signal in signals]
