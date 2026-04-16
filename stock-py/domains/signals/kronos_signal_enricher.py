from __future__ import annotations

from typing import Any

from infra.http.http_client import get_http_client_factory


class KronosSignalEnricher:
    def __init__(
        self,
        *,
        base_url: str,
        secret: str = "",
        timeout_seconds: float = 10.0,
        min_history_bars: int = 60,
        endpoint_path: str = "/v1/forecast/kronos",
    ) -> None:
        self.base_url = str(base_url or "").rstrip("/")
        self.secret = str(secret or "").strip()
        self.timeout_seconds = float(timeout_seconds)
        self.min_history_bars = max(int(min_history_bars), 20)
        self.endpoint_path = endpoint_path

    async def __call__(
        self,
        symbol: str,
        session: Any,
        snapshot: dict[str, Any],
        bars: list[dict[str, Any]],
        priority: int = 0,
    ) -> dict[str, Any] | None:
        del session
        if not self.base_url or len(bars) < self.min_history_bars:
            return None

        client = await get_http_client_factory().get_internal_client()
        response = await client.post(
            f"{self.base_url}{self.endpoint_path}",
            json={
                "symbol": symbol,
                "priority": priority,
                "snapshot": snapshot,
                "bars": bars[-self.min_history_bars :],
            },
            headers=self._headers(),
            timeout=self.timeout_seconds,
        )
        response.raise_for_status()
        payload = response.json()
        kronos_signal = self._normalize_signal(payload)
        if kronos_signal is None:
            return None
        return {
            "analysis": {"kronos_signal": kronos_signal},
            "expert_signals": {"kronos_signal": kronos_signal},
            "reasons": self._extract_reasons(kronos_signal),
        }

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.secret:
            headers["X-Internal-Sidecar-Secret"] = self.secret
        return headers

    @staticmethod
    def _normalize_signal(payload: Any) -> dict[str, Any] | None:
        if not isinstance(payload, dict):
            return None
        signal = payload.get("kronos_signal") if isinstance(payload.get("kronos_signal"), dict) else payload
        if not isinstance(signal, dict):
            return None
        source = str(signal.get("source") or "kronos").strip()
        direction = str(signal.get("direction") or "").strip().lower().replace("-", "_")
        if direction not in {"buy", "sell", "neutral"}:
            direction = "neutral"
        normalized = {
            "source": source,
            "direction": direction,
        }
        for key in ("confidence", "probability", "predicted_return_pct", "target_price"):
            value = signal.get(key)
            if value not in (None, ""):
                normalized[key] = float(value)
        for key in ("horizon_bars", "context_bars", "sample_count"):
            value = signal.get(key)
            if value not in (None, ""):
                normalized[key] = int(value)
        generated_at = signal.get("generated_at")
        if generated_at not in (None, ""):
            normalized["generated_at"] = str(generated_at)
        return normalized

    @staticmethod
    def _extract_reasons(signal: dict[str, Any]) -> list[str]:
        predicted_return_pct = signal.get("predicted_return_pct")
        horizon_bars = signal.get("horizon_bars")
        if predicted_return_pct in (None, "") or horizon_bars in (None, ""):
            return []
        return [
            f"Kronos forecast {float(predicted_return_pct):+.2f}% over {int(horizon_bars)} bars"
        ]
