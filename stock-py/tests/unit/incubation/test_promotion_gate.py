from __future__ import annotations

import unittest

from domains.incubation.promotion_gate import PromotionGate


class PromotionGateTest(unittest.TestCase):
    def test_approves_strong_vibe_trading_proposal(self) -> None:
        decision = PromotionGate().evaluate(
            {
                "proposal_id": "vibe-1",
                "strategy_family": "trend_continuation",
                "timeframe": "1d",
                "score": 1.34,
                "degradation": 4.2,
                "symbols_covered": 58,
                "source_strategy": "vibe_breakout_v3",
                "metrics": {
                    "win_rate": 57.0,
                    "trade_count": 48,
                    "sharpe_ratio": 0.91,
                },
                "top_symbols": ["NVDA", "MSFT"],
            }
        )

        self.assertTrue(decision["approved"])
        self.assertEqual(decision["strategy_family"], "trend_continuation")
        self.assertEqual(decision["ranking_payload"]["evidence"]["source"], "vibe_trading")

    def test_rejects_unmapped_or_weak_proposals(self) -> None:
        decision = PromotionGate().evaluate(
            {
                "proposal_id": "vibe-2",
                "strategy_family": "brand_new_family",
                "score": 0.8,
                "degradation": 15.0,
                "metrics": {"win_rate": 49.0, "trade_count": 4, "sharpe_ratio": 0.1},
            }
        )

        self.assertFalse(decision["approved"])
        self.assertIsNone(decision["ranking_payload"])
        self.assertGreaterEqual(len(decision["reasons"]), 3)


if __name__ == "__main__":
    unittest.main()
