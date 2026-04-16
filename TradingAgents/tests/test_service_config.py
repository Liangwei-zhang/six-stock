import os
import unittest
from unittest.mock import patch

from tradingagents.service.config import get_service_settings


class ServiceConfigTests(unittest.TestCase):
    def tearDown(self):
        get_service_settings.cache_clear()

    def test_defaults_to_stock_port(self):
        with patch.dict(os.environ, {}, clear=True):
            get_service_settings.cache_clear()
            settings = get_service_settings()

        self.assertEqual(settings.port, 8020)

    def test_reads_valid_positive_settings(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_PORT": "8080",
                "TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND": "sqlite",
                "TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND": "process",
                "TRADINGAGENTS_SERVICE_JOB_WORKERS": "4",
                "TRADINGAGENTS_SERVICE_JOB_MAX_RETRIES": "2",
                "TRADINGAGENTS_SERVICE_JOB_TIMEOUT_SECONDS": "45",
                "TRADINGAGENTS_SERVICE_JOB_RETENTION_SECONDS": "3600",
                "TRADINGAGENTS_SERVICE_WORKER_POLL_INTERVAL_MS": "500",
                "TRADINGAGENTS_SERVICE_MAX_CONCURRENT_SYNC_ANALYSES": "3",
                "TRADINGAGENTS_SERVICE_METRICS_HISTORY_SIZE": "150",
                "TRADINGAGENTS_SERVICE_JOB_STORE_PATH": "/tmp/tradingagents-jobs.sqlite3",
                "TRADINGAGENTS_SERVICE_ADMIN_TOKEN": "secret-token",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            settings = get_service_settings()

        self.assertEqual(settings.port, 8080)
        self.assertEqual(settings.job_dispatch_backend, "sqlite")
        self.assertEqual(settings.job_execution_backend, "process")
        self.assertEqual(settings.job_workers, 4)
        self.assertEqual(settings.job_max_retries, 2)
        self.assertEqual(settings.job_timeout_seconds, 45)
        self.assertEqual(settings.job_retention_seconds, 3600)
        self.assertEqual(settings.worker_poll_interval_ms, 500)
        self.assertEqual(settings.max_concurrent_sync_analyses, 3)
        self.assertEqual(settings.metrics_history_size, 150)
        self.assertEqual(settings.job_store_path, "/tmp/tradingagents-jobs.sqlite3")
        self.assertEqual(settings.admin_token, "secret-token")

    def test_rejects_invalid_port(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_PORT": "70000"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(ValueError, "TRADINGAGENTS_SERVICE_PORT"):
                get_service_settings()

    def test_rejects_non_positive_worker_count(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_JOB_WORKERS": "0"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(ValueError, "TRADINGAGENTS_SERVICE_JOB_WORKERS"):
                get_service_settings()

    def test_rejects_negative_retry_count(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_JOB_MAX_RETRIES": "-1"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(ValueError, "TRADINGAGENTS_SERVICE_JOB_MAX_RETRIES"):
                get_service_settings()

    def test_rejects_invalid_job_execution_backend(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND": "invalid"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_JOB_EXECUTION_BACKEND",
            ):
                get_service_settings()

    def test_rejects_invalid_job_dispatch_backend(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND": "invalid"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND",
            ):
                get_service_settings()

    def test_reads_execution_mode(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_EXECUTION_MODE": "mock"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            settings = get_service_settings()

        self.assertEqual(settings.execution_mode, "mock")

    def test_rejects_invalid_execution_mode(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_EXECUTION_MODE": "invalid"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_EXECUTION_MODE",
            ):
                get_service_settings()

    def test_rejects_negative_job_timeout_seconds(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_JOB_TIMEOUT_SECONDS": "-1"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_JOB_TIMEOUT_SECONDS",
            ):
                get_service_settings()

    def test_rejects_negative_retention_seconds(self):
        with patch.dict(
            os.environ,
            {"TRADINGAGENTS_SERVICE_JOB_RETENTION_SECONDS": "-1"},
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(ValueError, "TRADINGAGENTS_SERVICE_JOB_RETENTION_SECONDS"):
                get_service_settings()

    def test_requires_job_store_path_for_sqlite_dispatch_backend(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND": "sqlite",
                "TRADINGAGENTS_SERVICE_JOB_STORE_PATH": "",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_JOB_STORE_PATH",
            ):
                get_service_settings()

    def test_allows_redis_dispatch_backend_without_job_store_path(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND": "redis",
                "TRADINGAGENTS_SERVICE_JOB_STORE_PATH": "",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            settings = get_service_settings()

        self.assertEqual(settings.job_dispatch_backend, "redis")
        self.assertIsNone(settings.job_store_path)

    def test_reads_redis_visibility_timeout_settings(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND": "redis",
                "TRADINGAGENTS_SERVICE_REDIS_VISIBILITY_TIMEOUT_SECONDS": "90",
                "TRADINGAGENTS_SERVICE_REDIS_MAX_DELIVERY_ATTEMPTS": "5",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            settings = get_service_settings()

        self.assertEqual(settings.redis_visibility_timeout_seconds, 90)
        self.assertEqual(settings.redis_max_delivery_attempts, 5)

    def test_reads_result_webhook_settings(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL": "https://stock.internal.example/hooks/tradingagents",
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_TIMEOUT_SECONDS": "9",
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN": "push-secret",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            settings = get_service_settings()

        self.assertEqual(
            settings.result_webhook_url,
            "https://stock.internal.example/hooks/tradingagents",
        )
        self.assertEqual(settings.result_webhook_timeout_seconds, 9)
        self.assertEqual(settings.result_webhook_auth_token, "push-secret")

    def test_reads_report_translation_setting(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_REPORT_TRANSLATION_ENABLED": "true",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            settings = get_service_settings()

        self.assertTrue(settings.report_translation_enabled)

    def test_reads_worker_autoscaling_settings(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MIN_WORKERS": "2",
                "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MAX_WORKERS": "12",
                "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_TARGET_QUEUE_DEPTH_PER_WORKER": "3",
                "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_SCALE_OUT_READY_AGE_SECONDS": "20",
                "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_SCALE_OUT_CLAIM_LATENCY_MS": "1500",
                "TRADINGAGENTS_SERVICE_WORKER_ALERT_READY_AGE_SECONDS": "90",
                "TRADINGAGENTS_SERVICE_WORKER_ALERT_CLAIM_LATENCY_MS": "6000",
                "TRADINGAGENTS_SERVICE_WORKER_ALERT_DEAD_LETTER_DEPTH": "2",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            settings = get_service_settings()

        self.assertEqual(settings.worker_autoscaling_min_workers, 2)
        self.assertEqual(settings.worker_autoscaling_max_workers, 12)
        self.assertEqual(settings.worker_autoscaling_target_queue_depth_per_worker, 3)
        self.assertEqual(settings.worker_autoscaling_scale_out_ready_age_seconds, 20)
        self.assertEqual(settings.worker_autoscaling_scale_out_claim_latency_ms, 1500)
        self.assertEqual(settings.worker_alert_ready_age_seconds, 90)
        self.assertEqual(settings.worker_alert_claim_latency_ms, 6000)
        self.assertEqual(settings.worker_alert_dead_letter_depth, 2)

    def test_requires_redis_url_for_redis_dispatch_backend(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND": "redis",
                "TRADINGAGENTS_SERVICE_REDIS_URL": "",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_REDIS_URL",
            ):
                get_service_settings()

    def test_requires_redis_queue_name_for_redis_dispatch_backend(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_JOB_DISPATCH_BACKEND": "redis",
                "TRADINGAGENTS_SERVICE_REDIS_QUEUE_NAME": "",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_REDIS_QUEUE_NAME",
            ):
                get_service_settings()

    def test_rejects_non_positive_redis_visibility_timeout(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_REDIS_VISIBILITY_TIMEOUT_SECONDS": "0",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_REDIS_VISIBILITY_TIMEOUT_SECONDS",
            ):
                get_service_settings()

    def test_rejects_non_positive_redis_max_delivery_attempts(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_REDIS_MAX_DELIVERY_ATTEMPTS": "0",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_REDIS_MAX_DELIVERY_ATTEMPTS",
            ):
                get_service_settings()

    def test_rejects_invalid_result_webhook_url(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL": "stock-webhook",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL",
            ):
                get_service_settings()

    def test_rejects_non_positive_result_webhook_timeout(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_TIMEOUT_SECONDS": "0",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_TIMEOUT_SECONDS",
            ):
                get_service_settings()

    def test_rejects_autoscaling_max_workers_lower_than_min(self):
        with patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MIN_WORKERS": "4",
                "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MAX_WORKERS": "2",
            },
            clear=False,
        ):
            get_service_settings.cache_clear()
            with self.assertRaisesRegex(
                ValueError,
                "TRADINGAGENTS_SERVICE_WORKER_AUTOSCALING_MAX_WORKERS",
            ):
                get_service_settings()