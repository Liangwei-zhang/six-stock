from __future__ import annotations

import os
import tempfile
import time
import threading
import unittest


try:
    from tradingagents.service.errors import ServiceError
    from tradingagents.service.job_store import SQLiteJobStore
    from tradingagents.service.jobs import JobManager
    from tradingagents.service.redis_metrics import RedisMetricsStore
    from tradingagents.service.redis_queue import RedisJobQueue, RedisQueueJobManager
    from tradingagents.service.redis_store import RedisJobStore
    from tradingagents.service.redis_queue import RedisQueueJobManager
    from tradingagents.service.report_artifacts import JobReportArtifactManager
    from tradingagents.service.result_webhooks import ResultWebhookConfig, ResultWebhookNotifier
    from tradingagents.service.schemas import AnalyzeRequest, AnalyzeResponse, QueueMetrics
    from tradingagents.service.sqlite_queue import SQLiteQueueJobManager
    from tradingagents.service.worker import RedisQueueWorker, SQLiteQueueWorker
    from tests.redis_test_utils import FakeRedis
    from tests.webhook_test_utils import WebhookCaptureServer

    SERVICE_JOBS_AVAILABLE = True
    SERVICE_JOBS_IMPORT_ERROR = None
except ModuleNotFoundError as exc:
    SERVICE_JOBS_AVAILABLE = False
    SERVICE_JOBS_IMPORT_ERROR = str(exc)


@unittest.skipUnless(
    SERVICE_JOBS_AVAILABLE,
    f"service job tests require optional service dependencies: {SERVICE_JOBS_IMPORT_ERROR}",
)
class ServiceJobManagerTests(unittest.TestCase):
    class _FakeJobQueue:
        def __init__(self):
            self.items: list[str] = []
            self.inflight: list[str] = []
            self.dead_lettered: dict[str, dict[str, object]] = {}
            self.deliveries: dict[str, int] = {}

        def enqueue(self, job_id: str) -> None:
            self.items.append(job_id)

        def dequeue(self, *, lease_seconds: int) -> str | None:
            if not self.items:
                return None
            job_id = self.items.pop(0)
            self.inflight.append(job_id)
            self.deliveries[job_id] = self.deliveries.get(job_id, 0) + 1
            return job_id

        def acknowledge(self, job_id: str) -> None:
            self.inflight = [value for value in self.inflight if value != job_id]

        def extend_lease(self, job_id: str, *, lease_seconds: int) -> None:
            return None

        def reclaim_expired_leases(self, *, now_timestamp: float | None = None) -> tuple[str, ...]:
            return ()

        def delivery_count(self, job_id: str) -> int:
            return self.deliveries.get(job_id, 0)

        def requeue(self, job_id: str) -> None:
            self.acknowledge(job_id)
            self.items.append(job_id)

        def dead_letter(
            self,
            job_id: str,
            *,
            reason_code: str,
            reason_message: str,
            dead_lettered_at: str,
            delivery_count: int | None = None,
        ) -> None:
            self.acknowledge(job_id)
            self.items = [value for value in self.items if value != job_id]
            self.dead_lettered[job_id] = {
                "reason_code": reason_code,
                "reason_message": reason_message,
                "dead_lettered_at": dead_lettered_at,
                "delivery_count": self.delivery_count(job_id) if delivery_count is None else delivery_count,
            }

        def stats(self) -> QueueMetrics:
            return QueueMetrics(
                ready_depth=len(self.items),
                inflight_depth=len(self.inflight),
                dead_letter_depth=len(self.dead_lettered),
            )

    def test_submit_and_collect_result(self):
        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            return AnalyzeResponse(
                request_id=request.request_id or "generated-request-id",
                status="succeeded",
                ticker=request.ticker,
                analysis_date=request.analysis_date.isoformat(),
                selected_analysts=list(request.selected_analysts),
                llm_provider="openai",
                deep_model="gpt-5.4",
                quick_model="gpt-5.4-mini",
                output_language="English",
                final_action="BUY",
                final_decision_text="Buy with moderate conviction.",
                market_summary="Market looks constructive.",
                sentiment_summary="Sentiment is positive.",
                news_summary="News flow is favorable.",
                fundamentals_summary="Fundamentals remain strong.",
                investment_debate_summary="Bull case wins.",
                risk_debate_summary="Risk is acceptable.",
                reports={
                    "market": "Market report",
                    "sentiment": "Sentiment report",
                    "news": "News report",
                    "fundamentals": "Fundamentals report",
                    "investment_plan": "Investment plan",
                    "trader_plan": "Trader plan",
                    "final_decision": "Final decision",
                },
                investment_debate={
                    "bull_history": "bull",
                    "bear_history": "bear",
                    "history": "history",
                    "current_response": "current",
                    "judge_decision": "judge",
                },
                risk_debate={
                    "aggressive_history": "agg",
                    "conservative_history": "cons",
                    "neutral_history": "neut",
                    "history": "history",
                    "judge_decision": "judge",
                },
                duration_ms=12,
                token_usage={
                    "llm_calls": 1,
                    "tool_calls": 2,
                    "tokens_in": 10,
                    "tokens_out": 20,
                },
            )

        manager = JobManager(execute_analysis, max_workers=1)
        request = AnalyzeRequest(ticker="NVDA", analysis_date="2026-01-15")

        try:
            submitted_job = manager.submit(request)
            self.assertIn(submitted_job.status, {"queued", "running"})

            deadline = time.monotonic() + 2.0
            latest = submitted_job
            while time.monotonic() < deadline:
                latest = manager.get_job(submitted_job.job_id)
                if latest.status == "succeeded":
                    break
                time.sleep(0.01)

            self.assertEqual(latest.status, "succeeded")

            result = manager.get_result(submitted_job.job_id)
            self.assertIsNotNone(result.result)
            self.assertEqual(result.result.final_action, "BUY")
            self.assertEqual(result.job.request_id, result.result.request_id)
        finally:
            manager.shutdown()

    def test_reuses_existing_job_for_same_request_id(self):
        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            return AnalyzeResponse(
                request_id=request.request_id or "generated-request-id",
                status="succeeded",
                ticker=request.ticker,
                analysis_date=request.analysis_date.isoformat(),
                selected_analysts=list(request.selected_analysts),
                llm_provider="openai",
                deep_model="gpt-5.4",
                quick_model="gpt-5.4-mini",
                output_language="English",
                final_action="BUY",
                final_decision_text="Buy.",
                market_summary="Market.",
                sentiment_summary="Sentiment.",
                news_summary="News.",
                fundamentals_summary="Fundamentals.",
                investment_debate_summary="Debate.",
                risk_debate_summary="Risk.",
                reports={
                    "market": "Market report",
                    "sentiment": "Sentiment report",
                    "news": "News report",
                    "fundamentals": "Fundamentals report",
                    "investment_plan": "Investment plan",
                    "trader_plan": "Trader plan",
                    "final_decision": "Final decision",
                },
                investment_debate={
                    "bull_history": "bull",
                    "bear_history": "bear",
                    "history": "history",
                    "current_response": "current",
                    "judge_decision": "judge",
                },
                risk_debate={
                    "aggressive_history": "agg",
                    "conservative_history": "cons",
                    "neutral_history": "neut",
                    "history": "history",
                    "judge_decision": "judge",
                },
                duration_ms=1,
                token_usage={
                    "llm_calls": 1,
                    "tool_calls": 1,
                    "tokens_in": 1,
                    "tokens_out": 1,
                },
            )

        manager = JobManager(execute_analysis, max_workers=1)
        request = AnalyzeRequest(
            request_id="req-idempotent-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        try:
            first = manager.submit(request)
            second = manager.submit(request)
            self.assertEqual(first.job_id, second.job_id)
            self.assertEqual(first.request_id, second.request_id)
        finally:
            manager.shutdown()

    def test_can_cancel_queued_job(self):
        started = threading.Event()
        release = threading.Event()

        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            started.set()
            release.wait(timeout=2.0)
            return AnalyzeResponse(
                request_id=request.request_id or "generated-request-id",
                status="succeeded",
                ticker=request.ticker,
                analysis_date=request.analysis_date.isoformat(),
                selected_analysts=list(request.selected_analysts),
                llm_provider="openai",
                deep_model="gpt-5.4",
                quick_model="gpt-5.4-mini",
                output_language="English",
                final_action="BUY",
                final_decision_text="Buy.",
                market_summary="Market.",
                sentiment_summary="Sentiment.",
                news_summary="News.",
                fundamentals_summary="Fundamentals.",
                investment_debate_summary="Debate.",
                risk_debate_summary="Risk.",
                reports={
                    "market": "Market report",
                    "sentiment": "Sentiment report",
                    "news": "News report",
                    "fundamentals": "Fundamentals report",
                    "investment_plan": "Investment plan",
                    "trader_plan": "Trader plan",
                    "final_decision": "Final decision",
                },
                investment_debate={
                    "bull_history": "bull",
                    "bear_history": "bear",
                    "history": "history",
                    "current_response": "current",
                    "judge_decision": "judge",
                },
                risk_debate={
                    "aggressive_history": "agg",
                    "conservative_history": "cons",
                    "neutral_history": "neut",
                    "history": "history",
                    "judge_decision": "judge",
                },
                duration_ms=1,
                token_usage={
                    "llm_calls": 1,
                    "tool_calls": 1,
                    "tokens_in": 1,
                    "tokens_out": 1,
                },
            )

        manager = JobManager(execute_analysis, max_workers=1)
        running_request = AnalyzeRequest(
            request_id="req-running-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )
        queued_request = AnalyzeRequest(
            request_id="req-queued-1",
            ticker="MSFT",
            analysis_date="2026-01-15",
        )

        try:
            running_job = manager.submit(running_request)
            self.assertIsNotNone(running_job.job_id)
            started.wait(timeout=1.0)

            queued_job = manager.submit(queued_request)
            canceled = manager.cancel(queued_job.job_id)

            self.assertEqual(canceled.status, "canceled")
            self.assertIsNotNone(canceled.error)
            self.assertEqual(canceled.error.code, "job_canceled")
        finally:
            release.set()
            manager.shutdown()

    def test_retries_retryable_job_failure_before_succeeding(self):
        attempts = 0

        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise ServiceError(
                    status_code=502,
                    code="provider_unavailable",
                    message="temporary upstream failure",
                    request_id=request.request_id,
                    retryable=True,
                )

            return AnalyzeResponse(
                request_id=request.request_id or "generated-request-id",
                status="succeeded",
                ticker=request.ticker,
                analysis_date=request.analysis_date.isoformat(),
                selected_analysts=list(request.selected_analysts),
                llm_provider="openai",
                deep_model="gpt-5.4",
                quick_model="gpt-5.4-mini",
                output_language="English",
                final_action="BUY",
                final_decision_text="Recovered after retry.",
                market_summary="Market.",
                sentiment_summary="Sentiment.",
                news_summary="News.",
                fundamentals_summary="Fundamentals.",
                investment_debate_summary="Debate.",
                risk_debate_summary="Risk.",
                reports={
                    "market": "Market report",
                    "sentiment": "Sentiment report",
                    "news": "News report",
                    "fundamentals": "Fundamentals report",
                    "investment_plan": "Investment plan",
                    "trader_plan": "Trader plan",
                    "final_decision": "Final decision",
                },
                investment_debate={
                    "bull_history": "bull",
                    "bear_history": "bear",
                    "history": "history",
                    "current_response": "current",
                    "judge_decision": "judge",
                },
                risk_debate={
                    "aggressive_history": "agg",
                    "conservative_history": "cons",
                    "neutral_history": "neut",
                    "history": "history",
                    "judge_decision": "judge",
                },
                duration_ms=3,
                token_usage={
                    "llm_calls": 1,
                    "tool_calls": 1,
                    "tokens_in": 1,
                    "tokens_out": 1,
                },
            )

        manager = JobManager(execute_analysis, max_workers=1, max_retries=1)
        request = AnalyzeRequest(ticker="NVDA", analysis_date="2026-01-15")

        try:
            submitted_job = manager.submit(request)

            deadline = time.monotonic() + 2.0
            latest = submitted_job
            while time.monotonic() < deadline:
                latest = manager.get_job(submitted_job.job_id)
                if latest.status == "succeeded":
                    break
                time.sleep(0.01)

            self.assertEqual(latest.status, "succeeded")
            self.assertEqual(latest.attempt_count, 2)
            self.assertEqual(attempts, 2)
        finally:
            manager.shutdown()

    def test_fails_after_retry_budget_is_exhausted(self):
        attempts = 0

        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            nonlocal attempts
            attempts += 1
            raise ServiceError(
                status_code=504,
                code="analysis_timeout",
                message="analysis timed out",
                request_id=request.request_id,
                retryable=True,
            )

        manager = JobManager(execute_analysis, max_workers=1, max_retries=1)
        request = AnalyzeRequest(ticker="NVDA", analysis_date="2026-01-15")

        try:
            submitted_job = manager.submit(request)

            deadline = time.monotonic() + 2.0
            latest = submitted_job
            while time.monotonic() < deadline:
                latest = manager.get_job(submitted_job.job_id)
                if latest.status == "failed":
                    break
                time.sleep(0.01)

            self.assertEqual(latest.status, "failed")
            self.assertIsNotNone(latest.error)
            self.assertEqual(latest.error.code, "analysis_timeout")
            self.assertTrue(latest.error.retryable)
            self.assertEqual(latest.attempt_count, 2)
            self.assertEqual(attempts, 2)
        finally:
            manager.shutdown()

    def test_reuses_persisted_job_after_manager_restart(self):
        attempts = 0

        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            nonlocal attempts
            attempts += 1
            return AnalyzeResponse(
                request_id=request.request_id or "generated-request-id",
                status="succeeded",
                ticker=request.ticker,
                analysis_date=request.analysis_date.isoformat(),
                selected_analysts=list(request.selected_analysts),
                llm_provider="openai",
                deep_model="gpt-5.4",
                quick_model="gpt-5.4-mini",
                output_language="English",
                final_action="BUY",
                final_decision_text="Persisted result.",
                market_summary="Market.",
                sentiment_summary="Sentiment.",
                news_summary="News.",
                fundamentals_summary="Fundamentals.",
                investment_debate_summary="Debate.",
                risk_debate_summary="Risk.",
                reports={
                    "market": "Market report",
                    "sentiment": "Sentiment report",
                    "news": "News report",
                    "fundamentals": "Fundamentals report",
                    "investment_plan": "Investment plan",
                    "trader_plan": "Trader plan",
                    "final_decision": "Final decision",
                },
                investment_debate={
                    "bull_history": "bull",
                    "bear_history": "bear",
                    "history": "history",
                    "current_response": "current",
                    "judge_decision": "judge",
                },
                risk_debate={
                    "aggressive_history": "agg",
                    "conservative_history": "cons",
                    "neutral_history": "neut",
                    "history": "history",
                    "judge_decision": "judge",
                },
                duration_ms=5,
                token_usage={
                    "llm_calls": 1,
                    "tool_calls": 1,
                    "tokens_in": 1,
                    "tokens_out": 1,
                },
            )

        request = AnalyzeRequest(
            request_id="req-persisted-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")

            manager = JobManager(
                execute_analysis,
                max_workers=1,
                job_store=SQLiteJobStore(store_path),
            )

            try:
                submitted_job = manager.submit(request)

                deadline = time.monotonic() + 2.0
                latest = submitted_job
                while time.monotonic() < deadline:
                    latest = manager.get_job(submitted_job.job_id)
                    if latest.status == "succeeded":
                        break
                    time.sleep(0.01)

                self.assertEqual(latest.status, "succeeded")
                self.assertEqual(attempts, 1)
            finally:
                manager.shutdown()

            def should_not_run(request: AnalyzeRequest) -> AnalyzeResponse:
                raise AssertionError("persisted job should be reused, not re-executed")

            restarted_manager = JobManager(
                should_not_run,
                max_workers=1,
                job_store=SQLiteJobStore(store_path),
            )

            try:
                reloaded_job = restarted_manager.get_job(submitted_job.job_id)
                self.assertEqual(reloaded_job.status, "succeeded")

                by_request_id = restarted_manager.get_job_by_request_id("req-persisted-1")
                self.assertEqual(by_request_id.job_id, submitted_job.job_id)

                reloaded_result = restarted_manager.get_result(submitted_job.job_id)
                self.assertIsNotNone(reloaded_result.result)
                self.assertEqual(reloaded_result.result.final_action, "BUY")

                reloaded_result_by_request = restarted_manager.get_result_by_request_id(
                    "req-persisted-1"
                )
                self.assertIsNotNone(reloaded_result_by_request.result)
                self.assertEqual(reloaded_result_by_request.result.final_action, "BUY")

                duplicate = restarted_manager.submit(request)
                self.assertEqual(duplicate.job_id, submitted_job.job_id)
                self.assertEqual(attempts, 1)
            finally:
                restarted_manager.shutdown()

    def test_marks_persisted_incomplete_jobs_as_interrupted_on_restart(self):
        request = AnalyzeRequest(
            request_id="req-interrupted-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            store = SQLiteJobStore(store_path)
            store.save_job(
                job_id="job-interrupted-1",
                request_id=request.request_id or "",
                status="running",
                created_at="2026-04-03T00:00:00+00:00",
                started_at="2026-04-03T00:00:01+00:00",
                finished_at=None,
                duration_ms=None,
                attempt_count=1,
                request_payload=request.model_dump(mode="json"),
                result_payload=None,
                error_payload=None,
            )

            manager = JobManager(
                lambda request: (_ for _ in ()).throw(AssertionError("interrupted job should not resume automatically")),
                max_workers=1,
                job_store=SQLiteJobStore(store_path),
            )

            try:
                reloaded_job = manager.get_job("job-interrupted-1")
                self.assertEqual(reloaded_job.status, "failed")
                self.assertIsNotNone(reloaded_job.error)
                self.assertEqual(reloaded_job.error.code, "job_interrupted")
                self.assertTrue(reloaded_job.error.retryable)
            finally:
                manager.shutdown()

    def test_prunes_expired_finished_jobs_and_allows_resubmission(self):
        attempts = 0

        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            nonlocal attempts
            attempts += 1
            return AnalyzeResponse(
                request_id=request.request_id or "generated-request-id",
                status="succeeded",
                ticker=request.ticker,
                analysis_date=request.analysis_date.isoformat(),
                selected_analysts=list(request.selected_analysts),
                llm_provider="openai",
                deep_model="gpt-5.4",
                quick_model="gpt-5.4-mini",
                output_language="English",
                final_action="BUY",
                final_decision_text="Fresh result.",
                market_summary="Market.",
                sentiment_summary="Sentiment.",
                news_summary="News.",
                fundamentals_summary="Fundamentals.",
                investment_debate_summary="Debate.",
                risk_debate_summary="Risk.",
                reports={
                    "market": "Market report",
                    "sentiment": "Sentiment report",
                    "news": "News report",
                    "fundamentals": "Fundamentals report",
                    "investment_plan": "Investment plan",
                    "trader_plan": "Trader plan",
                    "final_decision": "Final decision",
                },
                investment_debate={
                    "bull_history": "bull",
                    "bear_history": "bear",
                    "history": "history",
                    "current_response": "current",
                    "judge_decision": "judge",
                },
                risk_debate={
                    "aggressive_history": "agg",
                    "conservative_history": "cons",
                    "neutral_history": "neut",
                    "history": "history",
                    "judge_decision": "judge",
                },
                duration_ms=5,
                token_usage={
                    "llm_calls": 1,
                    "tool_calls": 1,
                    "tokens_in": 1,
                    "tokens_out": 1,
                },
            )

        request = AnalyzeRequest(
            request_id="req-expired-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            store = SQLiteJobStore(store_path)
            store.save_job(
                job_id="job-expired-1",
                request_id="req-expired-1",
                status="succeeded",
                created_at="2026-04-03T00:00:00+00:00",
                started_at="2026-04-03T00:00:01+00:00",
                finished_at="2026-04-03T00:00:05+00:00",
                duration_ms=5,
                attempt_count=1,
                request_payload=request.model_dump(mode="json"),
                result_payload=self._success_payload_for_request(request),
                error_payload=None,
            )

            manager = JobManager(
                execute_analysis,
                max_workers=1,
                job_store=SQLiteJobStore(store_path),
                retention_seconds=1,
            )

            try:
                with self.assertRaises(KeyError):
                    manager.get_job("job-expired-1")

                submitted = manager.submit(request)
                self.assertNotEqual(submitted.job_id, "job-expired-1")

                deadline = time.monotonic() + 2.0
                latest = submitted
                while time.monotonic() < deadline:
                    latest = manager.get_job(submitted.job_id)
                    if latest.status == "succeeded":
                        break
                    time.sleep(0.01)

                self.assertEqual(latest.status, "succeeded")
                self.assertEqual(attempts, 1)
            finally:
                manager.shutdown()

    def test_deletes_terminal_job_and_allows_request_id_reuse(self):
        attempts = 0

        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            nonlocal attempts
            attempts += 1
            return AnalyzeResponse(
                request_id=request.request_id or "generated-request-id",
                status="succeeded",
                ticker=request.ticker,
                analysis_date=request.analysis_date.isoformat(),
                selected_analysts=list(request.selected_analysts),
                llm_provider="openai",
                deep_model="gpt-5.4",
                quick_model="gpt-5.4-mini",
                output_language="English",
                final_action="BUY",
                final_decision_text="Delete me.",
                market_summary="Market.",
                sentiment_summary="Sentiment.",
                news_summary="News.",
                fundamentals_summary="Fundamentals.",
                investment_debate_summary="Debate.",
                risk_debate_summary="Risk.",
                reports={
                    "market": "Market report",
                    "sentiment": "Sentiment report",
                    "news": "News report",
                    "fundamentals": "Fundamentals report",
                    "investment_plan": "Investment plan",
                    "trader_plan": "Trader plan",
                    "final_decision": "Final decision",
                },
                investment_debate={
                    "bull_history": "bull",
                    "bear_history": "bear",
                    "history": "history",
                    "current_response": "current",
                    "judge_decision": "judge",
                },
                risk_debate={
                    "aggressive_history": "agg",
                    "conservative_history": "cons",
                    "neutral_history": "neut",
                    "history": "history",
                    "judge_decision": "judge",
                },
                duration_ms=5,
                token_usage={
                    "llm_calls": 1,
                    "tool_calls": 1,
                    "tokens_in": 1,
                    "tokens_out": 1,
                },
            )

        request = AnalyzeRequest(
            request_id="req-delete-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            manager = JobManager(
                execute_analysis,
                max_workers=1,
                job_store=SQLiteJobStore(store_path),
            )

            try:
                submitted = manager.submit(request)

                deadline = time.monotonic() + 2.0
                latest = submitted
                while time.monotonic() < deadline:
                    latest = manager.get_job(submitted.job_id)
                    if latest.status == "succeeded":
                        break
                    time.sleep(0.01)

                deleted = manager.delete_job(submitted.job_id)
                self.assertTrue(deleted.deleted)
                self.assertEqual(deleted.job.job_id, submitted.job_id)

                with self.assertRaises(KeyError):
                    manager.get_job(submitted.job_id)

                resubmitted = manager.submit(request)
                self.assertNotEqual(resubmitted.job_id, submitted.job_id)

                deadline = time.monotonic() + 2.0
                latest_resubmitted = resubmitted
                while time.monotonic() < deadline:
                    latest_resubmitted = manager.get_job(resubmitted.job_id)
                    if latest_resubmitted.status == "succeeded":
                        break
                    time.sleep(0.01)

                self.assertEqual(latest_resubmitted.status, "succeeded")
                self.assertEqual(attempts, 2)
            finally:
                manager.shutdown()

    def test_manual_prune_removes_terminal_jobs_without_retention_ttl(self):
        def execute_analysis(request: AnalyzeRequest) -> AnalyzeResponse:
            return AnalyzeResponse(
                request_id=request.request_id or "generated-request-id",
                status="succeeded",
                ticker=request.ticker,
                analysis_date=request.analysis_date.isoformat(),
                selected_analysts=list(request.selected_analysts),
                llm_provider="openai",
                deep_model="gpt-5.4",
                quick_model="gpt-5.4-mini",
                output_language="English",
                final_action="BUY",
                final_decision_text="Prune me.",
                market_summary="Market.",
                sentiment_summary="Sentiment.",
                news_summary="News.",
                fundamentals_summary="Fundamentals.",
                investment_debate_summary="Debate.",
                risk_debate_summary="Risk.",
                reports={
                    "market": "Market report",
                    "sentiment": "Sentiment report",
                    "news": "News report",
                    "fundamentals": "Fundamentals report",
                    "investment_plan": "Investment plan",
                    "trader_plan": "Trader plan",
                    "final_decision": "Final decision",
                },
                investment_debate={
                    "bull_history": "bull",
                    "bear_history": "bear",
                    "history": "history",
                    "current_response": "current",
                    "judge_decision": "judge",
                },
                risk_debate={
                    "aggressive_history": "agg",
                    "conservative_history": "cons",
                    "neutral_history": "neut",
                    "history": "history",
                    "judge_decision": "judge",
                },
                duration_ms=5,
                token_usage={
                    "llm_calls": 1,
                    "tool_calls": 1,
                    "tokens_in": 1,
                    "tokens_out": 1,
                },
            )

        manager = JobManager(execute_analysis, max_workers=1, retention_seconds=0)
        request = AnalyzeRequest(
            request_id="req-prune-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        try:
            submitted = manager.submit(request)

            deadline = time.monotonic() + 2.0
            latest = submitted
            while time.monotonic() < deadline:
                latest = manager.get_job(submitted.job_id)
                if latest.status == "succeeded":
                    break
                time.sleep(0.01)

            self.assertEqual(latest.status, "succeeded")

            pruned = manager.prune_jobs(0)
            self.assertEqual(pruned.pruned_count, 1)
            self.assertEqual(pruned.older_than_seconds, 0)
            self.assertEqual(pruned.remaining_jobs_total, 0)

            with self.assertRaises(KeyError):
                manager.get_job(submitted.job_id)
        finally:
            manager.shutdown()

    def test_sqlite_dispatch_manager_pushes_webhook_for_queued_cancel(self):
        with tempfile.TemporaryDirectory() as temp_dir, WebhookCaptureServer() as webhook:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            manager = SQLiteQueueJobManager(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
                result_webhook_notifier=ResultWebhookNotifier(
                    config=ResultWebhookConfig(
                        webhook_url=webhook.url,
                        timeout_seconds=1,
                    ),
                    report_artifact_manager=JobReportArtifactManager(temp_dir),
                ),
            )
            request = AnalyzeRequest(
                request_id="req-sqlite-cancel-webhook-1",
                ticker="NVDA",
                analysis_date="2026-01-15",
            )

            submitted = manager.submit(request)
            canceled = manager.cancel(submitted.job_id)

            self.assertEqual(canceled.status, "canceled")
            deliveries = webhook.wait_for_requests(timeout=2.0)
            self.assertEqual(len(deliveries), 1)
            payload = deliveries[0]["payload"]
            self.assertEqual(payload["event"], "job_terminal")
            self.assertEqual(payload["projection"]["request_id"], "req-sqlite-cancel-webhook-1")
            self.assertEqual(payload["projection"]["tradingagents_status"], "canceled")
            self.assertEqual(payload["projection"]["error_code"], "job_canceled")
            self.assertEqual(
                payload["projection"]["report_uri"],
                "/jobs/by-request/req-sqlite-cancel-webhook-1/report",
            )
            self.assertEqual(
                payload["projection"]["result_uri"],
                "/jobs/by-request/req-sqlite-cancel-webhook-1/result",
            )
            self.assertIsNone(payload["projection"]["result_payload"])

    def test_sqlite_dispatch_worker_pushes_webhook_on_success(self):
        with tempfile.TemporaryDirectory() as temp_dir, WebhookCaptureServer() as webhook:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            manager = SQLiteQueueJobManager(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
            )
            worker = SQLiteQueueWorker(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
                process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                poll_interval_ms=25,
                result_webhook_notifier=ResultWebhookNotifier(
                    config=ResultWebhookConfig(
                        webhook_url=webhook.url,
                        timeout_seconds=1,
                    ),
                    report_artifact_manager=JobReportArtifactManager(temp_dir),
                ),
            )
            request = AnalyzeRequest(
                request_id="req-sqlite-worker-webhook-1",
                ticker="NVDA",
                analysis_date="2026-01-15",
            )

            submitted = manager.submit(request)
            self.assertEqual(submitted.status, "queued")
            self.assertTrue(worker.process_next_job())

            deliveries = webhook.wait_for_requests(timeout=2.0)
            self.assertEqual(len(deliveries), 1)
            payload = deliveries[0]["payload"]
            self.assertEqual(payload["event"], "job_terminal")
            self.assertEqual(payload["projection"]["request_id"], "req-sqlite-worker-webhook-1")
            self.assertEqual(payload["projection"]["tradingagents_status"], "succeeded")
            self.assertEqual(payload["projection"]["final_action"], "BUY")
            self.assertEqual(
                payload["projection"]["report_uri"],
                "/jobs/by-request/req-sqlite-worker-webhook-1/report",
            )
            self.assertEqual(
                payload["projection"]["result_uri"],
                "/jobs/by-request/req-sqlite-worker-webhook-1/result",
            )
            self.assertIsNone(payload["projection"]["result_payload"])

    def test_process_backend_collects_successful_result(self):
        manager = JobManager(
            lambda request: (_ for _ in ()).throw(AssertionError("thread executor should not run")),
            max_workers=1,
            execution_backend="process",
            process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
        )
        request = AnalyzeRequest(
            request_id="req-process-success-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        try:
            submitted = manager.submit(request)

            deadline = time.monotonic() + 5.0
            latest = submitted
            while time.monotonic() < deadline:
                latest = manager.get_job(submitted.job_id)
                if latest.status == "succeeded":
                    break
                time.sleep(0.01)

            self.assertEqual(latest.status, "succeeded")
            result = manager.get_result(submitted.job_id)
            self.assertIsNotNone(result.result)
            self.assertEqual(result.result.final_action, "BUY")
            self.assertEqual(result.result.request_id, "req-process-success-1")
        finally:
            manager.shutdown()

    def test_process_backend_enforces_timeout(self):
        manager = JobManager(
            lambda request: (_ for _ in ()).throw(AssertionError("thread executor should not run")),
            max_workers=1,
            execution_backend="process",
            job_timeout_seconds=1,
            process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
        )
        request = AnalyzeRequest(
            request_id="req-process-timeout-1",
            ticker="SLEEP",
            analysis_date="2026-01-15",
        )

        try:
            submitted = manager.submit(request)

            deadline = time.monotonic() + 5.0
            latest = submitted
            while time.monotonic() < deadline:
                latest = manager.get_job(submitted.job_id)
                if latest.status == "failed":
                    break
                time.sleep(0.01)

            self.assertEqual(latest.status, "failed")
            self.assertIsNotNone(latest.error)
            self.assertEqual(latest.error.code, "analysis_timeout")
            self.assertTrue(latest.error.retryable)
            self.assertEqual(latest.attempt_count, 1)
        finally:
            manager.shutdown()

    def test_process_backend_can_cancel_running_job(self):
        manager = JobManager(
            lambda request: (_ for _ in ()).throw(AssertionError("thread executor should not run")),
            max_workers=1,
            execution_backend="process",
            process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
        )
        request = AnalyzeRequest(
            request_id="req-process-cancel-1",
            ticker="SLEEP",
            analysis_date="2026-01-15",
        )

        try:
            submitted = manager.submit(request)

            deadline = time.monotonic() + 5.0
            running = submitted
            while time.monotonic() < deadline:
                running = manager.get_job(submitted.job_id)
                if running.status == "running":
                    break
                time.sleep(0.01)

            self.assertEqual(running.status, "running")

            canceled = manager.cancel(submitted.job_id)
            self.assertEqual(canceled.status, "canceled")
            self.assertIsNotNone(canceled.error)
            self.assertEqual(canceled.error.code, "job_canceled")

            deadline = time.monotonic() + 5.0
            latest = canceled
            while time.monotonic() < deadline:
                latest = manager.get_job(submitted.job_id)
                if latest.status == "canceled":
                    break
                time.sleep(0.01)

            self.assertEqual(latest.status, "canceled")
        finally:
            manager.shutdown()

    def test_sqlite_dispatch_worker_processes_queued_job(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            manager = SQLiteQueueJobManager(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
            )
            worker = SQLiteQueueWorker(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
                process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                poll_interval_ms=25,
            )
            request = AnalyzeRequest(
                request_id="req-sqlite-worker-success-1",
                ticker="NVDA",
                analysis_date="2026-01-15",
            )

            submitted = manager.submit(request)
            self.assertEqual(submitted.status, "queued")

            processed = worker.process_next_job()
            self.assertTrue(processed)

            latest = manager.get_job(submitted.job_id)
            self.assertEqual(latest.status, "succeeded")
            result = manager.get_result(submitted.job_id)
            self.assertIsNotNone(result.result)
            self.assertEqual(result.result.final_action, "BUY")

    def test_sqlite_dispatch_worker_enforces_timeout(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            manager = SQLiteQueueJobManager(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
            )
            worker = SQLiteQueueWorker(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
                job_timeout_seconds=1,
                process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                poll_interval_ms=25,
            )
            request = AnalyzeRequest(
                request_id="req-sqlite-worker-timeout-1",
                ticker="SLEEP",
                analysis_date="2026-01-15",
            )

            submitted = manager.submit(request)
            self.assertEqual(submitted.status, "queued")

            processed = worker.process_next_job()
            self.assertTrue(processed)

            latest = manager.get_job(submitted.job_id)
            self.assertEqual(latest.status, "failed")
            self.assertIsNotNone(latest.error)
            self.assertEqual(latest.error.code, "analysis_timeout")

    def test_sqlite_dispatch_worker_can_cancel_running_job(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            manager = SQLiteQueueJobManager(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
            )
            worker = SQLiteQueueWorker(
                job_store=SQLiteJobStore(store_path),
                execution_backend="process",
                process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                poll_interval_ms=25,
            )
            request = AnalyzeRequest(
                request_id="req-sqlite-worker-cancel-1",
                ticker="SLEEP",
                analysis_date="2026-01-15",
            )

            submitted = manager.submit(request)
            worker_thread = threading.Thread(target=worker.process_next_job)
            worker_thread.start()

            deadline = time.monotonic() + 5.0
            latest = submitted
            while time.monotonic() < deadline:
                latest = manager.get_job(submitted.job_id)
                if latest.status == "running":
                    break
                time.sleep(0.01)

            self.assertEqual(latest.status, "running")

            canceled = manager.cancel(submitted.job_id)
            self.assertEqual(canceled.status, "canceled")
            self.assertIsNotNone(canceled.error)
            self.assertEqual(canceled.error.code, "job_canceled")

            worker_thread.join(timeout=5.0)
            self.assertFalse(worker_thread.is_alive())

            latest = manager.get_job(submitted.job_id)
            self.assertEqual(latest.status, "canceled")

    def test_sqlite_worker_reconciles_stale_running_jobs_on_startup(self):
        request = AnalyzeRequest(
            request_id="req-sqlite-interrupted-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            store = SQLiteJobStore(store_path)
            store.save_job(
                job_id="job-sqlite-interrupted-1",
                request_id=request.request_id or "",
                status="running",
                created_at="2026-04-03T00:00:00+00:00",
                started_at="2026-04-03T00:00:01+00:00",
                finished_at=None,
                duration_ms=None,
                attempt_count=1,
                request_payload=request.model_dump(mode="json"),
                result_payload=None,
                error_payload=None,
            )
            store.save_job(
                job_id="job-sqlite-queued-1",
                request_id="req-sqlite-queued-1",
                status="queued",
                created_at="2026-04-03T00:00:10+00:00",
                started_at=None,
                finished_at=None,
                duration_ms=None,
                attempt_count=0,
                request_payload=AnalyzeRequest(
                    request_id="req-sqlite-queued-1",
                    ticker="MSFT",
                    analysis_date="2026-01-15",
                ).model_dump(mode="json"),
                result_payload=None,
                error_payload=None,
            )

            SQLiteQueueWorker(
                job_store=SQLiteJobStore(store_path),
                reconcile_running_jobs=True,
                poll_interval_ms=25,
            )

            interrupted = store.get_job("job-sqlite-interrupted-1")
            self.assertIsNotNone(interrupted)
            self.assertEqual(interrupted.status, "failed")
            self.assertIsNotNone(interrupted.error_payload)
            self.assertEqual(interrupted.error_payload["code"], "job_interrupted")

            queued = store.get_job("job-sqlite-queued-1")
            self.assertIsNotNone(queued)
            self.assertEqual(queued.status, "queued")

    def test_redis_dispatch_manager_enqueues_job_for_worker(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            fake_queue = self._FakeJobQueue()
            manager = RedisQueueJobManager(
                job_store=SQLiteJobStore(store_path),
                job_queue=fake_queue,
                execution_backend="process",
            )
            request = AnalyzeRequest(
                request_id="req-redis-success-1",
                ticker="NVDA",
                analysis_date="2026-01-15",
            )

            submitted = manager.submit(request)
            self.assertEqual(submitted.status, "queued")
            self.assertEqual(fake_queue.items, [submitted.job_id])

    def test_redis_dispatch_worker_processes_queued_job(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            fake_queue = self._FakeJobQueue()
            manager = RedisQueueJobManager(
                job_store=SQLiteJobStore(store_path),
                job_queue=fake_queue,
                execution_backend="process",
            )
            worker = RedisQueueWorker(
                job_store=SQLiteJobStore(store_path),
                job_queue=fake_queue,
                execution_backend="process",
                process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                poll_interval_ms=25,
            )
            request = AnalyzeRequest(
                request_id="req-redis-worker-success-1",
                ticker="NVDA",
                analysis_date="2026-01-15",
            )

            submitted = manager.submit(request)
            self.assertEqual(submitted.status, "queued")
            self.assertTrue(worker.process_next_job())

            latest = manager.get_job(submitted.job_id)
            self.assertEqual(latest.status, "succeeded")
            result = manager.get_result(submitted.job_id)
            self.assertIsNotNone(result.result)
            self.assertEqual(result.result.final_action, "BUY")

    def test_redis_dispatch_worker_processes_queued_job_with_remote_store(self):
        fake_redis = FakeRedis()
        queue_name = "tradingagents:jobs:test-remote-success"
        manager = RedisQueueJobManager(
            job_store=RedisJobStore(
                fake_redis,
                namespace=queue_name,
                description="fake-redis",
            ),
            job_queue=RedisJobQueue(fake_redis, queue_name),
            metrics_store=RedisMetricsStore(
                fake_redis,
                namespace=queue_name,
                history_size=10,
            ),
            execution_backend="process",
        )
        worker = RedisQueueWorker(
            job_store=RedisJobStore(
                fake_redis,
                namespace=queue_name,
                description="fake-redis",
            ),
            job_queue=RedisJobQueue(fake_redis, queue_name),
            metrics_store=RedisMetricsStore(
                fake_redis,
                namespace=queue_name,
                history_size=10,
            ),
            execution_backend="process",
            process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
            poll_interval_ms=25,
        )
        request = AnalyzeRequest(
            request_id="req-redis-remote-worker-success-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        submitted = manager.submit(request)
        self.assertEqual(submitted.status, "queued")
        self.assertTrue(worker.process_next_job())

        latest = manager.get_job(submitted.job_id)
        self.assertEqual(latest.status, "succeeded")
        result = manager.get_result(submitted.job_id)
        self.assertIsNotNone(result.result)
        self.assertEqual(result.result.final_action, "BUY")
        by_request = manager.get_job_by_request_id(request.request_id or "")
        self.assertEqual(by_request.job_id, submitted.job_id)

    def test_redis_dispatch_worker_skips_canceled_queued_job(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = os.path.join(temp_dir, "jobs.sqlite3")
            fake_queue = self._FakeJobQueue()
            manager = RedisQueueJobManager(
                job_store=SQLiteJobStore(store_path),
                job_queue=fake_queue,
                execution_backend="process",
            )
            worker = RedisQueueWorker(
                job_store=SQLiteJobStore(store_path),
                job_queue=fake_queue,
                execution_backend="process",
                process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                poll_interval_ms=25,
            )
            request = AnalyzeRequest(
                request_id="req-redis-worker-cancel-1",
                ticker="NVDA",
                analysis_date="2026-01-15",
            )

            submitted = manager.submit(request)
            canceled = manager.cancel(submitted.job_id)
            self.assertEqual(canceled.status, "canceled")
            self.assertTrue(worker.process_next_job())

            latest = manager.get_job(submitted.job_id)
            self.assertEqual(latest.status, "canceled")

    def test_redis_worker_reconciles_stale_running_jobs_on_startup(self):
        fake_redis = FakeRedis()
        queue_name = "tradingagents:jobs:test-remote-reconcile"
        store = RedisJobStore(
            fake_redis,
            namespace=queue_name,
            description="fake-redis",
        )
        request = AnalyzeRequest(
            request_id="req-redis-interrupted-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )
        store.save_job(
            job_id="job-redis-interrupted-1",
            request_id=request.request_id or "",
            status="running",
            created_at="2026-04-03T00:00:00+00:00",
            started_at="2026-04-03T00:00:01+00:00",
            finished_at=None,
            duration_ms=None,
            attempt_count=1,
            request_payload=request.model_dump(mode="json"),
            result_payload=None,
            error_payload=None,
        )
        store.save_job(
            job_id="job-redis-queued-1",
            request_id="req-redis-queued-1",
            status="queued",
            created_at="2026-04-03T00:00:10+00:00",
            started_at=None,
            finished_at=None,
            duration_ms=None,
            attempt_count=0,
            request_payload=request.model_dump(mode="json"),
            result_payload=None,
            error_payload=None,
        )

        RedisQueueWorker(
            job_store=RedisJobStore(
                fake_redis,
                namespace=queue_name,
                description="fake-redis",
            ),
            job_queue=RedisJobQueue(fake_redis, queue_name),
            metrics_store=RedisMetricsStore(
                fake_redis,
                namespace=queue_name,
                history_size=10,
            ),
            execution_backend="process",
            reconcile_running_jobs=True,
        )

        interrupted = store.get_job("job-redis-interrupted-1")
        self.assertIsNotNone(interrupted)
        self.assertEqual(interrupted.status, "failed")
        self.assertIsNotNone(interrupted.error_payload)
        self.assertEqual(interrupted.error_payload["code"], "job_interrupted")

        queued = store.get_job("job-redis-queued-1")
        self.assertIsNotNone(queued)
        self.assertEqual(queued.status, "queued")

    def test_redis_worker_requeues_expired_leases_before_delivery_budget_is_exhausted(self):
        fake_redis = FakeRedis()
        queue_name = "tradingagents:jobs:test-remote-requeue"
        queue = RedisJobQueue(fake_redis, queue_name)
        store = RedisJobStore(
            fake_redis,
            namespace=queue_name,
            description="fake-redis",
        )
        metrics = RedisMetricsStore(
            fake_redis,
            namespace=queue_name,
            history_size=10,
        )
        manager = RedisQueueJobManager(
            job_store=store,
            job_queue=queue,
            metrics_store=metrics,
            execution_backend="process",
        )
        worker = RedisQueueWorker(
            job_store=store,
            job_queue=queue,
            metrics_store=metrics,
            execution_backend="process",
            max_delivery_attempts=2,
            visibility_timeout_seconds=1,
            process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
            poll_interval_ms=25,
        )
        request = AnalyzeRequest(
            request_id="req-redis-requeue-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        created = store.create_job(
            job_id="job-redis-requeue-1",
            request_id=request.request_id or "",
            created_at="2026-04-03T00:00:00+00:00",
            request_payload=request.model_dump(mode="json"),
        )
        queue.enqueue(created.job_id)
        claimed = queue.dequeue(lease_seconds=1)
        self.assertEqual(claimed, created.job_id)
        started = store.start_job(created.job_id, "2026-04-03T00:00:01+00:00")
        self.assertIsNotNone(started)

        worker._reconcile_expired_jobs(now_timestamp=time.time() + 5)

        requeued = store.get_job(created.job_id)
        self.assertIsNotNone(requeued)
        self.assertEqual(requeued.status, "queued")
        self.assertEqual(queue.stats().ready_depth, 1)
        self.assertEqual(queue.stats().inflight_depth, 0)

        snapshot = metrics.snapshot(
            service="TradingAgents Service",
            version="0.0.0-test",
            concurrency_limit=2,
            job_execution_backend="process",
            job_workers=1,
            job_max_retries=0,
            job_timeout_seconds=1,
            job_retention_seconds=0,
            job_status_counts=manager.status_counts(),
            jobs_total=manager.total_jobs(),
            queue_metrics=manager.queue_metrics(),
        )
        self.assertEqual(snapshot.queue_metrics.ready_depth, 1)
        self.assertEqual(snapshot.queue_metrics.reclaimed_total, 1)
        self.assertEqual(snapshot.queue_metrics.dead_lettered_total, 0)

    def test_redis_worker_dead_letters_expired_leases_after_delivery_budget_is_exhausted(self):
        fake_redis = FakeRedis()
        queue_name = "tradingagents:jobs:test-remote-dead-letter"
        queue = RedisJobQueue(fake_redis, queue_name)
        store = RedisJobStore(
            fake_redis,
            namespace=queue_name,
            description="fake-redis",
        )
        metrics = RedisMetricsStore(
            fake_redis,
            namespace=queue_name,
            history_size=10,
        )
        manager = RedisQueueJobManager(
            job_store=store,
            job_queue=queue,
            metrics_store=metrics,
            execution_backend="process",
        )
        worker = RedisQueueWorker(
            job_store=store,
            job_queue=queue,
            metrics_store=metrics,
            execution_backend="process",
            max_delivery_attempts=1,
            visibility_timeout_seconds=1,
            process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
            poll_interval_ms=25,
        )
        request = AnalyzeRequest(
            request_id="req-redis-dead-letter-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        created = store.create_job(
            job_id="job-redis-dead-letter-1",
            request_id=request.request_id or "",
            created_at="2026-04-03T00:00:00+00:00",
            request_payload=request.model_dump(mode="json"),
        )
        queue.enqueue(created.job_id)
        claimed = queue.dequeue(lease_seconds=1)
        self.assertEqual(claimed, created.job_id)
        started = store.start_job(created.job_id, "2026-04-03T00:00:01+00:00")
        self.assertIsNotNone(started)

        worker._reconcile_expired_jobs(now_timestamp=time.time() + 5)

        failed = store.get_job(created.job_id)
        self.assertIsNotNone(failed)
        self.assertEqual(failed.status, "failed")
        self.assertIsNotNone(failed.error_payload)
        self.assertEqual(failed.error_payload["code"], "job_dead_lettered")
        self.assertEqual(queue.stats().dead_letter_depth, 1)
        self.assertEqual(queue.stats().ready_depth, 0)

        snapshot = metrics.snapshot(
            service="TradingAgents Service",
            version="0.0.0-test",
            concurrency_limit=2,
            job_execution_backend="process",
            job_workers=1,
            job_max_retries=0,
            job_timeout_seconds=1,
            job_retention_seconds=0,
            job_status_counts=manager.status_counts(),
            jobs_total=manager.total_jobs(),
            queue_metrics=manager.queue_metrics(),
        )
        self.assertEqual(snapshot.queue_metrics.dead_letter_depth, 1)
        self.assertEqual(snapshot.queue_metrics.reclaimed_total, 0)
        self.assertEqual(snapshot.queue_metrics.dead_lettered_total, 1)

    def test_redis_dispatch_manager_lists_and_retries_dead_lettered_job(self):
        fake_redis = FakeRedis()
        queue_name = "tradingagents:jobs:test-manager-dead-letter"
        queue = RedisJobQueue(fake_redis, queue_name)
        store = RedisJobStore(
            fake_redis,
            namespace=queue_name,
            description="fake-redis",
        )
        manager = RedisQueueJobManager(
            job_store=store,
            job_queue=queue,
            metrics_store=RedisMetricsStore(
                fake_redis,
                namespace=queue_name,
                history_size=10,
            ),
            execution_backend="process",
        )
        request = AnalyzeRequest(
            request_id="req-manager-dead-letter-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        created = store.create_job(
            job_id="job-manager-dead-letter-1",
            request_id=request.request_id or "",
            created_at="2026-04-03T00:00:00+00:00",
            request_payload=request.model_dump(mode="json"),
        )
        failed = store.dead_letter_job(
            job_id=created.job_id,
            finished_at="2026-04-03T00:00:05+00:00",
            duration_ms=5000,
            error_payload={
                "code": "provider_unavailable",
                "message": "temporary upstream failure",
                "retryable": True,
            },
        )
        self.assertIsNotNone(failed)
        queue.dead_letter(
            created.job_id,
            reason_code="provider_unavailable",
            reason_message="temporary upstream failure",
            dead_lettered_at="2026-04-03T00:00:05+00:00",
            delivery_count=2,
        )

        listing = manager.list_dead_letters(limit=20)
        self.assertEqual(listing.total, 1)
        self.assertEqual(len(listing.items), 1)
        self.assertEqual(listing.items[0].job_id, created.job_id)
        self.assertEqual(listing.items[0].reason_code, "provider_unavailable")
        self.assertEqual(listing.items[0].delivery_count, 2)
        self.assertIsNotNone(listing.items[0].job)
        self.assertEqual(listing.items[0].job.status, "failed")

        retried = manager.retry_dead_letter(created.job_id)
        self.assertEqual(retried.status, "queued")
        self.assertEqual(queue.stats().dead_letter_depth, 0)
        self.assertEqual(queue.stats().ready_depth, 1)

        refreshed = store.get_job(created.job_id)
        self.assertIsNotNone(refreshed)
        self.assertEqual(refreshed.status, "queued")
        self.assertIsNone(refreshed.error_payload)

    def test_redis_dispatch_prune_clears_dead_letter_metadata(self):
        fake_redis = FakeRedis()
        queue_name = "tradingagents:jobs:test-manager-prune-dead-letter"
        queue = RedisJobQueue(fake_redis, queue_name)
        store = RedisJobStore(
            fake_redis,
            namespace=queue_name,
            description="fake-redis",
        )
        manager = RedisQueueJobManager(
            job_store=store,
            job_queue=queue,
            metrics_store=RedisMetricsStore(
                fake_redis,
                namespace=queue_name,
                history_size=10,
            ),
            execution_backend="process",
        )
        request = AnalyzeRequest(
            request_id="req-manager-prune-dead-letter-1",
            ticker="NVDA",
            analysis_date="2026-01-15",
        )

        created = store.create_job(
            job_id="job-manager-prune-dead-letter-1",
            request_id=request.request_id or "",
            created_at="2026-04-03T00:00:00+00:00",
            request_payload=request.model_dump(mode="json"),
        )
        dead_lettered = store.dead_letter_job(
            job_id=created.job_id,
            finished_at="2026-04-03T00:00:05+00:00",
            duration_ms=5000,
            error_payload={
                "code": "provider_unavailable",
                "message": "temporary upstream failure",
                "retryable": True,
            },
        )
        self.assertIsNotNone(dead_lettered)
        queue.dead_letter(
            created.job_id,
            reason_code="provider_unavailable",
            reason_message="temporary upstream failure",
            dead_lettered_at="2026-04-03T00:00:05+00:00",
            delivery_count=2,
        )

        pruned = manager.prune_jobs(older_than_seconds=0)
        self.assertEqual(pruned.pruned_count, 1)
        self.assertEqual(queue.stats().dead_letter_depth, 0)
        self.assertIsNone(store.get_job(created.job_id))

    def _success_payload_for_request(self, request: AnalyzeRequest) -> dict:
        return {
            "request_id": request.request_id or "generated-request-id",
            "status": "succeeded",
            "ticker": request.ticker,
            "analysis_date": request.analysis_date.isoformat(),
            "selected_analysts": list(request.selected_analysts),
            "llm_provider": "openai",
            "deep_model": "gpt-5.4",
            "quick_model": "gpt-5.4-mini",
            "output_language": "English",
            "final_action": "BUY",
            "final_decision_text": "Persisted result.",
            "market_summary": "Market.",
            "sentiment_summary": "Sentiment.",
            "news_summary": "News.",
            "fundamentals_summary": "Fundamentals.",
            "investment_debate_summary": "Debate.",
            "risk_debate_summary": "Risk.",
            "reports": {
                "market": "Market report",
                "sentiment": "Sentiment report",
                "news": "News report",
                "fundamentals": "Fundamentals report",
                "investment_plan": "Investment plan",
                "trader_plan": "Trader plan",
                "final_decision": "Final decision",
            },
            "investment_debate": {
                "bull_history": "bull",
                "bear_history": "bear",
                "history": "history",
                "current_response": "current",
                "judge_decision": "judge",
            },
            "risk_debate": {
                "aggressive_history": "agg",
                "conservative_history": "cons",
                "neutral_history": "neut",
                "history": "history",
                "judge_decision": "judge",
            },
            "duration_ms": 5,
            "token_usage": {
                "llm_calls": 1,
                "tool_calls": 1,
                "tokens_in": 1,
                "tokens_out": 1,
            },
        }