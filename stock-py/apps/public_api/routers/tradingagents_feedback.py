from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from domains.tradingagents.feedback_store import TradingAgentsFeedbackStore

router = APIRouter(prefix="/tradingagents/reviews", tags=["tradingagents-feedback"])


class TradingAgentsFeedbackResponse(BaseModel):
    feedback_id: str
    review_id: str
    signal_id: str | None = None
    symbol: str | None = None
    feedback_type: str
    helpful: bool | None = None
    notes: str | None = None
    source: str
    submitted_at: str


class TradingAgentsFeedbackRequest(BaseModel):
    signal_id: str | None = Field(default=None, max_length=128)
    symbol: str | None = Field(default=None, max_length=20)
    feedback_type: str = Field(min_length=1, max_length=32)
    helpful: bool | None = None
    notes: str | None = Field(default=None, max_length=2000)
    source: str = Field(default="stock.desktop", min_length=1, max_length=64)


def _store() -> TradingAgentsFeedbackStore:
    return TradingAgentsFeedbackStore()


@router.get("/{review_id}/feedback", response_model=list[TradingAgentsFeedbackResponse])
async def list_tradingagents_feedback(
    review_id: str,
    limit: int = 20,
    store: TradingAgentsFeedbackStore = Depends(_store),
) -> list[TradingAgentsFeedbackResponse]:
    items = await store.list_feedback(review_id, limit=limit)
    return [TradingAgentsFeedbackResponse(**item) for item in items]


@router.post("/{review_id}/feedback", response_model=TradingAgentsFeedbackResponse)
async def submit_tradingagents_feedback(
    review_id: str,
    request: TradingAgentsFeedbackRequest,
    store: TradingAgentsFeedbackStore = Depends(_store),
) -> TradingAgentsFeedbackResponse:
    payload: dict[str, Any] = request.model_dump(mode="json", exclude_none=True)
    saved = await store.record_feedback(review_id, payload)
    return TradingAgentsFeedbackResponse(**saved)
