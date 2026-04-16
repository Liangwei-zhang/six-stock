import unittest
from unittest.mock import patch

import pandas as pd

from tradingagents.dataflows.y_finance import _get_stock_stats_bulk


class YFinanceStockstatsTests(unittest.TestCase):
    @patch("stockstats.wrap")
    @patch("tradingagents.dataflows.y_finance.load_ohlcv")
    def test_bulk_indicator_handles_nan_without_name_error(self, mock_load_ohlcv, mock_wrap):
        mock_load_ohlcv.return_value = pd.DataFrame(
            {
                "Date": pd.to_datetime(["2026-04-07", "2026-04-08"]),
                "Close": [100.0, 101.0],
            }
        )
        wrapped = pd.DataFrame(
            {
                "Date": pd.to_datetime(["2026-04-07", "2026-04-08"]),
                "rsi": [float("nan"), 55.5],
            }
        )
        mock_wrap.return_value = wrapped

        result = _get_stock_stats_bulk("MSFT", "rsi", "2026-04-08")

        self.assertEqual(result["2026-04-07"], "N/A")
        self.assertEqual(result["2026-04-08"], "55.5")


if __name__ == "__main__":
    unittest.main()