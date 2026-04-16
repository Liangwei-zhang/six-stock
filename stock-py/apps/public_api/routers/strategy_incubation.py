from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from apps.public_api.routers.sidecars import require_internal_sidecar_secret
from domains.incubation.promotion_gate import PromotionGate
from domains.incubation.strategy_proposal_store import StrategyProposalStore

router = APIRouter(prefix="/strategy-incubation", tags=["strategy-incubation"])
internal_router = APIRouter(prefix="/internal/strategy-incubation", tags=["strategy-incubation", "internal"])


class StrategyProposalMetricsResponse(BaseModel):
    win_rate: float | None = None
    trade_count: int | None = None
    sharpe_ratio: float | None = None
    total_return_percent: float | None = None


class StrategyProposalDecisionResponse(BaseModel):
    approved: bool
    evaluated_at: str
    promoted_at: str | None = None
    strategy_family: str | None = None
    reasons: list[str] = Field(default_factory=list)
    ranking_payload: dict[str, Any] | None = None


class StrategyProposalResponse(BaseModel):
    proposal_id: str
    source: str
    source_strategy: str | None = None
    strategy_family: str
    timeframe: str
    score: float
    degradation: float = 0.0
    symbols_covered: int = 0
    thesis: str | None = None
    report_url: str | None = None
    top_symbols: list[str] = Field(default_factory=list)
    metrics: StrategyProposalMetricsResponse | None = None
    evidence: dict[str, Any] = Field(default_factory=dict)
    decision: StrategyProposalDecisionResponse | None = None
    submitted_at: str


class StrategyProposalRequest(BaseModel):
    proposal_id: str = Field(min_length=1, max_length=120)
    source: str = Field(default="vibe_trading", min_length=1, max_length=40)
    source_strategy: str | None = Field(default=None, max_length=120)
    strategy_family: str = Field(min_length=1, max_length=120)
    timeframe: str = Field(default="1d", min_length=1, max_length=16)
    score: float
    degradation: float = 0.0
    symbols_covered: int = Field(default=0, ge=0)
    thesis: str | None = None
    report_url: str | None = None
    top_symbols: list[str] = Field(default_factory=list)
    metrics: dict[str, Any] = Field(default_factory=dict)
    evidence: dict[str, Any] = Field(default_factory=dict)
    submitted_at: datetime | None = None


def _store() -> StrategyProposalStore:
    return StrategyProposalStore()


def _gate() -> PromotionGate:
    return PromotionGate()


@router.get("/proposals", response_model=list[StrategyProposalResponse])
async def list_strategy_proposals(
    limit: int = 50,
    store: StrategyProposalStore = Depends(_store),
) -> list[StrategyProposalResponse]:
    return [StrategyProposalResponse(**item) for item in await store.list_proposals(limit=limit)]


@router.get("/promotions", response_model=list[dict[str, Any]])
async def list_active_promotions(
    timeframe: str | None = None,
    limit: int = 20,
    store: StrategyProposalStore = Depends(_store),
) -> list[dict[str, Any]]:
    return await store.list_active_promotions(timeframe=timeframe, limit=limit)


@internal_router.post("/proposals", response_model=StrategyProposalResponse)
async def submit_strategy_proposal(
    request: StrategyProposalRequest,
    _authorized: None = Depends(require_internal_sidecar_secret),
    store: StrategyProposalStore = Depends(_store),
    gate: PromotionGate = Depends(_gate),
) -> StrategyProposalResponse:
    proposal = request.model_dump(mode="json", exclude_none=True)
    proposal["source"] = str(proposal.get("source") or "vibe_trading").strip()
    proposal["decision"] = gate.evaluate(proposal)
    saved = await store.save_proposal(proposal)
    return StrategyProposalResponse(**saved)
