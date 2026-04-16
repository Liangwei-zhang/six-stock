from __future__ import annotations

import unittest

from domains.signals.isotonic_calibration import IsotonicCalibration


class IsotonicCalibrationTest(unittest.TestCase):
    def test_fit_and_predict_produce_monotonic_probability_curve(self) -> None:
        observations = []
        for score in range(20, 100, 10):
            for index in range(4):
                observations.append(
                    {"score": score, "outcome": int(index < (score // 20))}
                )

        calibration = IsotonicCalibration().fit(observations)

        self.assertIsNotNone(calibration)
        low = IsotonicCalibration().predict(25.0, calibration)
        high = IsotonicCalibration().predict(85.0, calibration)
        self.assertIsNotNone(low)
        self.assertIsNotNone(high)
        self.assertLessEqual(low, high)


if __name__ == "__main__":
    unittest.main()
