from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from apps.public_api.routers.sidecars import require_internal_sidecar_secret
from domains.execution.paper_account_store import PaperAccountStore

router = APIRouter(prefix="/paper-account", tags=["paper-account"])
internal_router = APIRouter(prefix="/internal/paper-account", tags=["paper-account", "internal"])


class PaperPositionResponse(BaseModel):
    symbol: str
    quantity: float
    avg_cost: float
    last_price: float
    market_value: float
    updated_at: str


class PaperAccountResponse(BaseModel):
    account_id: str
    mode: str
    cash: float
    realized_pnl: float
    created_at: str
    updated_at: str
    last_execution_at: str | None = None
    positions_value: float
    equity: float
    fills_count: int
    positions: list[PaperPositionResponse] = Field(default_factory=list)


class PaperFillResponse(BaseModel):
    execution_id: str
    account_id: str
    symbol: str
    side: str
    status: str
    price: float
    quantity: float
    amount: float
    cash_after: float
    realized_pnl: float
    source: str
    external_ref: str | None = None
    occurred_at: str
    bridge_mode: str | None = None
    reason: str | None = None
    metadata: dict[str, object] = Field(default_factory=dict)


def _store() -> PaperAccountStore:
    return PaperAccountStore()


@router.get("", response_model=PaperAccountResponse)
async def get_paper_account(
    store: PaperAccountStore = Depends(_store),
) -> PaperAccountResponse:
    return PaperAccountResponse(**(await store.get_account_summary()))


@router.get("/fills", response_model=list[PaperFillResponse])
async def list_paper_fills(
    limit: int = 50,
    store: PaperAccountStore = Depends(_store),
) -> list[PaperFillResponse]:
    return [PaperFillResponse(**item) for item in await store.list_fills(limit=limit)]


@internal_router.post("/reset", response_model=PaperAccountResponse)
async def reset_paper_account(
    _authorized: None = Depends(require_internal_sidecar_secret),
    store: PaperAccountStore = Depends(_store),
) -> PaperAccountResponse:
    return PaperAccountResponse(**(await store.reset_account()))
