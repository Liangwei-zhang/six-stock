import unittest

from domains.tradingagents.projection_mapper import TradingAgentsProjectionMapper


class TradingAgentsProjectionMapperTest(unittest.TestCase):
    def test_from_webhook_payload_normalizes_structured_review_and_bounds_gate_adjustment(self):
        projection = TradingAgentsProjectionMapper.from_webhook_payload(
            {
                "event": "job_terminal",
                "projection": {
                    "request_id": "req-1",
                    "job_id": "job-1",
                    "status": "completed",
                    "result_payload": {"raw_score": 0.91},
                    "structured_review": {
                        "review_id": "TA-20260414-AAPL-001",
                        "symbol": "AAPL",
                        "trigger": "kronos_fingpt_conflict",
                        "final_action": "BUY",
                        "confidence": 0.84,
                        "thesis": "Signals aligned after review.",
                        "key_risks": ["Earnings gap risk"],
                        "supporting_signals": ["Kronos bullish", "FinGPT positive"],
                        "gate_adjustment": {
                            "action": "upgrade_to_publish",
                            "score_delta": 30,
                            "reasoning": "Analysts aligned on upside scenario.",
                        },
                    },
                },
            }
        )

        self.assertEqual(projection.request_id, "req-1")
        self.assertEqual(projection.job_id, "job-1")
        self.assertEqual(projection.tradingagents_status, "completed")
        self.assertEqual(projection.final_action, "buy")
        self.assertEqual(projection.review_id, "TA-20260414-AAPL-001")
        self.assertIsNotNone(projection.structured_review)
        self.assertEqual(projection.structured_review.symbol, "AAPL")
        self.assertEqual(projection.structured_review.key_risks, ["Earnings gap risk"])
        self.assertIsNotNone(projection.gate_adjustment)
        self.assertEqual(projection.gate_adjustment.action, "upgrade_to_publish")
        self.assertEqual(projection.gate_adjustment.score_delta, 15.0)
        self.assertEqual(
            projection.result_payload["structured_review"]["gate_adjustment"]["score_delta"],
            15.0,
        )

    def test_from_poll_response_supports_review_shaped_result_payload(self):
        projection = TradingAgentsProjectionMapper.from_poll_response(
            request_id="req-2",
            job_id="job-2",
            poll_data={
                "status": "succeeded",
                "result": {
                    "review_id": "TA-20260414-NVDA-001",
                    "symbol": "NVDA",
                    "trigger": "degradation_detected",
                    "final_action": "hold",
                    "thesis": "Wait for clearer confirmation.",
                    "gate_adjustment": {
                        "action": "downgrade_to_watch",
                        "score_delta": -11,
                        "reasoning": "Conflicting macro and valuation evidence.",
                    },
                },
            },
        )

        self.assertEqual(projection.tradingagents_status, "completed")
        self.assertEqual(projection.final_action, "hold")
        self.assertEqual(projection.decision_summary, "Wait for clearer confirmation.")
        self.assertEqual(projection.review_id, "TA-20260414-NVDA-001")
        self.assertIsNotNone(projection.gate_adjustment)
        self.assertEqual(projection.gate_adjustment.score_delta, -11.0)
        self.assertEqual(
            projection.result_payload["structured_review"]["trigger"],
            "degradation_detected",
        )

    def test_from_poll_response_does_not_fabricate_structured_review_from_plain_result(self):
        projection = TradingAgentsProjectionMapper.from_poll_response(
            request_id="req-3",
            job_id="job-3",
            poll_data={
                "status": "completed",
                "final_action": "buy",
                "decision_summary": "Momentum confirmed.",
                "result": {"score": 0.91},
            },
        )

        self.assertEqual(projection.tradingagents_status, "completed")
        self.assertEqual(projection.final_action, "buy")
        self.assertEqual(projection.decision_summary, "Momentum confirmed.")
        self.assertIsNone(projection.review_id)
        self.assertIsNone(projection.structured_review)
        self.assertIsNone(projection.gate_adjustment)
        self.assertEqual(projection.result_payload, {"score": 0.91})


if __name__ == "__main__":
    unittest.main()
