import unittest
from types import SimpleNamespace

from domains.analytics.backtest.service import BacktestService
from run_live_strategy_goal_benchmark import (
    aggregate_trade_metrics,
    apply_forecast_signal_to_snapshot,
    build_forecast_comparison_report,
    build_forecast_enricher,
    build_variant_metrics,
    build_goal_evaluation,
    calculate_relative_uplift_percent,
    enrich_snapshot_with_forecast,
    evaluate_selection_outcome,
    normalize_benchmark_model_forecast,
    resolve_baseline_strategy,
    resolve_concrete_strategy,
)


class LiveStrategyGoalBenchmarkTest(unittest.TestCase):
    @staticmethod
    def _build_trend_bars(count: int = 120) -> list[dict[str, float]]:
        bars: list[dict[str, float]] = []
        price = 100.0
        for index in range(count):
            drift = 0.4 + ((index % 5) * 0.03)
            open_price = price - 0.12
            close_price = price + drift
            bars.append(
                {
                    "open": round(open_price, 6),
                    "high": round(close_price + 0.21, 6),
                    "low": round(open_price - 0.18, 6),
                    "close": round(close_price, 6),
                    "volume": float(1_000_000 + (index * 1_000)),
                }
            )
            price = close_price
        return bars

    def test_resolve_concrete_strategy_maps_live_categories(self):
        self.assertEqual(resolve_concrete_strategy("trend_continuation"), "trend_following")
        self.assertEqual(resolve_concrete_strategy("volatility_breakout"), "breakout")
        self.assertEqual(resolve_concrete_strategy("range_rotation"), "rsi_reversion")

    def test_build_forecast_enricher_supports_sequence_projection(self):
        args = SimpleNamespace(
            forecast_source="sequence_projection",
            forecast_lookback_bars=120,
            forecast_horizon_bars=5,
            forecast_min_history_bars=60,
        )

        enricher = build_forecast_enricher(args)

        self.assertIsNotNone(enricher)

    def test_enrich_snapshot_with_forecast_merges_model_forecast(self):
        snapshot = {
            "direction": "buy",
            "price": 125.0,
            "analysis": {"trend_confirmed": True},
            "reasons": ["Momentum expansion"],
        }
        args = SimpleNamespace(
            forecast_source="sequence_projection",
            forecast_lookback_bars=120,
            forecast_horizon_bars=5,
            forecast_min_history_bars=60,
        )

        enriched_snapshot, model_forecast = enrich_snapshot_with_forecast(
            symbol="AAPL",
            snapshot=snapshot,
            training_bars=self._build_trend_bars(),
            forecast_enricher=build_forecast_enricher(args),
        )

        self.assertIsNotNone(model_forecast)
        self.assertIn("model_forecast", enriched_snapshot["analysis"])
        self.assertIn(enriched_snapshot["analysis"]["model_forecast"]["direction"], {"buy", "sell"})

    def test_apply_forecast_signal_to_snapshot_promotes_trend_when_aligned(self):
        snapshot = {
            "direction": "buy",
            "confidence": 62,
            "probability": 0.58,
            "momentum_score": 0.41,
            "trend_strength": 0.36,
            "volatility_score": 0.22,
            "analysis": {
                "setup_quality": 61,
                "forecast_trend_alignment": True,
            },
        }

        adjusted = apply_forecast_signal_to_snapshot(
            snapshot,
            {
                "direction": "buy",
                "confidence": 84,
                "probability": 0.76,
                "predicted_return_pct": 3.8,
            },
        )

        self.assertGreater(adjusted["confidence"], 62)
        self.assertGreater(adjusted["momentum_score"], 0.41)
        self.assertEqual(adjusted["market_regime"], "trend")
        self.assertTrue(adjusted["analysis"]["trend_confirmed"])

    def test_apply_forecast_signal_to_snapshot_marks_reversal_when_diverging(self):
        snapshot = {
            "direction": "buy",
            "confidence": 78,
            "probability": 0.72,
            "momentum_score": 0.83,
            "trend_strength": 0.79,
            "volatility_score": 0.24,
            "dislocation_pct": 0.012,
            "analysis": {
                "setup_quality": 67,
                "forecast_trend_alignment": False,
                "trend_confirmed": True,
            },
        }

        adjusted = apply_forecast_signal_to_snapshot(
            snapshot,
            {
                "direction": "sell",
                "confidence": 86,
                "probability": 0.79,
                "predicted_return_pct": -4.4,
            },
        )

        self.assertLess(adjusted["confidence"], 78)
        self.assertLess(adjusted["momentum_score"], 0.83)
        self.assertGreaterEqual(adjusted["dislocation_pct"], 0.044)
        self.assertEqual(adjusted["market_regime"], "range")
        self.assertTrue(adjusted["analysis"]["reversal_confirmed"])
        self.assertFalse(adjusted["analysis"]["trend_confirmed"])

    def test_normalize_benchmark_model_forecast_reconciles_direction_with_return_sign(self):
        normalized = normalize_benchmark_model_forecast(
            {
                "direction": "buy",
                "predicted_return_pct": -6.2,
                "confidence": 68,
            }
        )

        self.assertIsNotNone(normalized)
        assert normalized is not None
        self.assertEqual(normalized["direction"], "sell")
        self.assertEqual(normalized["predicted_return_pct"], -6.2)

    def test_apply_forecast_signal_to_snapshot_recomputes_stale_alignment(self):
        snapshot = {
            "direction": "buy",
            "confidence": 76,
            "probability": 0.71,
            "momentum_score": 0.82,
            "trend_strength": 0.78,
            "volatility_score": 0.2,
            "dislocation_pct": 0.018,
            "analysis": {
                "setup_quality": 69,
                "forecast_trend_alignment": True,
                "trend_confirmed": True,
            },
        }

        adjusted = apply_forecast_signal_to_snapshot(
            snapshot,
            {
                "direction": "sell",
                "confidence": 81,
                "probability": 0.73,
                "predicted_return_pct": -5.1,
            },
        )

        self.assertFalse(adjusted["analysis"]["forecast_trend_alignment"])
        self.assertEqual(adjusted["market_regime"], "range")
        self.assertTrue(adjusted["analysis"]["reversal_confirmed"])
        self.assertFalse(adjusted["analysis"]["trend_confirmed"])

    def test_evaluate_selection_outcome_marks_suppressed_paths(self):
        outcome = evaluate_selection_outcome(
            service=BacktestService(),
            symbol="AAPL",
            timeframe="1d",
            test_bars=self._build_trend_bars(30),
            window_days=30,
            selection={
                "strategy": "trend_continuation",
                "source_strategy": "trend_following",
                "alert_decision": {
                    "publish_allowed": False,
                    "suppressed_reasons": ["combined-score-below-threshold"],
                },
            },
        )

        self.assertEqual(outcome["status"], "suppressed")
        self.assertEqual(outcome["suppressed_record"]["suppressed_reasons"], ["combined-score-below-threshold"])

    def test_build_variant_metrics_and_forecast_comparison_report(self):
        ranking_only_metrics = build_variant_metrics(
            results=[
                {
                    "trades": [{"return_percent": 2.0}],
                    "metrics": {"total_return_percent": 3.4},
                }
            ],
            published_symbols=["AAPL"],
            suppressed_records=[],
        )
        forecast_metrics = build_variant_metrics(
            results=[
                {
                    "trades": [{"return_percent": 3.0}, {"return_percent": -1.0}],
                    "metrics": {"total_return_percent": 4.2},
                }
            ],
            published_symbols=["AAPL", "MSFT"],
            suppressed_records=[{"symbol": "NVDA"}],
        )

        report = build_forecast_comparison_report(
            ranking_only_metrics=ranking_only_metrics,
            forecast_metrics=forecast_metrics,
            forecast_records=[
                {
                    "symbol": "AAPL",
                    "predicted_return_pct": 4.2,
                    "confidence": 78.0,
                    "trend_alignment": True,
                },
                {
                    "symbol": "MSFT",
                    "predicted_return_pct": -1.2,
                    "confidence": 64.0,
                    "trend_alignment": False,
                },
            ],
            selection_change_records=[
                {"symbol": "MSFT", "publish_decision_changed": True},
            ],
        )

        self.assertEqual(report["aligned_symbol_count"], 1)
        self.assertEqual(report["diverged_symbol_count"], 1)
        self.assertEqual(report["selection_change_count"], 1)
        self.assertEqual(report["publish_decision_change_count"], 1)
        self.assertEqual(report["avg_predicted_return_pct"], 1.5)

    def test_resolve_baseline_strategy_supports_rsi_proxy_and_legacy_heuristic(self):
        self.assertEqual(resolve_baseline_strategy("rsi_proxy", {}), "rsi_reversion")
        self.assertEqual(
            resolve_baseline_strategy(
                "",
                {"dislocation_pct": 0.0, "momentum_score": 0.8, "volatility_score": 0.1},
            ),
            "trend_following",
        )
        self.assertEqual(
            resolve_baseline_strategy(
                "legacy_heuristic",
                {"dislocation_pct": 0.01, "momentum_score": 0.72, "volatility_score": 0.2},
            ),
            "trend_following",
        )
        self.assertEqual(
            resolve_baseline_strategy(
                "legacy_heuristic",
                {"dislocation_pct": 0.0, "momentum_score": 0.1, "volatility_score": 0.1},
            ),
            "rsi_reversion",
        )

    def test_aggregate_trade_metrics_calculates_trade_weighted_win_rate(self):
        metrics = aggregate_trade_metrics(
            [
                {
                    "trades": [
                        {"return_percent": 4.2},
                        {"return_percent": -1.1},
                    ],
                    "metrics": {"total_return_percent": 8.5},
                },
                {
                    "trades": [
                        {"return_percent": 2.0},
                    ],
                    "metrics": {"total_return_percent": 5.0},
                },
            ]
        )

        self.assertEqual(metrics["symbol_count"], 2)
        self.assertEqual(metrics["trade_count"], 3)
        self.assertEqual(metrics["winning_trades"], 2)
        self.assertEqual(metrics["win_rate"], 66.6667)
        self.assertEqual(metrics["mean_total_return_percent"], 6.75)

    def test_build_goal_evaluation_marks_target_as_met(self):
        goal = build_goal_evaluation(
            new_win_rate=65.5814,
            baseline_win_rate=54.6875,
            target_new_win_rate=65.58,
            target_absolute_uplift=10.89,
            target_relative_uplift=19.92,
        )

        self.assertTrue(goal["met"])
        self.assertTrue(goal["checks"]["new_win_rate"]["passed"])
        self.assertTrue(goal["checks"]["absolute_uplift_pp"]["passed"])
        self.assertTrue(goal["checks"]["relative_uplift_percent"]["passed"])

    def test_zero_baseline_win_rate_is_treated_as_unbounded_relative_uplift(self):
        self.assertIsNone(
            calculate_relative_uplift_percent(new_win_rate=100.0, baseline_win_rate=0.0)
        )

        goal = build_goal_evaluation(
            new_win_rate=100.0,
            baseline_win_rate=0.0,
            target_new_win_rate=65.58,
            target_absolute_uplift=10.89,
            target_relative_uplift=19.92,
        )

        self.assertTrue(goal["met"])
        self.assertIsNone(goal["checks"]["relative_uplift_percent"]["actual"])
        self.assertEqual(
            goal["checks"]["relative_uplift_percent"]["basis"],
            "baseline_win_rate_zero",
        )
        self.assertTrue(goal["checks"]["relative_uplift_percent"]["passed"])


if __name__ == "__main__":
    unittest.main()