from __future__ import annotations

from typing import Any

from infra.http.http_client import get_http_client_factory


class FinGPTSignalEnricher:
    def __init__(
        self,
        *,
        base_url: str,
        secret: str = "",
        timeout_seconds: float = 10.0,
        endpoint_path: str = "/v1/analysis/fingpt",
    ) -> None:
        self.base_url = str(base_url or "").rstrip("/")
        self.secret = str(secret or "").strip()
        self.timeout_seconds = float(timeout_seconds)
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
        if not self.base_url:
            return None

        client = await get_http_client_factory().get_internal_client()
        response = await client.post(
            f"{self.base_url}{self.endpoint_path}",
            json={
                "symbol": symbol,
                "priority": priority,
                "snapshot": snapshot,
                "bars": bars[-30:],
            },
            headers=self._headers(),
            timeout=self.timeout_seconds,
        )
        response.raise_for_status()
        payload = response.json()
        fingpt_signal = self._normalize_signal(payload)
        if fingpt_signal is None:
            return None
        return {
            "analysis": {"fingpt_signal": fingpt_signal},
            "expert_signals": {"fingpt_signal": fingpt_signal},
            "reasons": self._extract_reasons(fingpt_signal),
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
        signal = payload.get("fingpt_signal") if isinstance(payload.get("fingpt_signal"), dict) else payload
        if not isinstance(signal, dict):
            return None
        sentiment = str(signal.get("sentiment") or "neutral").strip().lower()
        if sentiment not in {"positive", "negative", "neutral"}:
            sentiment = "neutral"
        normalized = {
            "source": str(signal.get("source") or "fingpt").strip(),
            "sentiment": sentiment,
        }
        for key in ("confidence",):
            value = signal.get(key)
            if value not in (None, ""):
                normalized[key] = float(value)
        for key in ("headline_count",):
            value = signal.get(key)
            if value not in (None, ""):
                normalized[key] = int(value)
        for key in ("summary", "generated_at"):
            value = signal.get(key)
            if value not in (None, ""):
                normalized[key] = str(value).strip()
        return normalized

    @staticmethod
    def _extract_reasons(signal: dict[str, Any]) -> list[str]:
        sentiment = signal.get("sentiment")
        summary = signal.get("summary")
        if not sentiment:
            return []
        if summary:
            return [f"FinGPT {sentiment} sentiment: {summary}"]
        return [f"FinGPT {sentiment} sentiment signal"]
