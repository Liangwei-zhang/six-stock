import unittest

from domains.signals.live_strategy_engine import LiveStrategyEngine


def _as_dict(candidate):
    if hasattr(candidate, "model_dump"):
        return candidate.model_dump()
    return dict(candidate)


class LiveStrategyEngineTest(unittest.TestCase):
    def test_select_strategy_prefers_mean_reversion_on_large_dislocation(self) -> None:
        engine = LiveStrategyEngine()

        strategy = engine.select_strategy(
            "AAPL",
            {
                "dislocation_pct": 0.045,
                "timeframe": "30m",
                "market_regime": "range",
            },
        )

        self.assertEqual(strategy["strategy"], "mean_reversion")
        self.assertEqual(strategy["strategy_window"], "30m")

    def test_select_strategy_uses_rankings_with_regime_bias_and_setup_fit(self) -> None:
        engine = LiveStrategyEngine()

        strategy = engine.select_strategy(
            "AAPL",
            {
                "timeframe": "1d",
                "market_regime": "trend",
                "momentum_score": 0.85,
                "trend_strength": 0.78,
                "volatility_score": 0.22,
                "confidence": 82,
                "probability": 0.76,
                "analysis": {
                    "volume_confirmed": True,
                    "trend_confirmed": True,
                    "setup_quality": 84,
                },
                "strategy_rankings": [
                    {
                        "strategy_name": "mean_reversion",
                        "rank": 1,
                        "score": 30.0,
                        "degradation": 2.0,
                        "symbols_covered": 220,
                        "evidence": {"stable": True, "best_window_days": 90, "windows": {"90": {}}},
                    },
                    {
                        "strategy_name": "trend_following",
                        "rank": 2,
                        "score": 28.0,
                        "degradation": 1.0,
                        "symbols_covered": 220,
                        "evidence": {"stable": True, "best_window_days": 90, "windows": {"90": {}}},
                    },
                ],
            },
        )

        self.assertEqual(strategy["strategy"], "trend_continuation")
        self.assertEqual(strategy["source"], "ranking")
        self.assertTrue(strategy["alert_decision"]["publish_allowed"])
        self.assertGreater(strategy["combined_score"], strategy["ranking_score"])

    def test_build_signal_candidate_scores_and_normalizes_payload(self) -> None:
        engine = LiveStrategyEngine()

        candidate = engine.build_signal_candidate(
            " aapl ",
            {
                "direction": "BUY",
                "price": 182.4,
                "confidence": 84,
                "probability": 0.78,
                "risk_reward_ratio": 2.4,
                "momentum_score": 0.81,
                "trend_strength": 0.74,
                "analysis": {
                    "volume_confirmed": True,
                    "trend_confirmed": True,
                    "setup_quality": 86,
                },
                "reasons": ["Breakout above weekly range"],
            },
        )

        payload = _as_dict(candidate)
        self.assertEqual(payload["symbol"], "AAPL")
        self.assertEqual(payload["type"], "buy")
        self.assertGreaterEqual(payload["score"], 80)
        self.assertEqual(payload["analysis"]["strategy"], "trend_continuation")
        self.assertEqual(payload["analysis"]["market_regime"], "trend")
        self.assertEqual(payload["analysis"]["market_regime_detail"], "trend_up")
        self.assertEqual(payload["analysis"]["strategy_selection"]["calibration_version"], "signals-v2-default")
        self.assertIn("score_breakdown", payload["analysis"])
        self.assertEqual(
            payload["analysis"]["score_breakdown"]["selected_score"],
            payload["score"],
        )
        self.assertEqual(payload["analysis"]["expert_signals"]["version"], "v1")
        self.assertEqual(
            payload["analysis"]["expert_signals"]["meta_gate"]["decision_level"],
            payload["analysis"]["alert_decision"]["decision_level"],
        )
        self.assertEqual(payload["analysis"]["position_sizing"]["method"], "fixed_tier")
        self.assertEqual(
            payload["analysis"]["position_sizing"]["decision_level"],
            payload["analysis"]["alert_decision"]["decision_level"],
        )
        self.assertEqual(payload["analysis"]["position_sizing"]["suggested_fraction"], 0.03)
        self.assertIn("exit_levels", payload["analysis"])
        self.assertEqual(payload["analysis"]["exit_levels"]["source"], "unavailable")

    def test_build_signal_candidate_keeps_suppressed_alert_decision_metadata(self) -> None:
        engine = LiveStrategyEngine()

        candidate = engine.build_signal_candidate(
            "AAPL",
            {
                "direction": "buy",
                "price": 100.0,
                "timeframe": "1d",
                "market_regime": "trend",
                "confidence": 40,
                "probability": 0.4,
                "analysis": {"setup_quality": 45},
                "strategy_rankings": [
                    {
                        "strategy_name": "mean_reversion",
                        "rank": 1,
                        "score": 4.0,
                        "degradation": 14.0,
                        "symbols_covered": 12,
                        "evidence": {"stable": False, "best_window_days": 30, "windows": {"30": {}}},
                    }
                ],
            },
        )

        payload = _as_dict(candidate)
        self.assertFalse(payload["analysis"]["alert_decision"]["publish_allowed"])
        self.assertIn(
            "signal-confidence-weak",
            payload["analysis"]["alert_decision"]["suppressed_reasons"],
        )
        self.assertEqual(payload["analysis"]["alert_decision"]["decision_level"], "L5")

    def test_build_signal_candidate_computes_server_default_exit_levels_when_atr_is_present(self) -> None:
        engine = LiveStrategyEngine()

        candidate = engine.build_signal_candidate(
            "AAPL",
            {
                "direction": "buy",
                "price": 100.0,
                "momentum_score": 0.72,
                "trend_strength": 0.7,
                "volatility_score": 0.31,
                "risk_reward_ratio": 2.5,
                "analysis": {
                    "atr_value": 4.0,
                    "atr_multiplier": 2.0,
                    "trend_confirmed": True,
                    "setup_quality": 80,
                },
            },
        )

        payload = _as_dict(candidate)
        self.assertEqual(payload["analysis"]["exit_levels"]["source"], "server_default")
        self.assertEqual(
            payload["analysis"]["exit_levels"]["atr_multiplier_source"],
            "client",
        )
        self.assertEqual(payload["analysis"]["exit_levels"]["atr_multiplier_key"], "trend")
        self.assertEqual(payload["stop_loss"], 92.0)
        self.assertEqual(payload["take_profit_1"], 106.0)
        self.assertEqual(payload["take_profit_2"], 110.0)
        self.assertEqual(payload["take_profit_3"], 120.0)

    def test_build_signal_candidate_uses_snapshot_atr_and_preserves_regime_duration(self) -> None:
        engine = LiveStrategyEngine()

        candidate = engine.build_signal_candidate(
            "AAPL",
            {
                "direction": "buy",
                "price": 100.0,
                "timeframe": "1d",
                "market_regime_detail": "trend_strong_up",
                "momentum_score": 0.88,
                "trend_strength": 0.9,
                "probability": 0.8,
                "confidence": 87,
                "analysis": {
                    "atr_value": 4.0,
                    "regime_duration_bars": 11,
                    "trend_confirmed": True,
                    "setup_quality": 84,
                    "calibration_snapshot": {
                        "version": "signals-v2-review-20260412",
                        "atr_multipliers": {"trend_strong_up": 2.75},
                    },
                },
            },
        )

        payload = _as_dict(candidate)
        self.assertEqual(payload["analysis"]["market_regime"], "trend")
        self.assertEqual(payload["analysis"]["market_regime_detail"], "trend_strong_up")
        self.assertEqual(payload["analysis"]["regime_duration_bars"], 11)
        self.assertEqual(
            payload["analysis"]["strategy_selection"]["regime_duration_bars"],
            11,
        )
        self.assertEqual(payload["analysis"]["exit_levels"]["atr_multiplier"], 2.75)
        self.assertEqual(
            payload["analysis"]["exit_levels"]["atr_multiplier_source"],
            "calibration_snapshot",
        )
        self.assertEqual(payload["analysis"]["exit_levels"]["atr_multiplier_key"], "trend_strong_up")
        self.assertEqual(payload["stop_loss"], 89.0)

    def test_score_candidate_breakdown_exposes_factor_breakout(self) -> None:
        engine = LiveStrategyEngine()

        breakdown = engine.score_candidate_breakdown(
            {
                "type": "buy",
                "confidence": 84,
                "probability": 0.78,
                "risk_reward_ratio": 2.4,
                "analysis": {
                    "volume_confirmed": True,
                    "trend_confirmed": True,
                    "setup_quality": 86,
                },
            }
        )

        self.assertEqual(breakdown["calibration_version"], "signals-v2-default")
        self.assertGreater(breakdown["confidence_points"], 0)
        self.assertGreater(breakdown["probability_points"], 0)
        self.assertEqual(breakdown["clamped_total"], engine.score_candidate(
            {
                "type": "buy",
                "confidence": 84,
                "probability": 0.78,
                "risk_reward_ratio": 2.4,
                "analysis": {
                    "volume_confirmed": True,
                    "trend_confirmed": True,
                    "setup_quality": 86,
                },
            }
        ))

    def test_score_candidate_breakdown_applies_model_forecast_alignment_bonus(self) -> None:
        engine = LiveStrategyEngine()

        aligned = engine.score_candidate_breakdown(
            {
                "type": "buy",
                "confidence": 70,
                "probability": 0.66,
                "analysis": {
                    "model_forecast": {
                        "source": "sequence_projection",
                        "direction": "buy",
                        "confidence": 82,
                        "probability": 0.74,
                        "predicted_return_pct": 3.6,
                    }
                },
            }
        )
        misaligned = engine.score_candidate_breakdown(
            {
                "type": "buy",
                "confidence": 70,
                "probability": 0.66,
                "analysis": {
                    "model_forecast": {
                        "source": "sequence_projection",
                        "direction": "sell",
                        "confidence": 82,
                        "probability": 0.74,
                        "predicted_return_pct": -3.6,
                    }
                },
            }
        )

        self.assertGreater(aligned["forecast_alignment_bonus"], 0)
        self.assertLess(misaligned["forecast_alignment_bonus"], 0)
        self.assertGreater(aligned["raw_total"], misaligned["raw_total"])

    def test_build_signal_candidate_can_fall_back_to_model_forecast_metrics(self) -> None:
        engine = LiveStrategyEngine()

        candidate = engine.build_signal_candidate(
            "AAPL",
            {
                "direction": "buy",
                "price": 100.0,
                "analysis": {
                    "model_forecast": {
                        "source": "sequence_projection",
                        "direction": "buy",
                        "confidence": 77,
                        "probability": 0.71,
                        "risk_reward_ratio": 1.9,
                    }
                },
            },
        )

        payload = _as_dict(candidate)
        self.assertEqual(payload["confidence"], 77.0)
        self.assertEqual(payload["probability"], 0.71)
        self.assertEqual(payload["risk_reward_ratio"], 1.9)
        self.assertEqual(
            payload["analysis"]["expert_signals"]["model_forecast"]["direction"],
            "buy",
        )

    def test_build_signal_candidate_exposes_rules_score_separately_from_forecast_bonus(self) -> None:
        engine = LiveStrategyEngine()

        candidate = engine.build_signal_candidate(
            "AAPL",
            {
                "direction": "buy",
                "price": 100.0,
                "confidence": 70,
                "probability": 0.66,
                "analysis": {
                    "model_forecast": {
                        "source": "sequence_projection",
                        "direction": "buy",
                        "confidence": 82,
                        "probability": 0.74,
                        "predicted_return_pct": 3.6,
                    }
                },
            },
        )

        payload = _as_dict(candidate)
        score_breakdown = payload["analysis"]["score_breakdown"]
        self.assertEqual(score_breakdown["rules_score"], score_breakdown["rules_clamped_total"])
        self.assertGreater(score_breakdown["clamped_total"], score_breakdown["rules_score"])

    def test_select_strategy_suppresses_weak_breakout_candidates(self) -> None:
        engine = LiveStrategyEngine()

        strategy = engine.select_strategy(
            "AAPL",
            {
                "timeframe": "1d",
                "market_regime": "volatile",
                "momentum_score": 0.52,
                "trend_strength": 0.34,
                "volatility_score": 1.0,
                "confidence": 50,
                "probability": 0.5,
                "analysis": {
                    "trend_confirmed": True,
                    "volume_confirmed": False,
                    "setup_quality": 52,
                },
                "strategy_rankings": [
                    {
                        "strategy_name": "breakout",
                        "rank": 1,
                        "score": 10.0,
                        "degradation": 1.0,
                        "symbols_covered": 220,
                        "evidence": {"stable": True, "best_window_days": 90, "windows": {"90": {}}},
                    }
                ],
            },
        )

        self.assertEqual(strategy["strategy"], "volatility_breakout")
        self.assertFalse(strategy["alert_decision"]["publish_allowed"])
        self.assertIn(
            "breakout-confidence-weak",
            strategy["alert_decision"]["suppressed_reasons"],
        )

    def test_select_strategy_suppresses_benchmark_only_source_strategies(self) -> None:
        engine = LiveStrategyEngine()

        strategy = engine.select_strategy(
            "AAPL",
            {
                "timeframe": "1d",
                "market_regime": "trend",
                "momentum_score": 0.85,
                "trend_strength": 0.9,
                "volatility_score": 0.35,
                "confidence": 80,
                "probability": 0.72,
                "analysis": {
                    "trend_confirmed": True,
                    "volume_confirmed": True,
                    "setup_quality": 88,
                },
                "strategy_rankings": [
                    {
                        "strategy_name": "buy_and_hold",
                        "rank": 1,
                        "score": 14.0,
                        "degradation": 0.5,
                        "symbols_covered": 220,
                        "evidence": {"stable": True, "best_window_days": 90, "windows": {"90": {}}},
                    }
                ],
            },
        )

        self.assertEqual(strategy["source_strategy"], "buy_and_hold")
        self.assertFalse(strategy["alert_decision"]["publish_allowed"])
        self.assertIn(
            "benchmark-only-strategy",
            strategy["alert_decision"]["suppressed_reasons"],
        )

    def test_select_strategy_records_low_combined_score_without_suppressing(self) -> None:
        engine = LiveStrategyEngine()

        strategy = engine.select_strategy(
            "AAPL",
            {
                "timeframe": "1d",
                "market_regime": "trend",
                "momentum_score": 0.2,
                "trend_strength": 0.1,
                "confidence": 63,
                "probability": 0.6,
                "analysis": {
                    "setup_quality": 70,
                },
                "strategy_rankings": [
                    {
                        "strategy_name": "mean_reversion",
                        "rank": 5,
                        "score": 0.0,
                        "degradation": 0.0,
                        "symbols_covered": 10,
                        "evidence": {"stable": False, "best_window_days": 30, "windows": {"30": {}}},
                    }
                ],
            },
        )

        self.assertEqual(strategy["alert_decision"]["decision_level"], "L3")
        self.assertTrue(strategy["alert_decision"]["persist_allowed"])
        self.assertFalse(strategy["alert_decision"]["publish_allowed"])
        self.assertEqual(strategy["alert_decision"]["suppressed_reasons"], [])
        self.assertIn(
            "combined-score-below-publish-threshold",
            strategy["alert_decision"]["deferred_reasons"],
        )

    def test_build_signal_candidate_returns_none_without_price_or_direction(self) -> None:
        engine = LiveStrategyEngine()

        self.assertIsNone(engine.build_signal_candidate("AAPL", {"price": 100}))
        self.assertIsNone(engine.build_signal_candidate("AAPL", {"direction": "buy"}))


if __name__ == "__main__":
    unittest.main()
