from __future__ import annotations

import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.public_api.routers import factor_snapshots
from domains.signals.factor_snapshot_store import FactorSnapshotStore
from infra.core.errors import register_exception_handlers


class FactorSnapshotsRouterIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.store = FactorSnapshotStore(root=self.temp_dir.name)
        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.app.include_router(factor_snapshots.router, prefix="/v1")
        self.app.include_router(factor_snapshots.internal_router, prefix="/v1")
        self.app.dependency_overrides[factor_snapshots._store] = lambda: self.store
        self.app.dependency_overrides[factor_snapshots.require_internal_sidecar_secret] = (
            lambda: None
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.app.dependency_overrides.clear()
        self.temp_dir.cleanup()

    def test_batch_upsert_then_public_lookup(self) -> None:
        response = self.client.post(
            "/v1/internal/factor-snapshots/batch",
            json={
                "snapshots": [
                    {
                        "symbol": "AAPL",
                        "score": 0.88,
                        "rank_pct": 0.95,
                        "model_name": "alpha158",
                    }
                ]
            },
        )
        self.assertEqual(response.status_code, 200)

        get_response = self.client.get("/v1/factor-snapshots/AAPL")
        self.assertEqual(get_response.status_code, 200)
        payload = get_response.json()
        self.assertEqual(payload["symbol"], "AAPL")
        self.assertEqual(payload["model_name"], "alpha158")


if __name__ == "__main__":
    unittest.main()
