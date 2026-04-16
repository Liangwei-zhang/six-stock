from __future__ import annotations

from typing import Any


class FixedTierPositionSizer:
    """
    Phase 1-2 position sizing: simple alert-level tiers without Kelly.
    """

    TIER_SIZES = {
        "L1": 0.03,
        "L2": 0.02,
        "L3": 0.01,
        "L4": 0.0,
        "L5": 0.0,
    }

    MAX_TOTAL_EXPOSURE = 0.30
    MAX_SINGLE_SECTOR = 0.10
    MAX_CORRELATED_CLUSTER = 0.12

    def suggest(self, alert_level: str | None) -> float:
        normalized_level = str(alert_level or "").strip().upper()
        return float(self.TIER_SIZES.get(normalized_level, 0.0))

    def limits(self) -> dict[str, float]:
        return {
            "max_total_exposure": self.MAX_TOTAL_EXPOSURE,
            "max_single_sector": self.MAX_SINGLE_SECTOR,
            "max_correlated_cluster": self.MAX_CORRELATED_CLUSTER,
        }


class ConditionalKellySizer:
    """
    Phase 3+ Kelly sizing with sample-size and calibration gates.
    """

    MIN_TOTAL_SAMPLES = 200
    MIN_REGIME_SAMPLES = 50
    KELLY_FRACTION = 0.25

    def __init__(self, fallback: FixedTierPositionSizer | None = None) -> None:
        self.fallback = fallback or FixedTierPositionSizer()

    def suggest(
        self,
        alert_level: str,
        calibrated_score: float,
        regime: str,
        sample_stats: dict[str, Any],
    ) -> float:
        total_samples = int(sample_stats.get("total_samples", 0) or 0)
        regime_samples = int(sample_stats.get(f"regime_{regime}_samples", 0) or 0)

        if (
            total_samples < self.MIN_TOTAL_SAMPLES
            or regime_samples < self.MIN_REGIME_SAMPLES
        ):
            return self.fallback.suggest(alert_level)

        probability = max(0.0, min(1.0, float(calibrated_score) / 100.0))
        avg_win = max(0.0, float(sample_stats.get("avg_win_ratio", 1.5) or 0.0))
        avg_loss = max(0.0, float(sample_stats.get("avg_loss_ratio", 1.0) or 0.0))
        if avg_loss <= 0:
            return self.fallback.suggest(alert_level)

        edge_ratio = avg_win / avg_loss if avg_loss > 0 else 1.0
        kelly_fraction = (edge_ratio * probability - (1.0 - probability)) / edge_ratio
        raw_position = max(0.0, kelly_fraction * self.KELLY_FRACTION)
        tier_cap = self.fallback.TIER_SIZES.get(str(alert_level or "").strip().upper(), 0.03)
        return min(raw_position, float(tier_cap))
