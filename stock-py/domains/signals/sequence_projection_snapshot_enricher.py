from __future__ import annotations

import math
from typing import Any


class SequenceProjectionSnapshotEnricher:
    def __init__(
        self,
        *,
        lookback_bars: int = 120,
        horizon_bars: int = 5,
        min_history_bars: int = 60,
    ) -> None:
        self.lookback_bars = max(int(lookback_bars), 20)
        self.horizon_bars = max(int(horizon_bars), 1)
        self.min_history_bars = max(int(min_history_bars), 20)

    def __call__(
        self,
        symbol: str,
        session: Any,
        snapshot: dict[str, Any],
        bars: list[dict[str, Any]],
        priority: int = 0,
    ) -> dict[str, Any] | None:
        del symbol, session, priority
        normalized_bars = self._normalize_bars(bars)
        if len(normalized_bars) < self.min_history_bars:
            return None

        window = normalized_bars[-self.lookback_bars :]
        closes = [bar["close"] for bar in window]
        if len(closes) < 3:
            return None

        returns = [
            ((closes[index] / closes[index - 1]) - 1.0)
            for index in range(1, len(closes))
            if closes[index - 1] > 0
        ]
        if len(returns) < 2:
            return None

        weights = [1.0 + ((index + 1) / len(returns)) for index in range(len(returns))]
        total_weight = sum(weights)
        weighted_mean = sum(value * weight for value, weight in zip(returns, weights)) / total_weight
        weighted_variance = sum(
            ((value - weighted_mean) ** 2) * weight for value, weight in zip(returns, weights)
        ) / total_weight
        weighted_volatility = math.sqrt(max(weighted_variance, 0.0))

        projected_return = weighted_mean * self.horizon_bars
        projected_return_pct = projected_return * 100.0
        realized_horizon_volatility = weighted_volatility * math.sqrt(self.horizon_bars)
        target_price = closes[-1] * max(0.01, 1.0 + projected_return)

        snapshot_direction = self._normalize_direction(snapshot.get("direction"))
        threshold = max(realized_horizon_volatility * 0.35, 0.25 / 100.0)
        forecast_direction = snapshot_direction
        if projected_return > threshold:
            forecast_direction = "buy"
        elif projected_return < -threshold:
            forecast_direction = "sell"

        signal_to_noise = abs(projected_return) / max(realized_horizon_volatility, 1e-6)
        confidence = min(92.0, max(52.0, 52.0 + (math.tanh(signal_to_noise / 2.0) * 38.0)))
        probability = min(0.96, max(0.52, 0.5 + (math.tanh(signal_to_noise) * 0.24)))
        aligned = (
            forecast_direction == snapshot_direction
            if forecast_direction is not None and snapshot_direction is not None
            else None
        )

        reasons: list[str] = []
        if abs(projected_return_pct) >= 0.2:
            if aligned is False:
                reasons.append(
                    f"Projection forecast diverges from heuristic bias ({projected_return_pct:+.2f}%/{self.horizon_bars} bars)"
                )
            else:
                reasons.append(
                    f"Projection forecast {projected_return_pct:+.2f}% over {self.horizon_bars} bars"
                )

        return {
            "analysis": {
                "forecast_context_bar_count": len(window),
                "forecast_horizon_bars": self.horizon_bars,
                "forecast_trend_alignment": aligned,
            },
            "model_forecast": {
                "source": "sequence_projection",
                "model_name": "sequence_projection_baseline",
                "model_version": "v1",
                "direction": forecast_direction,
                "confidence": round(confidence, 4),
                "probability": round(probability, 6),
                "predicted_return_pct": round(projected_return_pct, 6),
                "target_price": round(target_price, 6),
                "expected_volatility": round(realized_horizon_volatility * 100.0, 6),
                "context_bars": len(window),
                "horizon_bars": self.horizon_bars,
            },
            "reasons": reasons,
        }

    @staticmethod
    def _normalize_bars(bars: list[dict[str, Any]]) -> list[dict[str, float]]:
        normalized: list[dict[str, float]] = []
        for bar in bars:
            try:
                normalized.append(
                    {
                        "open": float(bar["open"]),
                        "high": float(bar["high"]),
                        "low": float(bar["low"]),
                        "close": float(bar["close"]),
                        "volume": float(bar.get("volume", 0) or 0),
                    }
                )
            except (KeyError, TypeError, ValueError):
                continue
        return normalized

    @staticmethod
    def _normalize_direction(value: Any) -> str | None:
        normalized = str(value or "").strip().lower().replace("-", "_")
        if normalized in {"buy", "split_buy", "up", "bullish", "long"}:
            return "buy"
        if normalized in {"sell", "split_sell", "down", "bearish", "short"}:
            return "sell"
        return None