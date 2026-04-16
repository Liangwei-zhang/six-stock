import unittest

from domains.signals.alert_engine import AlertEngine


class AlertEngineTest(unittest.TestCase):
    def test_build_runtime_plan_suppresses_non_persistable_signal(self) -> None:
        plan = AlertEngine().build_runtime_plan(
            {
                "decision_level": "L5",
                "persist_allowed": False,
                "publish_allowed": False,
                "suppressed_reasons": ["signal-confidence-weak"],
            }
        )

        self.assertEqual(plan.status, "suppressed")
        self.assertTrue(plan.suppressed)
        self.assertEqual(plan.reason, "signal-confidence-weak")
        self.assertFalse(plan.should_publish)
        self.assertFalse(plan.should_escalate)

    def test_build_runtime_plan_records_l4_and_appends_escalation_request(self) -> None:
        plan = AlertEngine().build_runtime_plan(
            {
                "decision_level": "L4",
                "persist_allowed": True,
                "publish_allowed": False,
                "escalate_allowed": True,
                "deferred_reasons": ["strategy-degradation-detected"],
            },
            escalation_request_id="TA-AAPL-001",
        )

        self.assertEqual(plan.status, "recorded")
        self.assertFalse(plan.suppressed)
        self.assertFalse(plan.should_publish)
        self.assertTrue(plan.should_escalate)
        self.assertIn("strategy-degradation-detected", plan.reason)
        self.assertIn("tradingagents_escalated:TA-AAPL-001", plan.reason)

    def test_build_runtime_plan_emits_publishable_signal(self) -> None:
        plan = AlertEngine().build_runtime_plan(
            {
                "decision_level": "L2",
                "persist_allowed": True,
                "publish_allowed": True,
                "escalate_allowed": False,
            }
        )

        self.assertEqual(plan.status, "emitted")
        self.assertEqual(plan.reason, "signal_generated")
        self.assertTrue(plan.should_publish)
        self.assertFalse(plan.should_escalate)


if __name__ == "__main__":
    unittest.main()
