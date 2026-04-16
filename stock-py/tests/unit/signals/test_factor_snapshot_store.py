from __future__ import annotations

import tempfile
import unittest

from domains.signals.factor_snapshot_store import FactorSnapshotStore


class FactorSnapshotStoreTest(unittest.IsolatedAsyncioTestCase):
    async def test_upsert_and_lookup_latest_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            store = FactorSnapshotStore(root=temp_dir)

            manifest = await store.upsert_snapshots(
                [
                    {
                        "symbol": "aapl",
                        "as_of_date": "2026-04-14",
                        "model_name": "alpha158-lgbm",
                        "score": 0.87,
                        "rank_pct": 0.94,
                        "features": {"momentum_20": 1.2, "vol_10": 0.4},
                    }
                ]
            )

            self.assertEqual(manifest["count"], 1)
            snapshot = await store.get_latest_snapshot("AAPL")
            self.assertIsNotNone(snapshot)
            self.assertEqual(snapshot["symbol"], "AAPL")
            self.assertEqual(snapshot["source"], "vnpy.alpha")
            self.assertEqual(snapshot["model_name"], "alpha158-lgbm")
            self.assertEqual(snapshot["features"]["momentum_20"], 1.2)

    async def test_list_latest_snapshots_is_sorted_descending(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            store = FactorSnapshotStore(root=temp_dir)
            await store.upsert_snapshots(
                [
                    {"symbol": "AAPL", "updated_at": "2026-04-14T10:00:00+00:00", "score": 0.5},
                    {"symbol": "MSFT", "updated_at": "2026-04-14T11:00:00+00:00", "score": 0.7},
                ]
            )

            rows = await store.list_latest_snapshots(limit=10)

            self.assertEqual([item["symbol"] for item in rows], ["MSFT", "AAPL"])


if __name__ == "__main__":
    unittest.main()
