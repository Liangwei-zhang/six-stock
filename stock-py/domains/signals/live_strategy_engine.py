from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from domains.signals.calibration_service import CalibrationService
from domains.signals.exit_level_calculator import ExitLevelCalculator
from domains.signals.position_sizing import FixedTierPositionSizer
from domains.signals.strategy_selector import StrategySelector

try:
    from domains.signals.schemas import SignalCandidate as SignalCandidateModel
except Exception:  # pragma: no cover - optional in dependency-light environments
    SignalCandidateModel = None


class LiveStrategyEngine:
    def __init__(
        self,
        *,
        strategy_selector: StrategySelector | None = None,
        calibration_service: CalibrationService | None = None,
        exit_level_calculator: ExitLevelCalculator | None = None,
        position_sizer: FixedTierPositionSizer | None = None,
    ) -> None:
        self.calibration_service = calibration_service or CalibrationService()
        self.strategy_selector = strategy_selector or StrategySelector(
            calibration_service=self.calibration_service,
        )
        self.exit_level_calculator = exit_level_calculator or ExitLevelCalculator(
            calibration_service=self.calibration_service,
        )
        self.position_sizer = position_sizer or FixedTierPositionSizer()

    def select_strategy(
        self,
        symbol: str,
        market_snapshot: dict[str, Any],
        context: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return self.strategy_selector.select(symbol, market_snapshot, context)

    def score_candidate_breakdown(self, candidate: dict[str, Any]) -> dict[str, Any]:
        analysis = candidate.get("analysis") if isinstance(candidate.get("analysis"), dict) else {}
        calibration = self.calibration_service.current_snapshot({"analysis": analysis}, None)
        model_forecast = self._extract_model_forecast(analysis)

        base_score = 32.0
        signal_bias = 8.0 if str(candidate.get("type", "")).lower().startswith("buy") else 6.0
        confidence = self._percentage_to_points(
            candidate.get("confidence", analysis.get("confidence")),
            scale=0.25 * self.calibration_service.score_multiplier("confidence", calibration),
        )
        probability = self._fraction_to_points(
            candidate.get("probability", analysis.get("probability")),
            scale=30.0 * self.calibration_service.score_multiplier("probability", calibration),
        )
        risk_reward = min(
            15.0,
            max(
                0.0,
                (
                    self._coerce_float(
                        candidate.get("risk_reward_ratio", analysis.get("risk_reward_ratio"))
                    )
                    or 0.0
                )
                * 5.0
                * self.calibration_service.score_multiplier("risk_reward", calibration),
            ),
        )
        volume_bonus = (
            8.0 * self.calibration_service.score_multiplier("volume", calibration)
            if self._truthy(analysis.get("volume_confirmed", candidate.get("volume_confirmed")))
            else 0.0
        )
        trend_bonus = (
            8.0 * self.calibration_service.score_multiplier("trend", calibration)
            if self._truthy(analysis.get("trend_confirmed", candidate.get("trend_confirmed")))
            else 0.0
        )
        reversal_bonus = (
            6.0 * self.calibration_service.score_multiplier("reversal", calibration)
            if self._truthy(analysis.get("reversal_confirmed", candidate.get("reversal_confirmed")))
            else 0.0
        )
        quality_bonus = self._percentage_to_points(
            analysis.get("setup_quality"),
            scale=0.15 * self.calibration_service.score_multiplier("quality", calibration),
        )
        stale_penalty = (
            10.0 * self.calibration_service.score_multiplier("stale_penalty", calibration)
            if self._truthy(analysis.get("stale_data"))
            else 0.0
        )
        liquidity_penalty = (
            8.0 * self.calibration_service.score_multiplier("liquidity_penalty", calibration)
            if self._truthy(analysis.get("low_liquidity"))
            else 0.0
        )
        forecast_alignment_bonus = self._forecast_alignment_bonus(
            candidate.get("type"),
            model_forecast,
        )

        raw_total = (
            base_score
            + signal_bias
            + confidence
            + probability
            + risk_reward
            + volume_bonus
            + trend_bonus
            + reversal_bonus
            + quality_bonus
            + forecast_alignment_bonus
            - stale_penalty
            - liquidity_penalty
        )
        rules_raw_total = raw_total - forecast_alignment_bonus
        clamped_total = int(max(0, min(100, round(raw_total))))
        return {
            "calibration_version": calibration.version,
            "base_score": round(base_score, 4),
            "signal_bias": round(signal_bias, 4),
            "confidence_points": round(confidence, 4),
            "probability_points": round(probability, 4),
            "risk_reward_points": round(risk_reward, 4),
            "volume_bonus": round(volume_bonus, 4),
            "trend_bonus": round(trend_bonus, 4),
            "reversal_bonus": round(reversal_bonus, 4),
            "quality_bonus": round(quality_bonus, 4),
            "forecast_alignment_bonus": round(forecast_alignment_bonus, 4),
            "forecast_source": (
                str(model_forecast.get("source")).strip()
                if isinstance(model_forecast, dict) and model_forecast.get("source")
                else None
            ),
            "forecast_direction": (
                self._normalize_trade_direction(model_forecast.get("direction"))
                if isinstance(model_forecast, dict)
                else None
            ),
            "stale_penalty": round(stale_penalty, 4),
            "liquidity_penalty": round(liquidity_penalty, 4),
            "rules_raw_total": round(rules_raw_total, 4),
            "rules_clamped_total": int(max(0, min(100, round(rules_raw_total)))),
            "raw_total": round(raw_total, 4),
            "clamped_total": clamped_total,
        }

    def score_candidate(self, candidate: dict[str, Any]) -> int:
        return int(self.score_candidate_breakdown(candidate)["clamped_total"])

    def build_signal_candidate(
        self,
        symbol: str,
        market_snapshot: dict[str, Any],
        context: dict[str, Any] | None = None,
    ) -> Any | None:
        signal_type = self._extract_signal_type(market_snapshot)
        price = self._coerce_float(
            market_snapshot.get("price")
            or market_snapshot.get("entry_price")
            or market_snapshot.get("last_price")
            or market_snapshot.get("current_price")
            or market_snapshot.get("close")
        )
        if signal_type is None or price is None or price <= 0:
            return None

        analysis = dict(market_snapshot.get("analysis") or {})
        if isinstance(context, dict) and isinstance(context.get("calibration_snapshot"), dict):
            analysis.setdefault(
                "calibration_snapshot",
                dict(context["calibration_snapshot"]),
            )
        strategy = self.select_strategy(symbol, market_snapshot, context)
        analysis.setdefault("strategy", strategy["strategy"])
        analysis.setdefault("strategy_window", strategy["strategy_window"])
        analysis.setdefault("market_regime", strategy["market_regime"])
        if strategy.get("market_regime_detail"):
            analysis.setdefault("market_regime_detail", strategy["market_regime_detail"])
        if strategy.get("regime_duration_bars") is not None:
            analysis.setdefault("regime_duration_bars", strategy["regime_duration_bars"])
        if strategy.get("regime_metrics"):
            analysis.setdefault("regime_metrics", dict(strategy["regime_metrics"]))
        analysis["strategy_selection"] = {
            "strategy": strategy["strategy"],
            "source": strategy.get("source", "heuristic"),
            "source_strategy": strategy.get("source_strategy", strategy["strategy"]),
            "rank": strategy.get("rank"),
            "ranking_score": strategy.get("ranking_score"),
            "combined_score": strategy.get("combined_score"),
            "signal_fit_score": strategy.get("signal_fit_score"),
            "regime_bias": strategy.get("regime_bias"),
            "degradation_penalty": strategy.get("degradation_penalty"),
            "stable": bool(strategy.get("stable", False)),
            "market_regime_detail": strategy.get("market_regime_detail"),
            "regime_duration_bars": strategy.get("regime_duration_bars"),
            "regime_metrics": dict(strategy.get("regime_metrics") or {}),
            "regime_reasons": list(strategy.get("regime_reasons") or []),
            "calibration_version": strategy.get("calibration_version"),
            "strategy_weight": strategy.get("strategy_weight"),
        }
        if strategy.get("candidates"):
            analysis["strategy_candidates"] = list(strategy["candidates"])
        if strategy.get("alert_decision"):
            alert_decision = dict(strategy["alert_decision"])
            analysis["alert_decision"] = alert_decision
            suppressed_reasons = alert_decision.get("suppressed_reasons")
            if isinstance(suppressed_reasons, list) and suppressed_reasons:
                analysis["suppressed_reasons"] = list(suppressed_reasons)
            analysis["position_sizing"] = self._build_position_sizing_payload(
                alert_decision=alert_decision,
                market_regime=strategy["market_regime"],
            )

        reasons = self._collect_reasons(market_snapshot.get("reasons"), strategy["strategy"])
        model_forecast = self._extract_model_forecast(analysis)
        confidence = self._normalize_percentage(
            market_snapshot.get("confidence", analysis.get("confidence")),
        )
        if confidence is None and model_forecast is not None:
            confidence = self._normalize_percentage(model_forecast.get("confidence"))
        probability = self._normalize_fraction(
            market_snapshot.get("probability", analysis.get("probability")),
        )
        if probability is None and model_forecast is not None:
            probability = self._normalize_fraction(model_forecast.get("probability"))
        risk_reward_ratio = self._coerce_float(
            market_snapshot.get("risk_reward_ratio") or analysis.get("risk_reward_ratio")
        )
        if risk_reward_ratio is None and model_forecast is not None:
            risk_reward_ratio = self._coerce_float(model_forecast.get("risk_reward_ratio"))

        score_breakdown = self.score_candidate_breakdown(
            {
                "type": signal_type,
                "confidence": confidence,
                "probability": probability,
                "risk_reward_ratio": risk_reward_ratio,
                "analysis": analysis,
            }
        )
        analysis["score_breakdown"] = dict(score_breakdown)
        analysis["score_breakdown"].setdefault(
            "rules_score",
            analysis["score_breakdown"].get("rules_clamped_total"),
        )
        analysis.setdefault(
            "calibration_version",
            strategy.get("calibration_version") or score_breakdown.get("calibration_version"),
        )
        analysis["expert_signals"] = self._build_expert_signals_payload(
            analysis=analysis,
            alert_decision=analysis.get("alert_decision"),
        )

        base_score = self._coerce_float(market_snapshot.get("score"))
        if base_score is None:
            base_score = float(score_breakdown["clamped_total"])

        exit_levels = self.exit_level_calculator.calculate(
            signal_type=signal_type,
            entry_price=price,
            market_snapshot=market_snapshot,
            analysis=analysis,
            market_regime=strategy["market_regime"],
            risk_reward_ratio=risk_reward_ratio,
        )
        analysis["exit_levels"] = exit_levels

        adjusted_score = self._adjust_score_with_selection(base_score, strategy)
        analysis["score_breakdown"]["selected_score"] = adjusted_score

        candidate_payload = {
            "symbol": symbol.strip().upper(),
            "type": signal_type,
            "score": adjusted_score,
            "price": price,
            "reasons": reasons,
            "analysis": analysis,
            "confidence": confidence,
            "probability": probability,
            "stop_loss": exit_levels.get("stop_loss"),
            "take_profit_1": exit_levels.get("take_profit_1"),
            "take_profit_2": exit_levels.get("take_profit_2"),
            "take_profit_3": exit_levels.get("take_profit_3"),
            "risk_reward_ratio": risk_reward_ratio,
            "strategy_window": strategy["strategy_window"],
            "market_regime": strategy["market_regime"],
        }

        if SignalCandidateModel is None:
            return candidate_payload
        return SignalCandidateModel(**candidate_payload)

    def _adjust_score_with_selection(self, base_score: float, strategy: dict[str, Any]) -> int:
        combined_score = self._coerce_float(strategy.get("combined_score")) or 0.0
        selection_adjustment = max(-12.0, min(12.0, (combined_score - 20.0) * 0.55))
        alert_decision = strategy.get("alert_decision")
        if isinstance(alert_decision, dict) and not alert_decision.get("publish_allowed", True):
            selection_adjustment -= 6.0
        return int(max(0, min(100, round(base_score + selection_adjustment))))

    @staticmethod
    def _extract_signal_type(market_snapshot: dict[str, Any]) -> str | None:
        raw_value = (
            market_snapshot.get("signal_type")
            or market_snapshot.get("direction")
            or market_snapshot.get("action")
        )
        if raw_value is None:
            return None
        normalized = str(raw_value).strip().lower().replace("-", "_")
        if normalized in {"buy", "sell", "split_buy", "split_sell"}:
            return normalized
        return None

    def _collect_reasons(self, raw_reasons: Any, strategy: str) -> list[str]:
        reasons = []
        if isinstance(raw_reasons, str) and raw_reasons.strip():
            reasons.append(raw_reasons.strip())
        elif isinstance(raw_reasons, Iterable):
            for value in raw_reasons:
                text = str(value).strip()
                if text:
                    reasons.append(text)

        if not reasons:
            reasons.append(f"{strategy.replace('_', ' ')} setup detected")
        return reasons[:8]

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

    @staticmethod
    def _extract_model_forecast(analysis: dict[str, Any]) -> dict[str, Any] | None:
        model_forecast = analysis.get("model_forecast") if isinstance(analysis, dict) else None
        return dict(model_forecast) if isinstance(model_forecast, dict) else None

    @classmethod
    def _forecast_alignment_bonus(
        cls,
        signal_type: Any,
        model_forecast: dict[str, Any] | None,
    ) -> float:
        if not isinstance(model_forecast, dict):
            return 0.0

        signal_direction = cls._normalize_trade_direction(signal_type)
        forecast_direction = cls._normalize_trade_direction(model_forecast.get("direction"))
        forecast_return_pct = cls._normalize_return_percent(
            model_forecast.get("predicted_return_pct")
        )
        if forecast_direction is None and forecast_return_pct is not None:
            if forecast_return_pct > 0:
                forecast_direction = "buy"
            elif forecast_return_pct < 0:
                forecast_direction = "sell"

        if signal_direction is None or forecast_direction is None:
            return 0.0

        strength_candidates: list[float] = []
        forecast_confidence = cls._normalize_percentage(model_forecast.get("confidence"))
        if forecast_confidence is not None:
            strength_candidates.append(forecast_confidence / 100.0)

        forecast_probability = cls._normalize_fraction(model_forecast.get("probability"))
        if forecast_probability is not None:
            strength_candidates.append(min(abs(forecast_probability - 0.5) * 2.0, 1.0))

        if forecast_return_pct is not None:
            strength_candidates.append(min(abs(forecast_return_pct) / 5.0, 1.0))

        strength = max(strength_candidates or [0.0])
        magnitude = min(6.0, strength * 6.0)
        if magnitude < 0.75:
            return 0.0
        return magnitude if signal_direction == forecast_direction else -magnitude

    @classmethod
    def _normalize_trade_direction(cls, value: Any) -> str | None:
        normalized = str(value or "").strip().lower().replace("-", "_")
        if normalized in {"buy", "split_buy", "up", "bullish", "long"}:
            return "buy"
        if normalized in {"sell", "split_sell", "down", "bearish", "short"}:
            return "sell"
        return None

    @classmethod
    def _normalize_return_percent(cls, value: Any) -> float | None:
        normalized = cls._coerce_float(value)
        if normalized is None:
            return None
        if -1.0 <= normalized <= 1.0:
            normalized *= 100.0
        return normalized

    @classmethod
    def _build_expert_signals_payload(
        cls,
        *,
        analysis: dict[str, Any],
        alert_decision: Any,
    ) -> dict[str, Any]:
        payload = analysis.get("expert_signals") if isinstance(analysis.get("expert_signals"), dict) else {}
        expert_signals = cls._normalize_expert_signals_payload(payload)
        model_forecast = cls._extract_model_forecast(analysis)
        if model_forecast is not None:
            expert_signals["model_forecast"] = model_forecast
        if isinstance(analysis.get("kronos_signal"), dict):
            expert_signals["kronos_signal"] = dict(analysis["kronos_signal"])
        if isinstance(analysis.get("fingpt_signal"), dict):
            expert_signals["fingpt_signal"] = dict(analysis["fingpt_signal"])
        if isinstance(analysis.get("factor_snapshot"), dict):
            expert_signals["factor_snapshot"] = dict(analysis["factor_snapshot"])
        if isinstance(analysis.get("tradingagents_review"), dict):
            expert_signals["tradingagents_review"] = dict(analysis["tradingagents_review"])
        if isinstance(alert_decision, dict):
            normalized_alert_decision = dict(alert_decision)
            expert_signals["alert_decision"] = normalized_alert_decision
            expert_signals["meta_gate"] = dict(
                expert_signals.get("meta_gate")
                if isinstance(expert_signals.get("meta_gate"), dict)
                else normalized_alert_decision
            )
        expert_signals.setdefault("version", "v1")
        return expert_signals

    @staticmethod
    def _normalize_expert_signals_payload(value: Any) -> dict[str, Any]:
        if not isinstance(value, dict):
            return {"version": "v1"}

        normalized = dict(value)
        if "kronos" in normalized and "kronos_signal" not in normalized:
            normalized["kronos_signal"] = normalized.pop("kronos")
        if "fingpt" in normalized and "fingpt_signal" not in normalized:
            normalized["fingpt_signal"] = normalized.pop("fingpt")
        normalized.setdefault("version", "v1")
        return normalized

    def _build_position_sizing_payload(
        self,
        *,
        alert_decision: dict[str, Any],
        market_regime: str,
    ) -> dict[str, Any]:
        decision_level = str(alert_decision.get("decision_level") or "").strip().upper() or "L5"
        suggested_fraction = self.position_sizer.suggest(decision_level)
        return {
            "method": "fixed_tier",
            "decision_level": decision_level,
            "suggested_fraction": round(suggested_fraction, 4),
            "market_regime": market_regime,
            "portfolio_limits": self.position_sizer.limits(),
        }

    @classmethod
    def _normalize_percentage(cls, value: Any) -> float | None:
        normalized = cls._coerce_float(value)
        if normalized is None:
            return None
        if normalized <= 1:
            normalized *= 100
        return max(0.0, min(100.0, normalized))

    @classmethod
    def _normalize_fraction(cls, value: Any) -> float | None:
        normalized = cls._coerce_float(value)
        if normalized is None:
            return None
        if normalized > 1:
            normalized /= 100
        return max(0.0, min(1.0, normalized))

    @classmethod
    def _percentage_to_points(cls, value: Any, *, scale: float) -> float:
        normalized = cls._normalize_percentage(value)
        if normalized is None:
            return 0.0
        return normalized * scale

    @classmethod
    def _fraction_to_points(cls, value: Any, *, scale: float) -> float:
        normalized = cls._normalize_fraction(value)
        if normalized is None:
            return 0.0
        return normalized * scale
