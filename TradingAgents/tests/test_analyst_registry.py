import unittest

from pydantic import ValidationError

from tradingagents.graph.analyst_registry import default_selected_analysts, normalize_selected_analysts
from tradingagents.service.schemas import AnalyzeRequest


class AnalystRegistryTests(unittest.TestCase):
    def test_default_selected_analysts_match_supported_order(self):
        self.assertEqual(
            default_selected_analysts(),
            ["market", "social", "news", "fundamentals"],
        )

    def test_normalize_selected_analysts_dedupes_and_preserves_order(self):
        normalized = normalize_selected_analysts(
            ["news", "market", "news", "social", "market"]
        )

        self.assertEqual(normalized, ["news", "market", "social"])

    def test_analyze_request_rejects_unknown_analyst(self):
        with self.assertRaises(ValidationError) as raised:
            AnalyzeRequest(
                ticker="NVDA",
                analysis_date="2026-01-15",
                selected_analysts=["market", "macro"],
            )

        self.assertIn("unsupported analyst(s): macro", str(raised.exception))
