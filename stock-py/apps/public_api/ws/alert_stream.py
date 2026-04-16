from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, Query, WebSocket, WebSocketDisconnect
from sqlalchemy.ext.asyncio import AsyncSession

from apps.public_api.routers.alerts import build_public_alert_payload
from domains.signals.repository import SignalRepository
from infra.db.session import get_db_session

router = APIRouter(prefix="/alerts", tags=["alerts"])


@router.websocket("/ws")
async def alert_stream(
    websocket: WebSocket,
    limit: int = Query(default=50, ge=1, le=200),
    since_id: int | None = Query(default=None, ge=1),
    symbol: str | None = Query(default=None),
    poll_interval_ms: int = Query(default=1000, ge=250, le=10_000),
    db: AsyncSession = Depends(get_db_session),
) -> None:
    await websocket.accept()
    repository = SignalRepository(db)
    cursor = int(since_id or 0)

    try:
        snapshot = await repository.list_recent_alerts(
            limit=limit,
            since_id=since_id,
            symbol=symbol,
            ascending=since_id is not None,
        )
        payloads = [build_public_alert_payload(signal) for signal in snapshot]
        if payloads:
            cursor = max(cursor, max(int(item["signal_id"]) for item in payloads))
        await websocket.send_json(
            {
                "type": "snapshot",
                "alerts": payloads,
                "cursor": cursor,
            }
        )

        while True:
            await asyncio.sleep(poll_interval_ms / 1000)
            updates = await repository.list_recent_alerts(
                limit=limit,
                since_id=cursor or None,
                symbol=symbol,
                ascending=True,
            )
            if not updates:
                continue
            for signal in updates:
                payload = build_public_alert_payload(signal)
                cursor = max(cursor, int(payload["signal_id"]))
                await websocket.send_json({"type": "alert", "payload": payload, "cursor": cursor})
    except WebSocketDisconnect:
        return
