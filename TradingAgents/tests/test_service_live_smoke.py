from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen


try:
    import fastapi  # noqa: F401
    import uvicorn  # noqa: F401

    from tradingagents.video.generator import build_report_video_package, write_report_video_package

    SERVICE_LIVE_SMOKE_AVAILABLE = True
    SERVICE_LIVE_SMOKE_IMPORT_ERROR = None
except ModuleNotFoundError as exc:
    SERVICE_LIVE_SMOKE_AVAILABLE = False
    SERVICE_LIVE_SMOKE_IMPORT_ERROR = str(exc)


REPO_ROOT = Path(__file__).resolve().parents[1]


def _reserve_local_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as handle:
        handle.bind(("127.0.0.1", 0))
        handle.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        return int(handle.getsockname()[1])


def _request_text(
    url: str,
    *,
    method: str = "GET",
    payload: dict[str, object] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 10.0,
) -> tuple[str, int, dict[str, str]]:
    request_headers = dict(headers or {})
    encoded_payload = None
    if payload is not None:
        encoded_payload = json.dumps(payload).encode("utf-8")
        request_headers.setdefault("Content-Type", "application/json")

    request = Request(
        url,
        data=encoded_payload,
        headers=request_headers,
        method=method,
    )
    with urlopen(request, timeout=timeout) as response:
        body = response.read().decode("utf-8")
        response_headers = {key.lower(): value for key, value in response.headers.items()}
        return body, int(response.status), response_headers


def _request_json(
    url: str,
    *,
    method: str = "GET",
    payload: dict[str, object] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 10.0,
) -> tuple[dict[str, object], int, dict[str, str]]:
    body, status_code, response_headers = _request_text(
        url,
        method=method,
        payload=payload,
        headers=headers,
        timeout=timeout,
    )
    return json.loads(body), status_code, response_headers


@unittest.skipUnless(
    SERVICE_LIVE_SMOKE_AVAILABLE,
    f"service live smoke tests require optional dependencies: {SERVICE_LIVE_SMOKE_IMPORT_ERROR}",
)
class ServiceLiveSmokeTests(unittest.TestCase):
    def _start_service(self, *, reports_dir: Path, port: int) -> subprocess.Popen[str]:
        env = os.environ.copy()
        env.update(
            {
                "PYTHONUNBUFFERED": "1",
                "TRADINGAGENTS_SERVICE_EXECUTION_MODE": "mock",
                "TRADINGAGENTS_SERVICE_HOST": "127.0.0.1",
                "TRADINGAGENTS_SERVICE_PORT": str(port),
                "TRADINGAGENTS_SERVICE_REPORTS_DIR": str(reports_dir),
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL": "",
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN": "",
                "TRADINGAGENTS_SERVICE_REPORT_TRANSLATION_ENABLED": "0",
                "TRADINGAGENTS_SERVICE_LOG_LEVEL": "warning",
            }
        )
        return subprocess.Popen(
            [sys.executable, "-m", "tradingagents.service.app"],
            cwd=REPO_ROOT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )

    def _wait_for_service(self, *, port: int, process: subprocess.Popen[str], timeout_seconds: float = 20.0) -> None:
        deadline = time.monotonic() + timeout_seconds
        health_url = f"http://127.0.0.1:{port}/health"
        while time.monotonic() < deadline:
            if process.poll() is not None:
                output = process.stdout.read() if process.stdout is not None else ""
                self.fail(f"service exited before becoming ready: {output}")
            try:
                payload, status_code, _ = _request_json(health_url, timeout=1.0)
            except Exception:
                time.sleep(0.1)
                continue
            if status_code == 200 and payload.get("status") == "ok":
                return
        self._stop_service(process)
        self.fail("service did not become ready before timeout")

    def _wait_for_job_terminal(self, *, port: int, request_id: str, timeout_seconds: float = 10.0) -> dict[str, object]:
        deadline = time.monotonic() + timeout_seconds
        result_url = f"http://127.0.0.1:{port}/jobs/by-request/{request_id}/result"
        last_payload: dict[str, object] | None = None
        while time.monotonic() < deadline:
            payload, _, _ = _request_json(result_url, timeout=2.0)
            last_payload = payload
            if payload.get("job", {}).get("status") == "succeeded":
                return payload
            time.sleep(0.1)
        self.fail(f"job did not reach terminal state before timeout: {last_payload}")

    def _stop_service(self, process: subprocess.Popen[str]) -> None:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=10)
        if process.stdout is not None:
            process.stdout.close()

    def test_live_service_exposes_studio_and_runtime_endpoints(self):
        sample_report = """# NVDA 分析报告

- Request ID: req:live:smoke
- 股票代码: NVDA

## 市场报告

数据中心与 AI 芯片需求依旧强劲。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            reports_dir = temp_root / "generated"
            package_dir = reports_dir / "req-live-smoke" / "video_package"
            incoming_dir = reports_dir / "incoming"
            incoming_dir.mkdir(parents=True, exist_ok=True)
            report_path = temp_root / "report.md"
            report_path.write_text(sample_report, encoding="utf-8")
            create_report_path = incoming_dir / "manual-report.md"
            create_report_path.write_text(sample_report, encoding="utf-8")

            package = build_report_video_package(
                report_path,
                service_base_url="http://127.0.0.1:8020",
            )
            write_report_video_package(package, package_dir)

            port = _reserve_local_port()
            process = self._start_service(reports_dir=reports_dir, port=port)
            try:
                self._wait_for_service(port=port, process=process)

                root_payload, root_status, _ = _request_json(
                    f"http://127.0.0.1:{port}/",
                    headers={"Accept": "application/json"},
                )
                self.assertEqual(root_status, 200)
                self.assertEqual(root_payload["studio_url"], "/studio/video")
                self.assertEqual(root_payload["execution_mode"], "mock")

                analysts_payload, analysts_status, _ = _request_json(
                    f"http://127.0.0.1:{port}/analysis/analysts"
                )
                self.assertEqual(analysts_status, 200)
                self.assertEqual(
                    analysts_payload["default_selected_analysts"],
                    ["market", "social", "news", "fundamentals"],
                )

                studio_html, studio_status, _ = _request_text(
                    f"http://127.0.0.1:{port}/studio/video"
                )
                self.assertEqual(studio_status, 200)
                self.assertIn("TradingAgents Video Studio", studio_html)
                self.assertIn("远端素材搜索", studio_html)

                packages_payload, packages_status, _ = _request_json(
                    f"http://127.0.0.1:{port}/studio/video/api/packages"
                )
                self.assertEqual(packages_status, 200)
                self.assertTrue(
                    any(item["packageDir"] == str(package_dir.resolve()) for item in packages_payload["items"])
                )

                package_query = urlencode({"package_dir": str(package_dir.resolve())})
                package_payload, package_status, _ = _request_json(
                    f"http://127.0.0.1:{port}/studio/video/api/package?{package_query}"
                )
                self.assertEqual(package_status, 200)
                self.assertEqual(package_payload["packageDir"], str(package_dir.resolve()))

                media_query = urlencode(
                    {
                        "package_dir": str(package_dir.resolve()),
                        "relative_path": "report-view.html",
                    }
                )
                media_body, media_status, media_headers = _request_text(
                    f"http://127.0.0.1:{port}/studio/video/api/media?{media_query}"
                )
                self.assertEqual(media_status, 200)
                self.assertIn("text/html", media_headers.get("content-type", ""))
                self.assertIn("NVDA", media_body)

                created_package_dir = reports_dir / "manual-created" / "video_package"
                created_payload, created_status, _ = _request_json(
                    f"http://127.0.0.1:{port}/studio/video/api/create-package",
                    method="POST",
                    payload={
                        "reportPath": str(create_report_path),
                        "outputDir": str(created_package_dir),
                        "targetMinutes": 6.0,
                        "shotDensity": "standard",
                        "renderTemplate": "editorial_v1",
                        "ttsProvider": "silent",
                        "prepareRenderAssets": False,
                    },
                )
                self.assertEqual(created_status, 200)
                self.assertEqual(created_payload["createdPackageDir"], str(created_package_dir.resolve()))
                self.assertEqual(created_payload["package"]["packageDir"], str(created_package_dir.resolve()))
                self.assertEqual(created_payload["package"]["ticker"], "NVDA")
                self.assertEqual(created_payload["preparedAssets"]["requested"], False)

                request_id = "req-live-http-smoke"
                job_payload, job_status, _ = _request_json(
                    f"http://127.0.0.1:{port}/jobs",
                    method="POST",
                    payload={
                        "request_id": request_id,
                        "ticker": "NVDA",
                        "analysis_date": "2026-04-10",
                    },
                )
                self.assertEqual(job_status, 202)
                self.assertEqual(job_payload["request_id"], request_id)

                result_payload = self._wait_for_job_terminal(port=port, request_id=request_id)
                self.assertEqual(result_payload["job"]["status"], "succeeded")
                self.assertEqual(result_payload["result"]["final_action"], "BUY")

                trace_payload, trace_status, _ = _request_json(
                    f"http://127.0.0.1:{port}/jobs/by-request/{request_id}/trace"
                )
                self.assertEqual(trace_status, 200)
                self.assertTrue(trace_payload["available"])
                self.assertGreaterEqual(len(trace_payload["items"]), 2)

                sse_body, sse_status, sse_headers = _request_text(
                    f"http://127.0.0.1:{port}/jobs/events?request_id={request_id}&poll_interval_ms=250",
                    timeout=10.0,
                )
                self.assertEqual(sse_status, 200)
                self.assertIn("text/event-stream", sse_headers.get("content-type", ""))
                self.assertIn("event: snapshot", sse_body)
                self.assertIn(request_id, sse_body)
            finally:
                self._stop_service(process)