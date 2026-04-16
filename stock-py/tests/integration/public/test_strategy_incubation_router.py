from __future__ import annotations

import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.public_api.routers import strategy_incubation
from domains.incubation.strategy_proposal_store import StrategyProposalStore
from infra.core.errors import register_exception_handlers


class StrategyIncubationRouterIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.store = StrategyProposalStore(root=self.temp_dir.name)
        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.app.include_router(strategy_incubation.router, prefix="/v1")
        self.app.include_router(strategy_incubation.internal_router, prefix="/v1")
        self.app.dependency_overrides[strategy_incubation._store] = lambda: self.store
        self.app.dependency_overrides[strategy_incubation.require_internal_sidecar_secret] = (
            lambda: None
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.app.dependency_overrides.clear()
        self.temp_dir.cleanup()

    def test_submit_and_list_promoted_strategy_proposal(self) -> None:
        response = self.client.post(
            "/v1/internal/strategy-incubation/proposals",
            json={
                "proposal_id": "vibe-1",
                "source_strategy": "vibe_breakout_v3",
                "strategy_family": "trend_continuation",
                "score": 1.23,
                "degradation": 5.0,
                "symbols_covered": 40,
                "metrics": {"win_rate": 56.0, "trade_count": 36, "sharpe_ratio": 0.7},
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["decision"]["approved"])

        promotions = self.client.get("/v1/strategy-incubation/promotions?timeframe=1d")
        self.assertEqual(promotions.status_code, 200)
        self.assertEqual(promotions.json()[0]["evidence"]["proposal_id"], "vibe-1")


if __name__ == "__main__":
    unittest.main()
