import unittest
from unittest.mock import patch

from apps.workers.notification_orchestrator.worker import NotificationOrchestratorWorker


class NotificationOrchestratorWorkerTest(unittest.TestCase):
    def test_normalize_signal_generated_event(self) -> None:
        worker = NotificationOrchestratorWorker(default_channels=("push", "email"))

        notifications = worker.normalize_event(
            "signal.generated",
            {
                "user_ids": [7],
                "symbol": "aapl",
                "signal_type": "buy",
                "price": 182.4,
            },
        )

        self.assertEqual(len(notifications), 1)
        self.assertEqual(notifications[0].user_id, 7)
        self.assertEqual(notifications[0].title, "买入信号：AAPL")
        self.assertEqual(notifications[0].channels, ["push", "email"])
        self.assertFalse(notifications[0].ack_required)

    def test_normalize_notification_batch_requested_event(self) -> None:
        worker = NotificationOrchestratorWorker(default_channels=("push",))

        notifications = worker.normalize_event(
            "notification.batch.requested",
            {
                "user_ids": [12],
                "symbol": "msft",
                "signal_type": "sell",
                "price": 401.2,
            },
        )

        self.assertEqual(len(notifications), 1)
        self.assertEqual(notifications[0].user_id, 12)
        self.assertEqual(notifications[0].title, "卖出信号：MSFT")
        self.assertEqual(notifications[0].channels, ["push"])

    def test_normalize_tradingagents_terminal_event_defaults_ack(self) -> None:
        worker = NotificationOrchestratorWorker(default_channels=("push",))

        notifications = worker.normalize_event(
            "tradingagents.terminal",
            {
                "user_id": 9,
                "ticker": "tsla",
                "final_action": "sell",
                "decision_summary": "Reduce exposure into strength.",
            },
        )

        self.assertEqual(len(notifications), 1)
        self.assertEqual(notifications[0].title, "AI 建议卖出：TSLA")
        self.assertTrue(notifications[0].ack_required)
        self.assertEqual(notifications[0].channels, ["push"])


class StubFanoutWorker(NotificationOrchestratorWorker):
    def __init__(self) -> None:
        super().__init__()
        self.fanned_out_payloads: list[dict] = []
        self.relay_payloads: list[dict] = []
        self.terminal_relay_payloads: list[dict] = []

    async def _fanout_signal_generated(self, payload: dict[str, object]) -> dict[str, int]:
        self.fanned_out_payloads.append(dict(payload))
        return {"created": 0, "requested": 0}

    async def relay_signal_generated_to_bridge(self, payload: dict[str, object]) -> bool:
        self.relay_payloads.append(dict(payload))
        return True

    async def relay_tradingagents_terminal_to_bridge(self, payload: dict[str, object]) -> bool:
        self.terminal_relay_payloads.append(dict(payload))
        return True


class NotificationOrchestratorWorkerFanoutTest(unittest.IsolatedAsyncioTestCase):
    async def test_process_event_routes_deferred_signal_to_fanout(self) -> None:
        worker = StubFanoutWorker()

        result = await worker.process_event(
            "signal.generated",
            {
                "signal_id": "1001",
                "symbol": "AAPL",
                "signal_type": "buy",
                "score": 82,
                "user_ids": [],
            },
        )

        self.assertEqual(result, {"created": 0, "requested": 0})
        self.assertEqual(len(worker.fanned_out_payloads), 1)
        self.assertEqual(len(worker.relay_payloads), 1)

    async def test_process_event_relays_tradingagents_terminal_without_recipients(self) -> None:
        worker = StubFanoutWorker()

        result = await worker.process_event(
            "tradingagents.terminal",
            {
                "request_id": "req-1",
                "ticker": "AAPL",
                "final_action": "buy",
            },
        )

        self.assertEqual(result, {"created": 0, "requested": 0})
        self.assertEqual(worker.terminal_relay_payloads, [{"request_id": "req-1", "ticker": "AAPL", "final_action": "buy"}])


class NotificationOrchestratorWorkerBridgePayloadTest(unittest.TestCase):
    def test_build_bridge_alert_payload_carries_l1_l5_and_exit_levels(self) -> None:
        worker = NotificationOrchestratorWorker()

        payload = worker._build_bridge_alert_payload(
            {
                "signal_id": "sig-1",
                "symbol": "aapl",
                "signal_type": "split_buy",
                "price": 182.4,
                "score": 86,
                "reasons": ["Momentum expansion", "Kronos confirmed"],
                "strategy_window": "1d",
                "market_regime": "trend",
                "analysis": {
                    "strategy_window": "1d",
                    "market_regime": "trend_strong_up",
                    "exit_levels": {
                        "take_profit_1": 191.5,
                        "stop_loss": 176.2,
                    },
                    "alert_decision": {
                        "decision_level": "L2",
                        "persist_allowed": True,
                        "publish_allowed": True,
                        "escalate_allowed": False,
                    },
                },
            }
        )

        self.assertIsNotNone(payload)
        self.assertEqual(payload["source"], "stock-py")
        self.assertEqual(payload["alert"]["id"], "sig-1")
        self.assertEqual(payload["alert"]["symbol"], "AAPL")
        self.assertEqual(payload["alert"]["type"], "buy")
        self.assertEqual(payload["alert"]["level"], "L2")
        self.assertEqual(payload["alert"]["takeProfit"], 191.5)
        self.assertEqual(payload["alert"]["stopLoss"], 176.2)
        self.assertTrue(payload["alert"]["publishAllowed"])

    def test_build_tradingagents_bridge_payload_carries_structured_review(self) -> None:
        worker = NotificationOrchestratorWorker()

        payload = worker._build_tradingagents_bridge_payload(
            {
                "request_id": "req-1",
                "job_id": "job-1",
                "ticker": "aapl",
                "status": "completed",
                "final_action": "buy",
                "decision_summary": "Review confirms a publishable long setup.",
                "structured_review": {
                    "review_id": "TA-20260414-AAPL-001",
                    "symbol": "AAPL",
                    "final_action": "buy",
                    "thesis": "Signals aligned after review.",
                    "key_risks": ["Earnings gap risk"],
                    "gate_adjustment": {
                        "action": "upgrade_to_publish",
                        "score_delta": 8.0,
                        "reasoning": "Multi-analyst alignment.",
                    },
                },
                "gate_adjustment": {
                    "action": "upgrade_to_publish",
                    "score_delta": 8.0,
                    "reasoning": "Multi-analyst alignment.",
                },
                "trigger_context": {
                    "decision_level": "L4",
                    "composite_score": 71.0,
                    "signal": {
                        "type": "buy",
                        "price": 182.4,
                        "score": 73,
                        "strategy_window": "1d",
                        "market_regime": "trend",
                    },
                    "expert_signals": {
                        "version": "v1",
                        "kronos_signal": {"direction": "bullish", "confidence": 0.82},
                    },
                },
            }
        )

        self.assertIsNotNone(payload)
        self.assertEqual(payload["source"], "stock-py.tradingagents")
        self.assertEqual(payload["alert"]["id"], "ta-req-1")
        self.assertEqual(payload["alert"]["symbol"], "AAPL")
        self.assertEqual(payload["alert"]["type"], "buy")
        self.assertEqual(payload["alert"]["level"], "L2")
        self.assertAlmostEqual(payload["alert"]["score"], 79.0)
        self.assertTrue(payload["alert"]["publishAllowed"])
        self.assertEqual(
            payload["analysis"]["expert_signals"]["tradingagents_review"]["review_id"],
            "TA-20260414-AAPL-001",
        )
        self.assertEqual(
            payload["analysis"]["expert_signals"]["alert_decision"]["available_sources"],
            ["kronos_signal", "tradingagents_review"],
        )

    def test_relay_signal_generated_to_bridge_skips_when_disabled(self) -> None:
        worker = NotificationOrchestratorWorker()
        with patch(
            "apps.workers.notification_orchestrator.worker.get_settings"
        ) as get_settings_mock:
            get_settings_mock.return_value = type(
                "Settings",
                (),
                {
                    "stock_alert_bridge_enabled": False,
                    "stock_alert_bridge_base_url": "",
                    "stock_alert_bridge_timeout_seconds": 5.0,
                },
            )()
            result = self._run(worker.relay_signal_generated_to_bridge({"symbol": "AAPL"}))

        self.assertFalse(result)

    @staticmethod
    def _run(awaitable):
        import asyncio

        return asyncio.run(awaitable)


if __name__ == "__main__":
    unittest.main()
