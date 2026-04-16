import asyncio
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from domains.tradingagents.schemas import (
    TradingAgentsGateAdjustment,
    TradingAgentsProjection,
    TradingAgentsStructuredReview,
)


class FakeTradingAgentsRepository:
    def __init__(self, session=None) -> None:
        self.session = session
        self.update_projection_calls: list[dict] = []
        self.mark_completed_calls: list[dict] = []
        self.mark_failed_calls: list[dict] = []
        self.mark_webhook_received_calls: list[str] = []
        self.records = {
            "req-1": SimpleNamespace(
                ticker="AAPL",
                submitted_at=datetime(2026, 4, 14, tzinfo=timezone.utc),
                completed_at=None,
                trigger_context='{"signal":{"type":"buy","price":182.4,"score":73},"decision_level":"L4","composite_score":71.0}',
            )
        }

    async def update_projection(self, **kwargs):
        self.update_projection_calls.append(kwargs)

    async def mark_completed(
        self,
        request_id: str,
        final_action: str,
        decision_summary=None,
        result_payload=None,
    ):
        self.mark_completed_calls.append(
            {
                "request_id": request_id,
                "final_action": final_action,
                "decision_summary": decision_summary,
                "result_payload": result_payload,
            }
        )

    async def mark_failed(self, request_id: str, error_message=None):
        self.mark_failed_calls.append(
            {"request_id": request_id, "error_message": error_message}
        )

    async def mark_webhook_received(self, request_id: str):
        self.mark_webhook_received_calls.append(request_id)

    async def get_by_request_id(self, request_id: str):
        return self.records.get(request_id)


class FakeMapper:
    def from_webhook_payload(self, payload: dict) -> TradingAgentsProjection:
        del payload
        review = TradingAgentsStructuredReview(
            review_id="TA-20260414-AAPL-001",
            symbol="AAPL",
            trigger="kronos_fingpt_conflict",
            final_action="buy",
            thesis="Review supports promotion.",
            gate_adjustment=TradingAgentsGateAdjustment(
                action="upgrade_to_publish",
                score_delta=8.0,
                reasoning="Multi-analyst alignment.",
            ),
        )
        return TradingAgentsProjection(
            request_id="req-1",
            job_id="job-1",
            tradingagents_status="completed",
            final_action="buy",
            decision_summary="Review supports promotion.",
            review_id=review.review_id,
            structured_review=review,
            gate_adjustment=review.gate_adjustment,
            result_payload={
                "structured_review": review.model_dump(mode="json", exclude_none=True),
                "gate_adjustment": review.gate_adjustment.model_dump(mode="json", exclude_none=True),
            },
        )


class FakeOutboxPublisher:
    published_events: list[dict] = []

    def __init__(self, session) -> None:
        self.session = session

    async def publish_after_commit(self, topic: str, key: str, payload: dict):
        self.published_events.append({"topic": topic, "key": key, "payload": payload})
from domains.tradingagents import webhook_service as webhook_service_module
from domains.tradingagents.webhook_service import TradingAgentsWebhookService


class TradingAgentsWebhookServiceTest(unittest.TestCase):
    def test_handle_terminal_event_publishes_structured_review_payload(self):
        async def run_test():
            FakeOutboxPublisher.published_events = []
            with patch.object(
                webhook_service_module,
                "TradingAgentsRepository",
                FakeTradingAgentsRepository,
            ), patch.object(
                webhook_service_module,
                "OutboxPublisher",
                FakeOutboxPublisher,
            ):
                service = TradingAgentsWebhookService(session=SimpleNamespace())
                service.repository = FakeTradingAgentsRepository()
                service.mapper = FakeMapper()
                result = await service.handle_terminal_event(
                    {
                        "request_id": "req-1",
                        "job_id": "job-1",
                        "status": "completed",
                        "result_payload": {"raw_score": 0.91},
                    }
                )

            self.assertEqual(result, {"success": True, "request_id": "req-1", "status": "processed"})
            self.assertEqual(len(service.repository.update_projection_calls), 1)
            self.assertEqual(len(service.repository.mark_completed_calls), 1)
            self.assertEqual(service.repository.mark_webhook_received_calls, ["req-1"])
            self.assertEqual(len(FakeOutboxPublisher.published_events), 1)
            event_payload = FakeOutboxPublisher.published_events[0]["payload"]
            self.assertEqual(event_payload["review_id"], "TA-20260414-AAPL-001")
            self.assertEqual(
                event_payload["structured_review"]["trigger"],
                "kronos_fingpt_conflict",
            )
            self.assertEqual(
                event_payload["gate_adjustment"],
                {
                    "action": "upgrade_to_publish",
                    "score_delta": 8.0,
                    "reasoning": "Multi-analyst alignment.",
                },
            )
            self.assertEqual(
                event_payload["trigger_context"]["signal"]["type"],
                "buy",
            )

        asyncio.run(run_test())


if __name__ == "__main__":
    unittest.main()
