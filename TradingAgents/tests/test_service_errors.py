import unittest


try:
    from tradingagents.service.errors import ServiceError, to_service_error

    ERRORS_AVAILABLE = True
    ERRORS_IMPORT_ERROR = None
except ModuleNotFoundError as exc:
    ERRORS_AVAILABLE = False
    ERRORS_IMPORT_ERROR = str(exc)


@unittest.skipUnless(
    ERRORS_AVAILABLE,
    f"service error tests require optional service dependencies: {ERRORS_IMPORT_ERROR}",
)
class ServiceErrorTests(unittest.TestCase):
    def test_maps_missing_dependency_to_service_error(self):
        error = to_service_error(
            ModuleNotFoundError("No module named 'langchain_openai'"),
            request_id="req-1",
        )

        self.assertEqual(error.status_code, 503)
        self.assertEqual(error.code, "dependency_missing")
        self.assertFalse(error.retryable)
        self.assertEqual(error.request_id, "req-1")

    def test_service_error_converts_to_payloads(self):
        error = ServiceError(
            status_code=429,
            code="sync_capacity_reached",
            message="Too many concurrent synchronous analyses are running.",
            request_id="req-2",
            retryable=True,
        )

        response = error.to_error_response()
        job_error = error.to_job_error()

        self.assertEqual(response.code, "sync_capacity_reached")
        self.assertTrue(response.retryable)
        self.assertEqual(job_error.code, "sync_capacity_reached")
        self.assertTrue(job_error.retryable)