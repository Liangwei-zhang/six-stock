from __future__ import annotations

import json
import unittest
from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.public_api.routers import alerts
from apps.public_api.ws import alert_stream
from infra.core.errors import register_exception_handlers
from infra.db.session import get_db_session


class FakeSignalRepository:
    signals: dict[int, SimpleNamespace] = {}

    def __init__(self, db) -> None:
        self.db = db

    @classmethod
    def reset(cls) -> None:
        cls.signals = {
            11: SimpleNamespace(
                id=11,
                symbol="AAPL",
                signal_type="buy",
                entry_price=188.32,
                stop_loss=181.1,
                take_profit_1=196.5,
                confidence=73.0,
                reasoning="Momentum expansion; Kronos confirmed",
                generated_at=datetime(2026, 4, 12, 9, 30, tzinfo=timezone.utc),
                indicators=json.dumps(
                    {
                        "strategy_window": "1d",
                        "market_regime": "trend",
                        "alert_decision": {
                            "decision_level": "L4",
                            "persist_allowed": True,
                            "publish_allowed": False,
                            "escalate_allowed": True,
                            "deferred_reasons": ["waiting_tradingagents_review"],
                            "composite_score": 73.0,
                            "available_sources": ["kronos_signal"],
                        },
                        "expert_signals": {
                            "version": "v1",
                            "kronos_signal": {
                                "source": "kronos",
                                "direction": "buy",
                                "confidence": 0.82,
                            },
                        },
                    }
                ),
            ),
            22: SimpleNamespace(
                id=22,
                symbol="MSFT",
                signal_type="split_buy",
                entry_price=421.55,
                stop_loss=409.2,
                take_profit_1=438.0,
                confidence=86.0,
                reasoning="TradingAgents approved; Multi-source alignment",
                generated_at=datetime(2026, 4, 12, 10, 15, tzinfo=timezone.utc),
                indicators=json.dumps(
                    {
                        "strategy_window": "1d",
                        "market_regime": "trend_strong_up",
                        "alert_decision": {
                            "decision_level": "L2",
                            "persist_allowed": True,
                            "publish_allowed": True,
                            "escalate_allowed": False,
                            "composite_score": 86.0,
                            "available_sources": ["kronos_signal", "tradingagents_review"],
                        },
                        "expert_signals": {
                            "version": "v1",
                            "kronos_signal": {
                                "source": "kronos",
                                "direction": "buy",
                                "confidence": 0.88,
                            },
                            "tradingagents_review": {
                                "review_id": "TA-20260412-MSFT-001",
                                "symbol": "MSFT",
                                "final_action": "buy",
                                "thesis": "Review supports publication.",
                                "gate_adjustment": {
                                    "action": "upgrade_to_publish",
                                    "score_delta": 8.0,
                                    "reasoning": "Aligned expert confirmation.",
                                },
                            },
                        },
                    }
                ),
            ),
        }

    async def list_recent_alerts(
        self,
        *,
        limit: int = 50,
        since_id: int | None = None,
        symbol: str | None = None,
        ascending: bool = False,
    ):
        items = [deepcopy(item) for item in self.signals.values()]
        if since_id is not None:
            items = [item for item in items if int(item.id) > int(since_id)]
        if symbol:
            items = [item for item in items if item.symbol == str(symbol).upper()]
        items.sort(key=lambda item: (item.generated_at, item.id), reverse=not ascending)
        return items[:limit]

    @staticmethod
    def _load_metadata(signal) -> dict:
        if not getattr(signal, "indicators", None):
            return {}
        return json.loads(signal.indicators)


class AlertsRouterIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        FakeSignalRepository.reset()

        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.app.include_router(alerts.router, prefix="/v1")
        self.app.include_router(alert_stream.router, prefix="/v1")

        async def override_db_session():
            yield object()

        self.app.dependency_overrides[get_db_session] = override_db_session
        self.alerts_patch = patch.object(alerts, "SignalRepository", FakeSignalRepository)
        self.stream_patch = patch.object(alert_stream, "SignalRepository", FakeSignalRepository)
        self.alerts_patch.start()
        self.stream_patch.start()
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.app.dependency_overrides.clear()
        self.alerts_patch.stop()
        self.stream_patch.stop()

    def test_alerts_route_returns_latest_structured_alerts(self) -> None:
        response = self.client.get("/v1/alerts?limit=2")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(len(payload), 2)
        self.assertEqual(payload[0]["signal_id"], 22)
        self.assertEqual(payload[0]["type"], "buy")
        self.assertEqual(payload[0]["level"], "L2")
        self.assertTrue(payload[0]["publishAllowed"])
        self.assertEqual(
            payload[0]["analysis"]["expert_signals"]["tradingagents_review"]["review_id"],
            "TA-20260412-MSFT-001",
        )
        self.assertEqual(payload[1]["signal_id"], 11)
        self.assertEqual(payload[1]["analysis"]["alert_decision"]["decision_level"], "L4")
        self.assertFalse(payload[1]["publishAllowed"])
        self.assertTrue(payload[1]["escalateAllowed"])

    def test_alerts_route_supports_incremental_since_id(self) -> None:
        response = self.client.get("/v1/alerts?since_id=11")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual([item["signal_id"] for item in payload], [22])

    def test_alert_stream_sends_initial_snapshot(self) -> None:
        with self.client.websocket_connect("/v1/alerts/ws?limit=2") as websocket:
            frame = websocket.receive_json()

        self.assertEqual(frame["type"], "snapshot")
        self.assertEqual(frame["cursor"], 22)
        self.assertEqual(len(frame["alerts"]), 2)
        self.assertEqual(frame["alerts"][0]["signal_id"], 22)
        self.assertEqual(frame["alerts"][1]["signal_id"], 11)


if __name__ == "__main__":
    unittest.main()
