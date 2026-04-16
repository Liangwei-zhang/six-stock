from __future__ import annotations

import inspect
from typing import Any


class CompositeMarketSnapshotEnricher:
    def __init__(self, enrichers: list[Any] | tuple[Any, ...]) -> None:
        self.enrichers = [enricher for enricher in enrichers if enricher is not None]

    async def __call__(
        self,
        symbol: str,
        session: Any,
        snapshot: dict[str, Any],
        bars: list[dict[str, Any]],
        priority: int = 0,
    ) -> dict[str, Any] | None:
        combined: dict[str, Any] = {}
        current_snapshot = dict(snapshot)
        for enricher in self.enrichers:
            result = enricher(symbol, session, dict(current_snapshot), list(bars), priority)
            if inspect.isawaitable(result):
                result = await result
            if not isinstance(result, dict):
                continue
            combined = self._merge_enrichment_payload(combined, result)
            current_snapshot = self._merge_snapshot(current_snapshot, result)
        return combined or None

    @classmethod
    def _merge_enrichment_payload(
        cls,
        existing: dict[str, Any],
        incoming: dict[str, Any],
    ) -> dict[str, Any]:
        merged = dict(existing)

        analysis = dict(merged.get("analysis") or {})
        if isinstance(incoming.get("analysis"), dict):
            analysis.update(incoming["analysis"])
        if analysis:
            merged["analysis"] = analysis

        expert_signals = cls._normalize_expert_signals(merged.get("expert_signals"))
        if isinstance(incoming.get("expert_signals"), dict):
            expert_signals.update(cls._normalize_expert_signals(incoming["expert_signals"]))
        if expert_signals:
            expert_signals.setdefault("version", "v1")
            merged["expert_signals"] = expert_signals

        model_forecast = incoming.get("model_forecast")
        if isinstance(model_forecast, dict):
            merged["model_forecast"] = dict(model_forecast)

        reasons = cls._merge_reason_lists(merged.get("reasons"), incoming.get("reasons"))
        if reasons:
            merged["reasons"] = reasons

        for field_name, value in incoming.items():
            if field_name in {"analysis", "expert_signals", "model_forecast", "reasons"}:
                continue
            if value not in (None, ""):
                merged[field_name] = value
        return merged

    @classmethod
    def _merge_snapshot(cls, snapshot: dict[str, Any], enrichment: dict[str, Any]) -> dict[str, Any]:
        merged = dict(snapshot)
        analysis = dict(merged.get("analysis") or {})
        if isinstance(enrichment.get("analysis"), dict):
            analysis.update(enrichment["analysis"])
        if isinstance(enrichment.get("expert_signals"), dict):
            expert_signals = cls._normalize_expert_signals(analysis.get("expert_signals"))
            expert_signals.update(cls._normalize_expert_signals(enrichment["expert_signals"]))
            expert_signals.setdefault("version", "v1")
            analysis["expert_signals"] = expert_signals
        if isinstance(enrichment.get("model_forecast"), dict):
            analysis["model_forecast"] = dict(enrichment["model_forecast"])
        if analysis:
            merged["analysis"] = analysis
        for field_name in (
            "direction",
            "price",
            "last_price",
            "current_price",
            "confidence",
            "probability",
            "risk_reward_ratio",
            "stop_loss",
            "take_profit_1",
            "take_profit_2",
            "take_profit_3",
            "score",
            "market_regime",
            "market_regime_detail",
            "strategy_window",
            "timeframe",
        ):
            value = enrichment.get(field_name)
            if value not in (None, ""):
                merged[field_name] = value
        reasons = cls._merge_reason_lists(merged.get("reasons"), enrichment.get("reasons"))
        if reasons:
            merged["reasons"] = reasons
        return merged

    @staticmethod
    def _merge_reason_lists(existing: Any, additions: Any) -> list[str]:
        merged: list[str] = []
        for value in (existing, additions):
            if isinstance(value, str):
                candidates = [value]
            elif isinstance(value, (list, tuple, set)):
                candidates = list(value)
            else:
                candidates = []
            for item in candidates:
                text = str(item).strip()
                if text and text not in merged:
                    merged.append(text)
        return merged

    @staticmethod
    def _normalize_expert_signals(value: Any) -> dict[str, Any]:
        if not isinstance(value, dict):
            return {}

        normalized = dict(value)
        if "kronos" in normalized and "kronos_signal" not in normalized:
            normalized["kronos_signal"] = normalized.pop("kronos")
        if "fingpt" in normalized and "fingpt_signal" not in normalized:
            normalized["fingpt_signal"] = normalized.pop("fingpt")
        if "version" not in normalized:
            normalized["version"] = "v1"
        return normalized
