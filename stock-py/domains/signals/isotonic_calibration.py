from __future__ import annotations

from typing import Any


class IsotonicCalibration:
    MIN_OBSERVATIONS = 20

    def fit(self, observations: list[dict[str, Any]]) -> dict[str, Any] | None:
        normalized = [
            {
                "score": float(item["score"]),
                "outcome": 1.0 if bool(item["outcome"]) else 0.0,
            }
            for item in observations
            if self._valid_observation(item)
        ]
        if len(normalized) < self.MIN_OBSERVATIONS:
            return None

        normalized.sort(key=lambda item: (item["score"], item["outcome"]))
        blocks: list[dict[str, float]] = []
        for item in normalized:
            score = float(item["score"])
            outcome = float(item["outcome"])
            if blocks and blocks[-1]["max_score"] == score:
                blocks[-1]["sum_outcomes"] += outcome
                blocks[-1]["count"] += 1
                blocks[-1]["probability"] = blocks[-1]["sum_outcomes"] / blocks[-1]["count"]
                continue
            blocks.append(
                {
                    "min_score": score,
                    "max_score": score,
                    "sum_outcomes": outcome,
                    "count": 1.0,
                    "probability": outcome,
                }
            )

        index = 0
        while index < len(blocks) - 1:
            if blocks[index]["probability"] <= blocks[index + 1]["probability"]:
                index += 1
                continue
            merged = {
                "min_score": blocks[index]["min_score"],
                "max_score": blocks[index + 1]["max_score"],
                "sum_outcomes": blocks[index]["sum_outcomes"] + blocks[index + 1]["sum_outcomes"],
                "count": blocks[index]["count"] + blocks[index + 1]["count"],
            }
            merged["probability"] = merged["sum_outcomes"] / merged["count"]
            blocks[index : index + 2] = [merged]
            if index > 0:
                index -= 1

        points = [
            {
                "min_score": round(block["min_score"], 6),
                "max_score": round(block["max_score"], 6),
                "probability": round(block["probability"], 6),
                "count": int(block["count"]),
            }
            for block in blocks
        ]
        return {
            "kind": "isotonic",
            "sample_count": len(normalized),
            "points": points,
        }

    def predict(self, score: float, calibration: dict[str, Any] | None) -> float | None:
        if not isinstance(calibration, dict):
            return None
        points = calibration.get("points")
        if not isinstance(points, list) or not points:
            return None
        numeric_score = float(score)
        selected = None
        for point in points:
            if not isinstance(point, dict):
                continue
            max_score = self._coerce_float(point.get("max_score"))
            if max_score is None:
                continue
            selected = point
            if numeric_score <= max_score:
                break
        if not isinstance(selected, dict):
            return None
        probability = self._coerce_float(selected.get("probability"))
        if probability is None:
            return None
        return max(0.0, min(1.0, probability))

    @staticmethod
    def _valid_observation(item: dict[str, Any]) -> bool:
        try:
            float(item.get("score"))
        except (TypeError, ValueError):
            return False
        return item.get("outcome") in {0, 1, False, True}

    @staticmethod
    def _coerce_float(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None
