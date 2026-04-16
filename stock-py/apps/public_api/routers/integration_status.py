from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from domains.integrations.runtime_status import IntegrationStatusService

router = APIRouter(prefix="/integrations", tags=["integrations"])


class IntegrationProjectStatusResponse(BaseModel):
    key: str
    label: str
    role: str
    mode: str
    status: str
    configured: bool
    detail: str
    endpoint: str | None = None
    updated_at: str
    meta: dict[str, Any] = Field(default_factory=dict)


class IntegrationStatusSnapshotResponse(BaseModel):
    generated_at: str
    projects: list[IntegrationProjectStatusResponse] = Field(default_factory=list)


def _service() -> IntegrationStatusService:
    return IntegrationStatusService()


@router.get("/status", response_model=IntegrationStatusSnapshotResponse)
async def get_integration_status(
    service: IntegrationStatusService = Depends(_service),
) -> IntegrationStatusSnapshotResponse:
    payload = await service.snapshot()
    return IntegrationStatusSnapshotResponse(**payload)
