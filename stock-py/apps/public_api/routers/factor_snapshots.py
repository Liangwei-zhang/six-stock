from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from apps.public_api.routers.sidecars import require_internal_sidecar_secret
from domains.signals.factor_snapshot_store import FactorSnapshotStore
from infra.core.errors import AppError

router = APIRouter(prefix="/factor-snapshots", tags=["factor-snapshots"])
internal_router = APIRouter(prefix="/internal/factor-snapshots", tags=["factor-snapshots", "internal"])


class FactorSnapshotResponse(BaseModel):
    symbol: str
    source: str
    updated_at: str
    as_of_date: str | None = None
    model_name: str | None = None
    dataset_fingerprint: str | None = None
    notes: str | None = None
    score: float | None = None
    rank_pct: float | None = None
    features: dict[str, float] = Field(default_factory=dict)
    extra: dict[str, object] = Field(default_factory=dict)


class FactorSnapshotBatchRequestItem(BaseModel):
    symbol: str = Field(min_length=1, max_length=20)
    source: str = Field(default="vnpy.alpha", min_length=1, max_length=40)
    as_of_date: str | None = None
    model_name: str | None = Field(default=None, max_length=120)
    dataset_fingerprint: str | None = Field(default=None, max_length=128)
    notes: str | None = None
    updated_at: datetime | None = None
    score: float | None = None
    rank_pct: float | None = None
    features: dict[str, float] = Field(default_factory=dict)
    extra: dict[str, object] = Field(default_factory=dict)


class FactorSnapshotBatchRequest(BaseModel):
    snapshots: list[FactorSnapshotBatchRequestItem] = Field(min_length=1, max_length=500)


class FactorSnapshotBatchResponse(BaseModel):
    message: str
    count: int
    symbols: list[str] = Field(default_factory=list)
    updated_at: str


def _store() -> FactorSnapshotStore:
    return FactorSnapshotStore()


@router.get("", response_model=list[FactorSnapshotResponse])
async def list_factor_snapshots(
    limit: int = 20,
    store: FactorSnapshotStore = Depends(_store),
) -> list[FactorSnapshotResponse]:
    items = await store.list_latest_snapshots(limit=limit)
    return [FactorSnapshotResponse(**item) for item in items]


@router.get("/{symbol}", response_model=FactorSnapshotResponse)
async def get_factor_snapshot(
    symbol: str,
    store: FactorSnapshotStore = Depends(_store),
) -> FactorSnapshotResponse:
    snapshot = await store.get_latest_snapshot(symbol)
    if snapshot is None:
        raise AppError(
            "factor_snapshot_not_found",
            f"Factor snapshot not found for {symbol.upper()}",
            status_code=404,
        )
    return FactorSnapshotResponse(**snapshot)


@internal_router.post("/batch", response_model=FactorSnapshotBatchResponse)
async def upsert_factor_snapshots(
    request: FactorSnapshotBatchRequest,
    _authorized: None = Depends(require_internal_sidecar_secret),
    store: FactorSnapshotStore = Depends(_store),
) -> FactorSnapshotBatchResponse:
    manifest = await store.upsert_snapshots(
        [item.model_dump(mode="json", exclude_none=True) for item in request.snapshots]
    )
    return FactorSnapshotBatchResponse(
        message="factor snapshots updated",
        count=int(manifest.get("count") or 0),
        symbols=[str(symbol) for symbol in manifest.get("symbols") or []],
        updated_at=str(manifest.get("updated_at")),
    )
