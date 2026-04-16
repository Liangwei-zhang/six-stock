import unittest

from domains.signals.meta_gate import MetaGate


class MetaGateTest(unittest.TestCase):
    def test_evaluate_returns_l2_publishable_signal(self) -> None:
        gate = MetaGate()

        decision = gate.evaluate(
            strategy="trend_continuation",
            source_strategy="trend_following",
            combined_score=22.5,
            ranking_score=18.0,
            signal_fit_score=8.2,
            regime_bias=3.0,
            degradation_penalty=1.0,
            current_signal_score=66.0,
            analysis={"trend_confirmed": True, "setup_quality": 78},
            benchmark_only_source_strategies={"buy_and_hold"},
        )

        self.assertEqual(decision["decision_level"], "L2")
        self.assertTrue(decision["persist_allowed"])
        self.assertTrue(decision["publish_allowed"])
        self.assertFalse(decision["escalate_allowed"])
        self.assertEqual(decision["suppressed_reasons"], [])
        self.assertEqual(decision["available_sources"], ["rules"])
        self.assertEqual(decision["weights_used"]["rules"], 1.0)

    def test_evaluate_returns_l3_when_only_publish_threshold_fails(self) -> None:
        gate = MetaGate()

        decision = gate.evaluate(
            strategy="mean_reversion",
            source_strategy="mean_reversion",
            combined_score=14.5,
            ranking_score=2.0,
            signal_fit_score=7.8,
            regime_bias=-3.0,
            degradation_penalty=0.0,
            current_signal_score=57.0,
            analysis={"setup_quality": 70},
        )

        self.assertEqual(decision["decision_level"], "L3")
        self.assertTrue(decision["persist_allowed"])
        self.assertFalse(decision["publish_allowed"])
        self.assertIn(
            "combined-score-below-publish-threshold",
            decision["deferred_reasons"],
        )

    def test_evaluate_clamps_gate_adjustment_delta(self) -> None:
        gate = MetaGate()

        decision = gate.evaluate(
            strategy="trend_continuation",
            source_strategy="trend_following",
            combined_score=20.0,
            ranking_score=18.0,
            signal_fit_score=8.2,
            regime_bias=3.0,
            degradation_penalty=1.0,
            current_signal_score=66.0,
            analysis={"setup_quality": 78},
            gate_adjustment={"score_delta": 999},
        )

        self.assertEqual(decision["score_components"]["gate_adjustment_delta"], 15.0)
        self.assertEqual(decision["composite_score"], 80.4)

    def test_evaluate_returns_l4_when_expert_sources_disagree(self) -> None:
        gate = MetaGate()

        decision = gate.evaluate(
            strategy="trend_continuation",
            source_strategy="trend_following",
            combined_score=23.0,
            ranking_score=18.0,
            signal_fit_score=8.2,
            regime_bias=3.0,
            degradation_penalty=1.0,
            current_signal_score=70.0,
            kronos_signal={"direction": "buy", "confidence": 0.92, "predicted_return_pct": 3.5},
            fingpt_signal={"sentiment": "negative", "confidence": 65.0, "headline_count": 12},
            analysis={"trend_confirmed": True, "setup_quality": 82},
        )

        self.assertEqual(decision["decision_level"], "L4")
        self.assertTrue(decision["persist_allowed"])
        self.assertFalse(decision["publish_allowed"])
        self.assertTrue(decision["escalate_allowed"])
        self.assertIn("expert-source-disagreement", decision["deferred_reasons"])
        self.assertGreater(decision["disagreement_score"], 30.0)

    def test_evaluate_applies_calibrated_expert_signal_weights(self) -> None:
        gate = MetaGate()

        decision = gate.evaluate(
            strategy="trend_continuation",
            source_strategy="trend_following",
            combined_score=21.0,
            ranking_score=18.0,
            signal_fit_score=8.0,
            regime_bias=2.5,
            degradation_penalty=0.0,
            current_signal_score=68.0,
            kronos_signal={"direction": "buy", "confidence": 0.8},
            fingpt_signal={"sentiment": "positive", "confidence": 70.0},
            analysis={
                "calibration_snapshot": {
                    "expert_signal_weights": {
                        "kronos_signal": 0.8,
                        "fingpt_signal": 1.2,
                    }
                }
            },
        )

        self.assertLess(decision["weights_used"]["kronos"], 0.35)
        self.assertGreater(decision["weights_used"]["fingpt"], 0.25)


if __name__ == "__main__":
    unittest.main()
