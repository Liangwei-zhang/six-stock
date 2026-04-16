from __future__ import annotations

import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.public_api.routers import tradingagents_feedback
from domains.tradingagents.feedback_store import TradingAgentsFeedbackStore
from infra.core.errors import register_exception_handlers


class TradingAgentsFeedbackRouterIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.store = TradingAgentsFeedbackStore(root=self.temp_dir.name)
        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.app.include_router(tradingagents_feedback.router, prefix="/v1")
        self.app.dependency_overrides[tradingagents_feedback._store] = lambda: self.store
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.app.dependency_overrides.clear()
        self.temp_dir.cleanup()

    def test_submit_and_list_feedback(self) -> None:
        response = self.client.post(
            "/v1/tradingagents/reviews/TA-20260414-AAPL-001/feedback",
            json={
                "signal_id": "bridge_sig-42",
                "symbol": "AAPL",
                "feedback_type": "follow",
                "helpful": True,
                "notes": "Will monitor for follow-through.",
            },
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["review_id"], "TA-20260414-AAPL-001")
        self.assertEqual(payload["feedback_type"], "follow")

        get_response = self.client.get("/v1/tradingagents/reviews/TA-20260414-AAPL-001/feedback")
        self.assertEqual(get_response.status_code, 200)
        items = get_response.json()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["notes"], "Will monitor for follow-through.")


if __name__ == "__main__":
    unittest.main()
