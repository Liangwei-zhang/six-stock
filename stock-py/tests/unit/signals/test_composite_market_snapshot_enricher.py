import unittest

from domains.signals.composite_market_snapshot_enricher import CompositeMarketSnapshotEnricher


class CompositeMarketSnapshotEnricherTest(unittest.IsolatedAsyncioTestCase):
    async def test_composite_market_snapshot_enricher_merges_child_outputs(self) -> None:
        def first(_symbol, _session, _snapshot, _bars, _priority):
            return {
                "analysis": {"forecast_context_bar_count": 120},
                "model_forecast": {"source": "sequence_projection", "direction": "buy"},
                "reasons": ["Projection forecast +2.10% over 5 bars"],
            }

        def second(_symbol, _session, snapshot, _bars, _priority):
            self.assertEqual(snapshot["analysis"]["model_forecast"]["direction"], "buy")
            return {
                "analysis": {"kronos_signal": {"source": "kronos", "direction": "buy"}},
                "expert_signals": {"kronos_signal": {"source": "kronos", "direction": "buy"}},
                "reasons": ["Kronos forecast +1.40% over 5 bars"],
            }

        enricher = CompositeMarketSnapshotEnricher([first, second])

        payload = await enricher(
            "AAPL",
            object(),
            {"analysis": {}},
            [{"open": 1, "high": 1, "low": 1, "close": 1}],
            0,
        )

        self.assertEqual(payload["analysis"]["forecast_context_bar_count"], 120)
        self.assertEqual(payload["analysis"]["kronos_signal"]["direction"], "buy")
        self.assertEqual(payload["model_forecast"]["direction"], "buy")
        self.assertEqual(payload["expert_signals"]["version"], "v1")
        self.assertEqual(payload["expert_signals"]["kronos_signal"]["source"], "kronos")
        self.assertEqual(len(payload["reasons"]), 2)

    async def test_composite_market_snapshot_enricher_keeps_factor_snapshot_contract(self) -> None:
        def first(_symbol, _session, _snapshot, _bars, _priority):
            return {
                "analysis": {
                    "factor_snapshot": {
                        "source": "vnpy.alpha",
                        "model_name": "lgb_alpha158",
                        "score": 0.61,
                    }
                },
                "expert_signals": {
                    "factor_snapshot": {
                        "source": "vnpy.alpha",
                        "model_name": "lgb_alpha158",
                        "score": 0.61,
                    }
                },
            }

        enricher = CompositeMarketSnapshotEnricher([first])

        payload = await enricher(
            "AAPL",
            object(),
            {"analysis": {}},
            [{"open": 1, "high": 1, "low": 1, "close": 1}],
            0,
        )

        self.assertEqual(payload["analysis"]["factor_snapshot"]["source"], "vnpy.alpha")
        self.assertEqual(payload["expert_signals"]["factor_snapshot"]["model_name"], "lgb_alpha158")


if __name__ == "__main__":
    unittest.main()
