import unittest

from domains.signals.position_sizing import ConditionalKellySizer, FixedTierPositionSizer


class FixedTierPositionSizerTest(unittest.TestCase):
    def test_suggest_uses_document_tier_sizes(self) -> None:
        sizer = FixedTierPositionSizer()

        self.assertEqual(sizer.suggest("L1"), 0.03)
        self.assertEqual(sizer.suggest("L2"), 0.02)
        self.assertEqual(sizer.suggest("L3"), 0.01)
        self.assertEqual(sizer.suggest("L4"), 0.0)
        self.assertEqual(sizer.suggest("L5"), 0.0)

    def test_limits_expose_portfolio_caps(self) -> None:
        sizer = FixedTierPositionSizer()

        self.assertEqual(
            sizer.limits(),
            {
                "max_total_exposure": 0.30,
                "max_single_sector": 0.10,
                "max_correlated_cluster": 0.12,
            },
        )


class ConditionalKellySizerTest(unittest.TestCase):
    def test_suggest_falls_back_to_fixed_tier_when_samples_are_thin(self) -> None:
        sizer = ConditionalKellySizer()

        self.assertEqual(
            sizer.suggest(
                alert_level="L2",
                calibrated_score=68.0,
                regime="trend",
                sample_stats={"total_samples": 120, "regime_trend_samples": 32},
            ),
            0.02,
        )

    def test_suggest_caps_kelly_size_by_fixed_tier(self) -> None:
        sizer = ConditionalKellySizer()

        position = sizer.suggest(
            alert_level="L2",
            calibrated_score=72.0,
            regime="trend",
            sample_stats={
                "total_samples": 260,
                "regime_trend_samples": 80,
                "avg_win_ratio": 2.0,
                "avg_loss_ratio": 1.0,
            },
        )

        self.assertGreater(position, 0.0)
        self.assertLessEqual(position, 0.02)


if __name__ == "__main__":
    unittest.main()
