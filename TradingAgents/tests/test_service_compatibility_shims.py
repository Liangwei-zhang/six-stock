import unittest
from unittest.mock import patch

from tradingagents.report_service import config as report_service_config
from tradingagents.report_service import errors as report_service_errors
from tradingagents.report_service import jobs as report_service_jobs
from tradingagents.report_service import observability as report_service_observability
from tradingagents.report_service import result_webhooks as report_service_result_webhooks
from tradingagents.report_service import schemas as report_service_schemas
from tradingagents.report_service import worker as report_service_worker
from tradingagents.report_service import worker_runner as report_service_worker_runner
from tradingagents.service import app as service_app
from tradingagents.service import config as service_config
from tradingagents.service import errors as service_errors
from tradingagents.service import executor as service_executor
from tradingagents.service import jobs as service_jobs
from tradingagents.service import observability as service_observability
from tradingagents.service import result_webhooks as service_result_webhooks
from tradingagents.service import schemas as service_schemas
from tradingagents.service import worker as service_worker
from tradingagents.service import worker_runner as service_worker_runner


class ServiceCompatibilityShimTests(unittest.TestCase):
    def test_low_risk_service_modules_reexport_report_service_symbols(self):
        self.assertIs(service_config.get_service_settings, report_service_config.get_service_settings)
        self.assertIs(service_errors.ServiceError, report_service_errors.ServiceError)
        self.assertIs(service_jobs.JobManager, report_service_jobs.JobManager)
        self.assertIs(service_observability.MetricsStore, report_service_observability.MetricsStore)
        self.assertIs(service_result_webhooks.ResultWebhookNotifier, report_service_result_webhooks.ResultWebhookNotifier)
        self.assertIs(service_schemas.AnalyzeRequest, report_service_schemas.AnalyzeRequest)
        self.assertIs(service_worker.SQLiteQueueWorker, report_service_worker.SQLiteQueueWorker)
        self.assertIs(service_worker_runner.main, report_service_worker_runner.main)

    def test_service_executor_wrapper_uses_patchable_service_settings_symbol(self):
        request = service_schemas.AnalyzeRequest(
            ticker="NVDA",
            analysis_date="2026-01-15",
        )
        settings = service_config.ServiceSettings(
            title="TradingAgents Service",
            version="0.0.0-test",
            host="127.0.0.1",
            port=8000,
            reload=False,
            log_level="info",
            execution_mode="mock",
            job_execution_backend="thread",
            job_workers=1,
            job_max_retries=0,
            job_timeout_seconds=0,
            job_retention_seconds=0,
            max_concurrent_sync_analyses=2,
            metrics_history_size=50,
        )
        sentinel = object()

        with patch("tradingagents.service.executor.get_service_settings", return_value=settings), patch(
            "tradingagents.report_service.executor.execute_analysis_request",
            return_value=sentinel,
        ) as mock_execute:
            result = service_executor.execute_analysis_request(request)

        self.assertIs(result, sentinel)
        self.assertIs(mock_execute.call_args.kwargs["settings"], settings)
        self.assertEqual(mock_execute.call_args.kwargs["source"], "sync")

    def test_service_app_wrapper_delegates_to_report_service_app(self):
        settings = service_config.ServiceSettings(
            title="TradingAgents Service",
            version="0.0.0-test",
            host="127.0.0.1",
            port=8000,
            reload=False,
            log_level="info",
            execution_mode="mock",
            job_execution_backend="thread",
            job_workers=1,
            job_max_retries=0,
            job_timeout_seconds=0,
            job_retention_seconds=0,
            max_concurrent_sync_analyses=2,
            metrics_history_size=50,
        )
        sentinel = object()

        with patch("tradingagents.service.app._create_report_service_app", return_value=sentinel) as mock_create_app:
            result = service_app.create_app(settings)

        self.assertIs(result, sentinel)
        self.assertIs(mock_create_app.call_args.args[0], settings)
        self.assertIs(mock_create_app.call_args.kwargs["dependency_module"], service_app)

    def test_service_app_main_uses_legacy_uvicorn_target(self):
        settings = service_config.ServiceSettings(
            title="TradingAgents Service",
            version="0.0.0-test",
            host="127.0.0.1",
            port=8123,
            reload=True,
            log_level="warning",
            execution_mode="mock",
            job_execution_backend="thread",
            job_workers=1,
            job_max_retries=0,
            job_timeout_seconds=0,
            job_retention_seconds=0,
            max_concurrent_sync_analyses=2,
            metrics_history_size=50,
        )

        with patch("tradingagents.service.app.get_service_settings", return_value=settings), patch(
            "uvicorn.run"
        ) as mock_uvicorn_run:
            service_app.main()

        self.assertEqual(mock_uvicorn_run.call_args.args[0], "tradingagents.service.app:app")
        self.assertEqual(mock_uvicorn_run.call_args.kwargs["host"], settings.host)
        self.assertEqual(mock_uvicorn_run.call_args.kwargs["port"], settings.port)
        self.assertEqual(mock_uvicorn_run.call_args.kwargs["reload"], settings.reload)
        self.assertEqual(mock_uvicorn_run.call_args.kwargs["log_level"], settings.log_level)


if __name__ == "__main__":
    unittest.main()
