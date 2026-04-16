import unittest
import tempfile
import os


try:
    from tradingagents.service.observability import MetricsStore
    from tradingagents.service.redis_metrics import RedisMetricsStore
    from tradingagents.service.sqlite_metrics import SQLiteMetricsStore
    from tradingagents.service.schemas import JobStatusCounts, QueueMetrics
    from tests.redis_test_utils import FakeRedis

    METRICS_AVAILABLE = True
    METRICS_IMPORT_ERROR = None
except ModuleNotFoundError as exc:
    METRICS_AVAILABLE = False
    METRICS_IMPORT_ERROR = str(exc)


@unittest.skipUnless(
    METRICS_AVAILABLE,
    f"service metrics tests require optional service dependencies: {METRICS_IMPORT_ERROR}",
)
class ServiceMetricsTests(unittest.TestCase):
    def test_metrics_snapshot_tracks_latency_tokens_and_errors(self):
        metrics = MetricsStore(history_size=10)

        metrics.record_analysis_started("sync")
        metrics.record_analysis_succeeded(
            "sync",
            120,
            {
                "llm_calls": 2,
                "tool_calls": 3,
                "tokens_in": 40,
                "tokens_out": 60,
            },
        )
        metrics.record_analysis_started("job")
        metrics.record_analysis_failed("job", 240, "provider_unavailable")
        metrics.record_busy_rejection("sync_capacity_reached")
        metrics.record_job_submitted()

        snapshot = metrics.snapshot(
            service="TradingAgents Service",
            version="0.0.0-test",
            concurrency_limit=2,
            job_execution_backend="process",
            job_workers=3,
            job_max_retries=1,
            job_timeout_seconds=30,
            job_retention_seconds=3600,
            job_status_counts=JobStatusCounts(queued=1, running=0, succeeded=1, failed=1, canceled=0),
            jobs_total=2,
        )

        self.assertEqual(snapshot.analyze_requests_total, 2)
        self.assertEqual(snapshot.analyze_requests_succeeded, 1)
        self.assertEqual(snapshot.analyze_requests_failed, 1)
        self.assertEqual(snapshot.analyze_busy_rejections, 1)
        self.assertEqual(snapshot.jobs_submitted_total, 1)
        self.assertEqual(snapshot.job_execution_backend, "process")
        self.assertEqual(snapshot.job_max_retries, 1)
        self.assertEqual(snapshot.job_timeout_seconds, 30)
        self.assertEqual(snapshot.job_retention_seconds, 3600)
        self.assertEqual(snapshot.job_retries_total, 0)
        self.assertEqual(snapshot.jobs_pruned_total, 0)
        self.assertEqual(snapshot.latency_ms.p50_ms, 120)
        self.assertEqual(snapshot.latency_ms.p95_ms, 240)
        self.assertEqual(snapshot.token_usage_totals.tokens_out, 60)
        self.assertEqual(snapshot.error_counts["provider_unavailable"], 1)
        self.assertEqual(snapshot.error_counts["sync_capacity_reached"], 1)

    def test_metrics_snapshot_tracks_job_retries(self):
        metrics = MetricsStore(history_size=5)

        metrics.record_job_submitted()
        metrics.record_job_retry()
        metrics.record_job_retry()
        metrics.record_jobs_pruned(3)

        snapshot = metrics.snapshot(
            service="TradingAgents Service",
            version="0.0.0-test",
            concurrency_limit=2,
            job_execution_backend="thread",
            job_workers=1,
            job_max_retries=2,
            job_timeout_seconds=0,
            job_retention_seconds=120,
            job_status_counts=JobStatusCounts(running=1),
            jobs_total=1,
        )

        self.assertEqual(snapshot.jobs_submitted_total, 1)
        self.assertEqual(snapshot.job_retries_total, 2)
        self.assertEqual(snapshot.job_execution_backend, "thread")
        self.assertEqual(snapshot.job_max_retries, 2)
        self.assertEqual(snapshot.job_timeout_seconds, 0)
        self.assertEqual(snapshot.job_retention_seconds, 120)
        self.assertEqual(snapshot.jobs_pruned_total, 3)

    def test_metrics_snapshot_tracks_queue_telemetry(self):
        metrics = MetricsStore(history_size=5)

        metrics.record_queue_claimed(120)
        metrics.record_queue_claimed(240)
        metrics.record_queue_reclaimed(2)
        metrics.record_jobs_dead_lettered(1)

        snapshot = metrics.snapshot(
            service="TradingAgents Service",
            version="0.0.0-test",
            concurrency_limit=2,
            job_execution_backend="process",
            job_workers=1,
            job_max_retries=1,
            job_timeout_seconds=30,
            job_retention_seconds=120,
            job_status_counts=JobStatusCounts(queued=2, running=1, failed=1),
            jobs_total=4,
            queue_metrics=QueueMetrics(
                ready_depth=2,
                inflight_depth=1,
                dead_letter_depth=1,
                oldest_ready_age_seconds=15.5,
            ),
        )

        self.assertEqual(snapshot.queue_metrics.ready_depth, 2)
        self.assertEqual(snapshot.queue_metrics.inflight_depth, 1)
        self.assertEqual(snapshot.queue_metrics.dead_letter_depth, 1)
        self.assertEqual(snapshot.queue_metrics.oldest_ready_age_seconds, 15.5)
        self.assertEqual(snapshot.queue_metrics.reclaimed_total, 2)
        self.assertEqual(snapshot.queue_metrics.dead_lettered_total, 1)
        self.assertEqual(snapshot.queue_metrics.claim_latency_ms.samples, 2)
        self.assertEqual(snapshot.queue_metrics.claim_latency_ms.p50_ms, 120)
        self.assertEqual(snapshot.queue_metrics.claim_latency_ms.p95_ms, 240)

    def test_prometheus_text_exposes_external_scrape_format(self):
        metrics = MetricsStore(history_size=5)

        metrics.record_analysis_started("sync")
        metrics.record_analysis_succeeded(
            "sync",
            120,
            {
                "llm_calls": 2,
                "tool_calls": 1,
                "tokens_in": 20,
                "tokens_out": 30,
            },
        )
        metrics.record_analysis_started("job")
        metrics.record_analysis_failed("job", 240, "provider_unavailable")
        metrics.record_job_submitted()

        payload = metrics.prometheus_text(
            service="TradingAgents Service",
            version="0.0.0-test",
            concurrency_limit=2,
            job_execution_backend="process",
            job_workers=1,
            job_max_retries=1,
            job_timeout_seconds=30,
            job_retention_seconds=120,
            job_status_counts=JobStatusCounts(queued=1, failed=1),
            jobs_total=2,
        )

        self.assertIn("# TYPE tradingagents_service_info gauge", payload)
        self.assertIn(
            'tradingagents_service_info{job_execution_backend="process",service="TradingAgents Service",version="0.0.0-test"} 1',
            payload,
        )
        self.assertIn("tradingagents_analyze_requests_total 2", payload)
        self.assertIn('tradingagents_queue_depth{state="ready"} 0', payload)
        self.assertIn("tradingagents_queue_reclaimed_total 0", payload)
        self.assertIn('tradingagents_job_status{status="queued"} 1', payload)
        self.assertIn('tradingagents_error_total{code="provider_unavailable"} 1', payload)

    def test_sqlite_metrics_store_persists_shared_counters(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = os.path.join(temp_dir, "metrics.sqlite3")
            metrics = SQLiteMetricsStore(path, history_size=5)

            metrics.record_analysis_started("sync")
            metrics.record_analysis_succeeded(
                "sync",
                120,
                {
                    "llm_calls": 2,
                    "tool_calls": 1,
                    "tokens_in": 20,
                    "tokens_out": 30,
                },
            )
            metrics.record_analysis_started("job")
            metrics.record_analysis_failed("job", 240, "provider_unavailable")
            metrics.record_busy_rejection("sync_capacity_reached")
            metrics.record_job_submitted()
            metrics.record_job_retry()
            metrics.record_jobs_pruned(2)

            snapshot = SQLiteMetricsStore(path, history_size=5).snapshot(
                service="TradingAgents Service",
                version="0.0.0-test",
                concurrency_limit=2,
                job_execution_backend="process",
                job_workers=1,
                job_max_retries=1,
                job_timeout_seconds=30,
                job_retention_seconds=120,
                job_status_counts=JobStatusCounts(queued=1, succeeded=1, failed=1),
                jobs_total=3,
            )

            self.assertEqual(snapshot.analyze_requests_total, 2)
            self.assertEqual(snapshot.analyze_requests_succeeded, 1)
            self.assertEqual(snapshot.analyze_requests_failed, 1)
            self.assertEqual(snapshot.analyze_busy_rejections, 1)
            self.assertEqual(snapshot.jobs_submitted_total, 1)
            self.assertEqual(snapshot.job_retries_total, 1)
            self.assertEqual(snapshot.jobs_pruned_total, 2)
            self.assertEqual(snapshot.token_usage_totals.tokens_out, 30)
            self.assertEqual(snapshot.error_counts["provider_unavailable"], 1)
            self.assertEqual(snapshot.error_counts["sync_capacity_reached"], 1)

    def test_redis_metrics_store_persists_shared_counters(self):
        fake_redis = FakeRedis()
        metrics = RedisMetricsStore(
            fake_redis,
            namespace="tradingagents:jobs:test-metrics",
            history_size=5,
        )

        metrics.record_analysis_started("sync")
        metrics.record_analysis_succeeded(
            "sync",
            120,
            {
                "llm_calls": 2,
                "tool_calls": 1,
                "tokens_in": 20,
                "tokens_out": 30,
            },
        )
        metrics.record_analysis_started("job")
        metrics.record_analysis_failed("job", 240, "provider_unavailable")
        metrics.record_busy_rejection("sync_capacity_reached")
        metrics.record_job_submitted()
        metrics.record_job_retry()
        metrics.record_jobs_pruned(2)

        snapshot = RedisMetricsStore(
            fake_redis,
            namespace="tradingagents:jobs:test-metrics",
            history_size=5,
        ).snapshot(
            service="TradingAgents Service",
            version="0.0.0-test",
            concurrency_limit=2,
            job_execution_backend="process",
            job_workers=1,
            job_max_retries=1,
            job_timeout_seconds=30,
            job_retention_seconds=120,
            job_status_counts=JobStatusCounts(queued=1, succeeded=1, failed=1),
            jobs_total=3,
        )

        self.assertEqual(snapshot.analyze_requests_total, 2)
        self.assertEqual(snapshot.analyze_requests_succeeded, 1)
        self.assertEqual(snapshot.analyze_requests_failed, 1)
        self.assertEqual(snapshot.analyze_busy_rejections, 1)
        self.assertEqual(snapshot.jobs_submitted_total, 1)
        self.assertEqual(snapshot.job_retries_total, 1)
        self.assertEqual(snapshot.jobs_pruned_total, 2)
        self.assertEqual(snapshot.token_usage_totals.tokens_out, 30)
        self.assertEqual(snapshot.error_counts["provider_unavailable"], 1)
        self.assertEqual(snapshot.error_counts["sync_capacity_reached"], 1)

    def test_redis_metrics_store_persists_queue_telemetry(self):
        fake_redis = FakeRedis()
        metrics = RedisMetricsStore(
            fake_redis,
            namespace="tradingagents:jobs:test-queue-metrics",
            history_size=5,
        )

        metrics.record_queue_claimed(40)
        metrics.record_queue_claimed(60)
        metrics.record_queue_reclaimed(1)
        metrics.record_jobs_dead_lettered(2)

        snapshot = RedisMetricsStore(
            fake_redis,
            namespace="tradingagents:jobs:test-queue-metrics",
            history_size=5,
        ).snapshot(
            service="TradingAgents Service",
            version="0.0.0-test",
            concurrency_limit=2,
            job_execution_backend="process",
            job_workers=1,
            job_max_retries=1,
            job_timeout_seconds=30,
            job_retention_seconds=120,
            job_status_counts=JobStatusCounts(queued=1, failed=2),
            jobs_total=3,
            queue_metrics=QueueMetrics(ready_depth=1, dead_letter_depth=2),
        )

        self.assertEqual(snapshot.queue_metrics.ready_depth, 1)
        self.assertEqual(snapshot.queue_metrics.dead_letter_depth, 2)
        self.assertEqual(snapshot.queue_metrics.reclaimed_total, 1)
        self.assertEqual(snapshot.queue_metrics.dead_lettered_total, 2)
        self.assertEqual(snapshot.queue_metrics.claim_latency_ms.samples, 2)