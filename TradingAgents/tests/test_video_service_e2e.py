import unittest
from requests import RequestException

from tradingagents.video.service_e2e import (
    _get_text,
    _poll_terminal_result,
    build_default_e2e_output_dir,
    build_service_job_payload,
    build_service_report_urls,
)


class VideoServiceE2ETests(unittest.TestCase):
    class _Response:
        def __init__(self, payload, status_code=200):
            self._payload = payload
            self.status_code = status_code
            self.url = "http://127.0.0.1:8021/jobs/by-request/test/result"
            self.encoding = None

        def json(self):
            return self._payload

        @property
        def text(self):
            return self._payload if isinstance(self._payload, str) else str(self._payload)

        def raise_for_status(self):
            if self.status_code >= 400:
                raise RequestException(f"HTTP {self.status_code}")

    class _Session:
        def __init__(self, responses):
            self._responses = list(responses)

        def get(self, url, timeout=30):
            response = self._responses.pop(0)
            if isinstance(response, Exception):
                raise response
            return response

    def test_build_service_job_payload_includes_config_overrides(self):
        payload = build_service_job_payload(
            ticker="ivn",
            analysis_date="2026-04-08",
            request_id="req-e2e-1",
            llm_provider="minimax",
            deep_think_llm="MiniMax-M2.5",
            quick_think_llm="MiniMax-M2.5",
        )

        self.assertEqual(payload["ticker"], "ivn")
        self.assertEqual(payload["analysis_date"], "2026-04-08")
        self.assertEqual(payload["request_id"], "req-e2e-1")
        self.assertEqual(
            payload["config_overrides"],
            {
                "llm_provider": "minimax",
                "deep_think_llm": "MiniMax-M2.5",
                "quick_think_llm": "MiniMax-M2.5",
                "output_language": "English",
            },
        )

    def test_build_service_report_urls_encodes_request_id(self):
        urls = build_service_report_urls("http://127.0.0.1:8021/", "manual:e2e:ivn:2026-04-08")

        self.assertEqual(
            urls.result,
            "http://127.0.0.1:8021/jobs/by-request/manual%3Ae2e%3Aivn%3A2026-04-08/result",
        )
        self.assertTrue(urls.chinese_html.endswith("?lang=zh&format=html"))

    def test_build_default_e2e_output_dir_slugifies_request_id(self):
        output_dir = build_default_e2e_output_dir("manual:e2e:ivn:2026-04-08")

        self.assertEqual(output_dir.name, "manual-e2e-ivn-2026-04-08")
        self.assertIn("runtime_reports/e2e", output_dir.as_posix())

    def test_poll_terminal_result_retries_after_transient_request_error(self):
        session = self._Session(
            [
                RequestException("Connection aborted"),
                self._Response(
                    {
                        "job": {"status": "running"},
                        "result": None,
                    },
                    status_code=202,
                ),
                self._Response(
                    {
                        "job": {"status": "succeeded"},
                        "result": {"final_action": "BUY"},
                    }
                ),
            ]
        )

        payload = _poll_terminal_result(
            session,
            "http://127.0.0.1:8021/jobs/by-request/test/result",
            timeout_seconds=5,
            poll_interval_seconds=0,
        )

        self.assertEqual(payload["job"]["status"], "succeeded")

    def test_get_text_retries_after_transient_request_error(self):
        session = self._Session(
            [
                RequestException("Read timed out"),
                self._Response("translated markdown"),
            ]
        )

        text = _get_text(
            session,
            "http://127.0.0.1:8022/jobs/by-request/test/report?lang=zh",
            timeout_seconds=1,
            retry_attempts=2,
            retry_delay_seconds=0,
        )

        self.assertEqual(text, "translated markdown")


if __name__ == "__main__":
    unittest.main()