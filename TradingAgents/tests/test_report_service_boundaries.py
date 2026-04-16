import unittest
import inspect

from tradingagents.report_service import create_app as create_report_service_app
from tradingagents.report_service import app as report_service_app_module
from tradingagents.report_service import jobs as report_service_jobs
from tradingagents.report_service import worker as report_service_worker
from tradingagents.report_service import worker_runner as report_service_worker_runner


class ReportServiceBoundaryTests(unittest.TestCase):
    def test_report_service_package_exports_app_entrypoints(self):
        self.assertIsNotNone(report_service_app_module)
        self.assertTrue(callable(create_report_service_app))

    def test_report_service_worker_defaults_point_to_report_service_executor(self):
        manager_signature = inspect.signature(report_service_jobs.JobManager.__init__)
        worker_signature = inspect.signature(report_service_worker.SQLiteQueueWorker.__init__)
        self.assertIn(
            "tradingagents.report_service.executor:execute_analysis_to_payload",
            str(manager_signature.parameters["process_worker_executor"].default),
        )
        self.assertIn(
            "tradingagents.report_service.executor:execute_analysis_to_payload",
            str(worker_signature.parameters["process_worker_executor"].default),
        )

    def test_report_service_worker_runner_defaults_to_report_service_executor(self):
        source = inspect.getsource(report_service_worker_runner.main)
        self.assertIn(
            "tradingagents.report_service.executor:execute_analysis_to_payload",
            source,
        )


if __name__ == "__main__":
    unittest.main()