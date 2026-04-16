from __future__ import annotations

from typing import Any

from domains.signals.isotonic_calibration import IsotonicCalibration


class MetaGate:
    """
    Meta Gate v1

    v2.2 的第一步实现先收敛为：
    - 统一 L1-L5 语义
    - 输出 composite_score，而非概率
    - 为后续接入 Kronos / FinGPT / TradingAgents 预留 score_components
    """

    BASE_WEIGHTS = {
        "rules": 0.40,
        "kronos": 0.35,
        "fingpt": 0.25,
    }
    LEVEL_THRESHOLDS = {
        "L1": 78.0,
        "L2": 65.0,
        "L3": 50.0,
        "L5": 0.0,
    }
    ESCALATION_DISAGREEMENT_THRESHOLD = 30.0
    WEAK_SIGNAL_THRESHOLD = 48.0
    WEAK_SETUP_THRESHOLD = 52.0
    BREAKOUT_MIN_SIGNAL_SCORE = 60.0
    ESCALATION_DEGRADATION_THRESHOLD = 12.0
    SIGNAL_FIT_MIN_THRESHOLD = 6.0
    MAX_GATE_ADJUSTMENT = 15.0

    def evaluate(
        self,
        *,
        strategy: str,
        source_strategy: str,
        combined_score: float,
        ranking_score: float,
        signal_fit_score: float,
        regime_bias: float,
        degradation_penalty: float,
        current_signal_score: float,
        kronos_signal: dict[str, Any] | None = None,
        fingpt_signal: dict[str, Any] | None = None,
        regime: str = "range",
        symbol_history: dict[str, Any] | None = None,
        benchmark_only_source_strategies: set[str] | None = None,
        analysis: dict[str, Any] | None = None,
        gate_adjustment: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        normalized_strategy = str(strategy or "").strip().lower()
        normalized_source_strategy = str(source_strategy or "").strip().lower()
        analysis = analysis if isinstance(analysis, dict) else {}
        del regime, symbol_history
        benchmark_only_source_strategies = benchmark_only_source_strategies or set()

        suppressed_reasons: list[str] = []
        deferred_reasons: list[str] = []

        expert_signals = (
            analysis.get("expert_signals")
            if isinstance(analysis.get("expert_signals"), dict)
            else {}
        )
        resolved_kronos_signal = (
            kronos_signal
            if isinstance(kronos_signal, dict)
            else expert_signals.get("kronos_signal")
            if isinstance(expert_signals.get("kronos_signal"), dict)
            else analysis.get("kronos_signal")
            if isinstance(analysis.get("kronos_signal"), dict)
            else None
        )
        resolved_fingpt_signal = (
            fingpt_signal
            if isinstance(fingpt_signal, dict)
            else expert_signals.get("fingpt_signal")
            if isinstance(expert_signals.get("fingpt_signal"), dict)
            else analysis.get("fingpt_signal")
            if isinstance(analysis.get("fingpt_signal"), dict)
            else None
        )

        if normalized_source_strategy in benchmark_only_source_strategies:
            suppressed_reasons.append("benchmark-only-strategy")
        if signal_fit_score < self.SIGNAL_FIT_MIN_THRESHOLD:
            suppressed_reasons.append("signal-fit-weak")
        if current_signal_score < self.WEAK_SIGNAL_THRESHOLD:
            suppressed_reasons.append("signal-confidence-weak")
        if (
            normalized_strategy == "volatility_breakout"
            and current_signal_score < self.BREAKOUT_MIN_SIGNAL_SCORE
        ):
            suppressed_reasons.append("breakout-confidence-weak")

        setup_quality = self._coerce_float(analysis.get("setup_quality"))
        if (
            setup_quality is not None
            and setup_quality < self.WEAK_SETUP_THRESHOLD
            and not any(
                self._truthy(analysis.get(field_name))
                for field_name in ("volume_confirmed", "trend_confirmed", "reversal_confirmed")
            )
        ):
            suppressed_reasons.append("setup-quality-weak")

        available_sources: dict[str, float] = {"rules": float(current_signal_score)}
        direction_votes: dict[str, str] = {
            "rules": self._rules_direction_vote(current_signal_score),
        }
        if isinstance(resolved_kronos_signal, dict):
            available_sources["kronos"] = self._kronos_to_score(resolved_kronos_signal)
            direction_votes["kronos"] = self._normalize_trade_direction(
                resolved_kronos_signal.get("direction")
            )
        if isinstance(resolved_fingpt_signal, dict):
            available_sources["fingpt"] = self._fingpt_to_score(resolved_fingpt_signal)
            direction_votes["fingpt"] = self._fingpt_direction_vote(resolved_fingpt_signal)

        weights = self._redistribute_weights(
            set(available_sources.keys()),
            analysis=analysis,
        )
        weighted_source_score = sum(
            available_sources[source] * weights[source]
            for source in available_sources
        )
        selection_bonus = max(-8.0, min(8.0, (combined_score - 20.0) * 0.3))
        degradation_drag = min(10.0, degradation_penalty * 0.6)

        score_delta = self._bounded_score_delta(gate_adjustment)
        composite_score = max(
            0.0,
            min(
                100.0,
                weighted_source_score + selection_bonus - degradation_drag + score_delta,
            ),
        )
        scores = list(available_sources.values())
        disagreement_score = max(scores) - min(scores) if len(scores) >= 2 else 0.0

        escalation_reasons: list[str] = []
        if (
            disagreement_score >= self.ESCALATION_DISAGREEMENT_THRESHOLD
            and composite_score >= self.LEVEL_THRESHOLDS["L3"]
        ):
            escalation_reasons.append("expert-source-disagreement")
        if (
            degradation_penalty >= self.ESCALATION_DEGRADATION_THRESHOLD
            and composite_score >= self.LEVEL_THRESHOLDS["L3"]
        ):
            escalation_reasons.append("strategy-degradation-detected")

        decision_level = "L5"
        if suppressed_reasons:
            decision_level = "L5"
        elif escalation_reasons:
            decision_level = "L4"
            deferred_reasons.extend(escalation_reasons)
        elif composite_score >= self.LEVEL_THRESHOLDS["L1"]:
            decision_level = "L1"
        elif composite_score >= self.LEVEL_THRESHOLDS["L2"]:
            decision_level = "L2"
        elif composite_score >= self.LEVEL_THRESHOLDS["L3"]:
            decision_level = "L3"
            deferred_reasons.append("combined-score-below-publish-threshold")
        else:
            decision_level = "L5"
            suppressed_reasons.append("composite-score-below-threshold")

        persist_allowed = decision_level != "L5"
        publish_allowed = decision_level in {"L1", "L2"}
        escalate_allowed = decision_level == "L4"

        score_components = {
            "rules_score": round(current_signal_score, 4),
            "weighted_source_score": round(weighted_source_score, 4),
            "combined_score": round(combined_score, 4),
            "ranking_score": round(ranking_score, 4),
            "signal_fit_score": round(signal_fit_score, 4),
            "regime_bias": round(regime_bias, 4),
            "selection_bonus": round(selection_bonus, 4),
            "degradation_penalty": round(degradation_penalty, 4),
            "degradation_drag": round(degradation_drag, 4),
            "disagreement_score": round(disagreement_score, 4),
            "gate_adjustment_delta": round(score_delta, 4),
            "composite_score": round(composite_score, 4),
        }
        if "kronos" in available_sources:
            score_components["kronos_score"] = round(available_sources["kronos"], 4)
        if "fingpt" in available_sources:
            score_components["fingpt_score"] = round(available_sources["fingpt"], 4)

        calibration_snapshot = (
            analysis.get("calibration_snapshot")
            if isinstance(analysis.get("calibration_snapshot"), dict)
            else {}
        )
        probability_calibration = (
            calibration_snapshot.get("probability_calibration")
            if isinstance(calibration_snapshot.get("probability_calibration"), dict)
            else {}
        )
        calibrated_prob = IsotonicCalibration().predict(
            composite_score,
            probability_calibration,
        )
        if calibrated_prob is not None:
            score_components["calibrated_prob"] = round(calibrated_prob, 6)

        return {
            "decision_level": decision_level,
            "persist_allowed": persist_allowed,
            "publish_allowed": publish_allowed,
            "escalate_allowed": escalate_allowed,
            "suppressed_reasons": suppressed_reasons,
            "deferred_reasons": deferred_reasons,
            "current_signal_score": round(current_signal_score, 4),
            "ranking_score": round(ranking_score, 4),
            "combined_score": round(combined_score, 4),
            "signal_fit_score": round(signal_fit_score, 4),
            "regime_bias": round(regime_bias, 4),
            "degradation_penalty": round(degradation_penalty, 4),
            "composite_score": round(composite_score, 4),
            "calibrated_prob": round(calibrated_prob, 6) if calibrated_prob is not None else None,
            "disagreement_score": round(disagreement_score, 4),
            "score_components": score_components,
            "source_availability": {
                "rules": True,
                "kronos": isinstance(resolved_kronos_signal, dict),
                "fingpt": isinstance(resolved_fingpt_signal, dict),
                "tradingagents_review": isinstance(analysis.get("tradingagents_review"), dict),
            },
            "available_sources": list(available_sources.keys()),
            "degraded": len(available_sources) < len(self.BASE_WEIGHTS),
            "direction_votes": direction_votes,
            "weights_used": {source: round(weight, 4) for source, weight in weights.items()},
        }

    @classmethod
    def _bounded_score_delta(cls, gate_adjustment: dict[str, Any] | None) -> float:
        if not isinstance(gate_adjustment, dict):
            return 0.0
        score_delta = cls._coerce_float(gate_adjustment.get("score_delta")) or 0.0
        return max(-cls.MAX_GATE_ADJUSTMENT, min(cls.MAX_GATE_ADJUSTMENT, score_delta))

    @classmethod
    def _redistribute_weights(
        cls,
        available: set[str],
        *,
        analysis: dict[str, Any],
    ) -> dict[str, float]:
        base_weights = dict(cls.BASE_WEIGHTS)
        calibration_snapshot = (
            analysis.get("calibration_snapshot")
            if isinstance(analysis.get("calibration_snapshot"), dict)
            else {}
        )
        expert_signal_weights = (
            calibration_snapshot.get("expert_signal_weights")
            if isinstance(calibration_snapshot.get("expert_signal_weights"), dict)
            else {}
        )
        if "kronos" in base_weights:
            base_weights["kronos"] *= cls._expert_weight(expert_signal_weights, "kronos_signal")
        if "fingpt" in base_weights:
            base_weights["fingpt"] *= cls._expert_weight(expert_signal_weights, "fingpt_signal")

        if available == set(base_weights.keys()):
            total = sum(base_weights.values())
            return {key: value / total for key, value in base_weights.items()}

        total = sum(base_weights[source] for source in available)
        if total <= 0:
            return {source: 1.0 / len(available) for source in available}
        return {source: base_weights[source] / total for source in available}

    @classmethod
    def _expert_weight(cls, payload: dict[str, Any], key: str) -> float:
        numeric = cls._coerce_float(payload.get(key))
        if numeric is None:
            return 1.0
        return max(0.75, min(1.25, numeric))

    @staticmethod
    def _rules_direction_vote(score: float) -> str:
        if score >= 55:
            return "buy"
        if score <= 35:
            return "sell"
        return "neutral"

    @classmethod
    def _normalize_trade_direction(cls, value: Any) -> str:
        normalized = str(value or "").strip().lower().replace("-", "_")
        if normalized in {"buy", "split_buy", "up", "bullish", "long", "positive"}:
            return "buy"
        if normalized in {"sell", "split_sell", "down", "bearish", "short", "negative"}:
            return "sell"
        return "neutral"

    @classmethod
    def _kronos_to_score(cls, signal: dict[str, Any]) -> float:
        confidence = cls._normalize_percentage(signal.get("confidence"))
        probability = cls._normalize_percentage(signal.get("probability"))
        predicted_return_pct = cls._normalize_return_percent(signal.get("predicted_return_pct"))
        dispersion = cls._normalize_fraction(signal.get("path_dispersion")) or cls._normalize_fraction(
            signal.get("forecast_dispersion")
        )

        base_candidates = [value for value in (confidence, probability) if value is not None]
        base = max(base_candidates or [50.0])
        if predicted_return_pct is not None:
            base += min(12.0, abs(predicted_return_pct) * 2.0)
        if dispersion is not None:
            base -= max(0.0, dispersion - 0.3) * 30.0
        if cls._normalize_trade_direction(signal.get("direction")) == "neutral":
            base *= 0.6
        return max(0.0, min(100.0, base))

    @classmethod
    def _fingpt_to_score(cls, signal: dict[str, Any]) -> float:
        sentiment_score = cls._coerce_float(signal.get("sentiment_score"))
        if sentiment_score is None:
            sentiment_score = cls._sentiment_to_numeric(signal.get("sentiment"))
        catalyst_strength = cls._normalize_fraction(signal.get("catalyst_strength"))
        if catalyst_strength is None:
            headline_count = cls._coerce_float(signal.get("headline_count")) or 0.0
            catalyst_strength = min(1.0, headline_count / 20.0)
        risk_flags = signal.get("document_risk_flags") or signal.get("risk_flags") or []
        risk_count = len(risk_flags) if isinstance(risk_flags, list) else 0
        alignment = cls._normalize_fraction(signal.get("source_alignment")) or 0.5
        confidence = cls._normalize_percentage(signal.get("confidence")) or 50.0

        sentiment_points = (sentiment_score + 1.0) * 50.0
        base = (sentiment_points * 0.6) + (confidence * 0.4)
        catalyst_bonus = catalyst_strength * 20.0
        risk_penalty = min(20.0, risk_count * 5.0)
        alignment_factor = 0.7 + (alignment * 0.3)
        return max(0.0, min(100.0, (base + catalyst_bonus - risk_penalty) * alignment_factor))

    @classmethod
    def _fingpt_direction_vote(cls, signal: dict[str, Any]) -> str:
        explicit_direction = cls._normalize_trade_direction(
            signal.get("event_direction") or signal.get("direction")
        )
        if explicit_direction != "neutral":
            return explicit_direction
        sentiment_score = cls._coerce_float(signal.get("sentiment_score"))
        if sentiment_score is None:
            sentiment_score = cls._sentiment_to_numeric(signal.get("sentiment"))
        if sentiment_score > 0.15:
            return "buy"
        if sentiment_score < -0.15:
            return "sell"
        return "neutral"

    @classmethod
    def _normalize_percentage(cls, value: Any) -> float | None:
        numeric = cls._coerce_float(value)
        if numeric is None:
            return None
        if 0.0 <= numeric <= 1.0:
            numeric *= 100.0
        return max(0.0, min(100.0, numeric))

    @classmethod
    def _normalize_fraction(cls, value: Any) -> float | None:
        numeric = cls._coerce_float(value)
        if numeric is None:
            return None
        if numeric > 1.0:
            numeric /= 100.0
        return max(0.0, min(1.0, numeric))

    @classmethod
    def _normalize_return_percent(cls, value: Any) -> float | None:
        numeric = cls._coerce_float(value)
        if numeric is None:
            return None
        if -1.0 <= numeric <= 1.0:
            numeric *= 100.0
        return numeric

    @staticmethod
    def _sentiment_to_numeric(value: Any) -> float:
        normalized = str(value or "").strip().lower()
        if normalized in {"positive", "bullish", "buy"}:
            return 0.6
        if normalized in {"negative", "bearish", "sell"}:
            return -0.6
        return 0.0

    @staticmethod
    def _truthy(value: Any) -> bool:
        if isinstance(value, bool):
            return value
        if isinstance(value, (int, float)):
            return value > 0
        if isinstance(value, str):
            return value.strip().lower() in {"1", "true", "yes", "y", "on"}
        return False

    @staticmethod
    def _coerce_float(value: Any) -> float | None:
        if value in (None, ""):
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None
