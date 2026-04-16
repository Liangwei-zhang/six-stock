from __future__ import annotations

from typing import Any

from domains.execution.paper_account_store import PaperAccountStore
from infra.core.config import get_settings
from infra.http.http_client import get_http_client_factory


class VnpyBridgeGateway:
    def __init__(
        self,
        *,
        base_url: str | None = None,
        timeout_seconds: float | None = None,
        paper_store: PaperAccountStore | None = None,
    ) -> None:
        settings = get_settings()
        self.base_url = str(base_url or settings.vnpy_bridge_base_url or "").strip().rstrip("/")
        self.timeout_seconds = float(timeout_seconds or settings.vnpy_bridge_timeout_seconds)
        self.paper_mode = bool(settings.paper_account_enabled or not self.base_url)
        self.paper_store = paper_store or PaperAccountStore()

    async def submit_order(
        self,
        *,
        symbol: str,
        side: str,
        price: float,
        quantity: float | None = None,
        notional: float | None = None,
        external_ref: str | None = None,
        source: str = "stock-py.vnpy_bridge",
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if self.paper_mode:
            result = await self.paper_store.execute_order(
                symbol=symbol,
                side=side,
                price=price,
                quantity=quantity,
                notional=notional,
                external_ref=external_ref,
                source=source,
                metadata=metadata,
            )
            result["bridge_mode"] = "paper"
            return result

        client = await get_http_client_factory().get_external_client()
        response = await client.post(
            f"{self.base_url}/orders",
            json={
                "symbol": symbol,
                "side": side,
                "price": price,
                "quantity": quantity,
                "notional": notional,
                "external_ref": external_ref,
                "source": source,
                "metadata": metadata or {},
            },
            timeout=self.timeout_seconds,
        )
        response.raise_for_status()
        payload = response.json()
        if isinstance(payload, dict):
            payload.setdefault("bridge_mode", "vnpy")
            return payload
        return {"bridge_mode": "vnpy", "result": payload}
