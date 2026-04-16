import unittest


try:
    from tradingagents.service.schemas import AnalysisJob, AnalyzeRequest
    from tradingagents.service.serializers import (
        serialize_analysis_response,
        serialize_stock_analysis_projection,
    )

    SERIALIZER_AVAILABLE = True
    SERIALIZER_IMPORT_ERROR = None
except ModuleNotFoundError as exc:
    SERIALIZER_AVAILABLE = False
    SERIALIZER_IMPORT_ERROR = str(exc)


@unittest.skipUnless(
    SERIALIZER_AVAILABLE,
    f"service serializer tests require optional service dependencies: {SERIALIZER_IMPORT_ERROR}",
)
class ServiceSerializerTests(unittest.TestCase):
    def test_serializer_extracts_machine_readable_response(self):
        request = AnalyzeRequest(
            request_id="req-123",
            ticker="nvda",
            analysis_date="2026-01-15",
            selected_analysts=["market", "news"],
        )
        final_state = {
            "market_report": "Market momentum is improving.",
            "sentiment_report": "Sentiment is neutral.",
            "news_report": "NVIDIA announced another enterprise partnership.",
            "fundamentals_report": "Revenue growth remains strong.",
            "investment_plan": "Accumulate on pullbacks.",
            "trader_investment_plan": "Enter in two tranches.",
            "final_trade_decision": "BUY with moderate risk controls.",
            "investment_debate_state": {
                "bull_history": "bull history",
                "bear_history": "bear history",
                "history": "combined history",
                "current_response": "bull case remains stronger",
                "judge_decision": "bull side wins",
            },
            "risk_debate_state": {
                "aggressive_history": "agg history",
                "conservative_history": "cons history",
                "neutral_history": "neutral history",
                "history": "risk history",
                "judge_decision": "size down but proceed",
            },
        }

        response = serialize_analysis_response(
            request_id="req-123",
            request=request,
            final_state=final_state,
            final_action="BUY",
            runtime_config={
                "llm_provider": "openai",
                "deep_think_llm": "gpt-5.4",
                "quick_think_llm": "gpt-5.4-mini",
                "output_language": "English",
            },
            stats={
                "llm_calls": 5,
                "tool_calls": 3,
                "tokens_in": 100,
                "tokens_out": 200,
            },
            duration_ms=987,
        )

        self.assertEqual(response.request_id, "req-123")
        self.assertEqual(response.ticker, "NVDA")
        self.assertEqual(response.final_action, "BUY")
        self.assertEqual(response.market_summary, "Market momentum is improving.")
        self.assertEqual(response.investment_debate.judge_decision, "bull side wins")
        self.assertEqual(response.risk_debate_summary, "size down but proceed")
        self.assertEqual(response.token_usage.tokens_out, 200)

    def test_serializer_builds_stock_projection(self):
        request = AnalyzeRequest(
            request_id="req-stock-123",
            ticker="nvda",
            analysis_date="2026-01-15",
            selected_analysts=["market", "news"],
        )
        response = serialize_analysis_response(
            request_id="req-stock-123",
            request=request,
            final_state={
                "market_report": "Market momentum is improving.",
                "sentiment_report": "Sentiment is positive.",
                "news_report": "A large enterprise deal expanded demand.",
                "fundamentals_report": "Margins remain healthy.",
                "final_trade_decision": "BUY with moderate conviction.",
            },
            final_action="BUY",
            runtime_config={
                "llm_provider": "openai",
                "deep_think_llm": "gpt-5.4",
                "quick_think_llm": "gpt-5.4-mini",
            },
            stats={
                "llm_calls": 2,
                "tool_calls": 1,
                "tokens_in": 10,
                "tokens_out": 20,
            },
            duration_ms=321,
        )
        job = {
            "job_id": "job-stock-123",
            "request_id": "req-stock-123",
            "status": "succeeded",
            "ticker": "NVDA",
            "analysis_date": "2026-01-15",
            "selected_analysts": ["market", "news"],
            "attempt_count": 1,
            "created_at": "2026-04-03T10:00:00+00:00",
            "started_at": "2026-04-03T10:00:01+00:00",
            "finished_at": "2026-04-03T10:00:02+00:00",
            "duration_ms": 321,
            "error": None,
        }

        projection = serialize_stock_analysis_projection(
            job=AnalysisJob.model_validate(job),
            result=response,
            include_full_result_payload=False,
            trace_uri="/jobs/by-request/req-stock-123/trace",
            report_uri="/jobs/by-request/req-stock-123/report",
            result_uri="/jobs/by-request/req-stock-123/result",
        )

        self.assertEqual(projection.request_id, "req-stock-123")
        self.assertEqual(projection.job_id, "job-stock-123")
        self.assertEqual(projection.tradingagents_status, "succeeded")
        self.assertEqual(projection.final_action, "BUY")
        self.assertEqual(projection.decision_summary, "BUY with moderate conviction.")
        self.assertEqual(projection.trace_uri, "/jobs/by-request/req-stock-123/trace")
        self.assertEqual(projection.report_uri, "/jobs/by-request/req-stock-123/report")
        self.assertEqual(projection.result_uri, "/jobs/by-request/req-stock-123/result")
        self.assertIsNone(projection.result_payload)