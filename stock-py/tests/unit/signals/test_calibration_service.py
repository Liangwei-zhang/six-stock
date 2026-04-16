import unittest

from domains.signals.calibration_service import CalibrationService


class CalibrationServiceTest(unittest.TestCase):
    def test_normalize_snapshot_keeps_expert_signal_weights(self) -> None:
        service = CalibrationService()

        snapshot = service.normalize_snapshot(
            {
                "version": "signals-v2-review-20260414",
                "expert_signal_weights": {
                    "kronos_signal": 1.15,
                    "fingpt_signal": 0.9,
                },
            }
        )

        self.assertEqual(snapshot.expert_signal_weights["kronos_signal"], 1.15)
        self.assertEqual(snapshot.expert_signal_weights["fingpt_signal"], 0.9)
        self.assertEqual(service.expert_signal_weight("kronos_signal", snapshot), 1.15)
        self.assertEqual(service.expert_signal_weight("factor_snapshot", snapshot), 1.0)


if __name__ == "__main__":
    unittest.main()
