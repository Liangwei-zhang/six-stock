import unittest

from domains.signals.factor_snapshot_lookup_enricher import FactorSnapshotLookupEnricher


class FactorSnapshotLookupEnricherTest(unittest.IsolatedAsyncioTestCase):
    async def test_enricher_promotes_existing_factor_snapshot_payload(self) -> None:
        enricher = FactorSnapshotLookupEnricher()

        payload = await enricher(
            "AAPL",
            object(),
            {
                "analysis": {
                    "factor_snapshot": {
                        "source": "vnpy.alpha",
                        "as_of_date": "2026-04-14",
                        "model_name": "lgb_alpha158",
                        "score": 0.61,
                        "rank_pct": 0.84,
                        "features": {"alpha_158": 0.77},
                    }
                }
            },
            [],
            0,
        )

        self.assertEqual(payload["analysis"]["factor_snapshot"]["model_name"], "lgb_alpha158")
        self.assertEqual(payload["expert_signals"]["factor_snapshot"]["rank_pct"], 0.84)

    async def test_enricher_builds_factor_snapshot_from_flat_snapshot_fields(self) -> None:
        enricher = FactorSnapshotLookupEnricher()

        payload = await enricher(
            "AAPL",
            object(),
            {
                "factor_source": "vnpy.alpha",
                "factor_as_of_date": "2026-04-14",
                "factor_model_name": "lgb_alpha158",
                "factor_score": 0.61,
                "factor_rank_pct": 0.84,
                "factor_features": {"alpha_158": 0.77},
            },
            [],
            0,
        )

        self.assertEqual(payload["analysis"]["factor_snapshot"]["source"], "vnpy.alpha")
        self.assertEqual(payload["expert_signals"]["factor_snapshot"]["features"]["alpha_158"], 0.77)


if __name__ == "__main__":
    unittest.main()
