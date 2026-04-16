from __future__ import annotations

from typing import Any


class FactorSnapshotLookupEnricher:
    """
    Normalize already-available factor snapshot context into analysis.expert_signals.

    This enricher is intentionally passive: it does not fetch remote data, it only
    promotes factor metadata that already exists on the scanner snapshot.
    """

    async def __call__(
        self,
        symbol: str,
        session: Any,
        snapshot: dict[str, Any],
        bars: list[dict[str, Any]],
        priority: int = 0,
    ) -> dict[str, Any] | None:
        del symbol, session, bars, priority

        analysis = snapshot.get("analysis") if isinstance(snapshot.get("analysis"), dict) else {}
        factor_snapshot = self._normalize_factor_snapshot(
            snapshot.get("factor_snapshot")
            if isinstance(snapshot.get("factor_snapshot"), dict)
            else analysis.get("factor_snapshot")
            if isinstance(analysis.get("factor_snapshot"), dict)
            else snapshot
        )
        if factor_snapshot is None:
            return None
        return {
            "analysis": {"factor_snapshot": factor_snapshot},
            "expert_signals": {"factor_snapshot": factor_snapshot},
        }

    @classmethod
    def _normalize_factor_snapshot(cls, payload: Any) -> dict[str, Any] | None:
        if isinstance(payload, dict) and cls._looks_like_factor_snapshot(payload):
            source_payload = payload
        elif isinstance(payload, dict):
            source_payload = cls._extract_from_snapshot_fields(payload)
        else:
            return None

        if not source_payload:
            return None

        normalized: dict[str, Any] = {
            "source": str(source_payload.get("source") or "vnpy.alpha").strip(),
        }
        for key in ("as_of_date", "model_name"):
            value = source_payload.get(key)
            if value not in (None, ""):
                normalized[key] = str(value).strip()
        for key in ("score", "rank_pct"):
            numeric = cls._coerce_float(source_payload.get(key))
            if numeric is not None:
                normalized[key] = numeric
        features = source_payload.get("features")
        if isinstance(features, dict) and features:
            normalized["features"] = {
                str(key): float(value)
                for key, value in features.items()
                if cls._coerce_float(value) is not None
            }
        return normalized if len(normalized) > 1 else None

    @staticmethod
    def _looks_like_factor_snapshot(payload: dict[str, Any]) -> bool:
        return any(
            key in payload
            for key in ("model_name", "score", "rank_pct", "features", "as_of_date")
        )

    @classmethod
    def _extract_from_snapshot_fields(cls, payload: dict[str, Any]) -> dict[str, Any] | None:
        factor_score = cls._coerce_float(payload.get("factor_score"))
        factor_rank_pct = cls._coerce_float(payload.get("factor_rank_pct"))
        factor_features = (
            payload.get("factor_features") if isinstance(payload.get("factor_features"), dict) else {}
        )
        if factor_score is None and factor_rank_pct is None and not factor_features:
            return None
        return {
            "source": payload.get("factor_source") or "vnpy.alpha",
            "as_of_date": payload.get("factor_as_of_date"),
            "model_name": payload.get("factor_model_name"),
            "score": factor_score,
            "rank_pct": factor_rank_pct,
            "features": factor_features,
        }

    @staticmethod
    def _coerce_float(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None
