from __future__ import annotations

import importlib.util
import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.request import Request, urlopen
import zlib


try:
    from playwright.sync_api import sync_playwright

    from tradingagents.video.generator import build_report_video_package, write_report_video_package
    from tradingagents.video.tts import synthesize_package_audio

    PLAYWRIGHT_SMOKE_AVAILABLE = importlib.util.find_spec("imageio_ffmpeg") is not None
    PLAYWRIGHT_SMOKE_IMPORT_ERROR = None if PLAYWRIGHT_SMOKE_AVAILABLE else "imageio-ffmpeg is required"
except ModuleNotFoundError as exc:
    PLAYWRIGHT_SMOKE_AVAILABLE = False
    PLAYWRIGHT_SMOKE_IMPORT_ERROR = str(exc)


REPO_ROOT = Path(__file__).resolve().parents[1]


def _reserve_local_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as handle:
        handle.bind(("127.0.0.1", 0))
        handle.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        return int(handle.getsockname()[1])


def _request_json(url: str, *, timeout: float = 5.0) -> tuple[dict[str, object], int]:
    request = Request(url, method="GET")
    with urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8")), int(response.status)


def _make_png_bytes(width: int = 8, height: int = 8, color: tuple[int, int, int] = (59, 130, 246)) -> bytes:
    row = b"\x00" + bytes(color) * width
    raw_rows = row * height

    def chunk(chunk_type: bytes, payload: bytes) -> bytes:
        return (
            struct.pack(">I", len(payload))
            + chunk_type
            + payload
            + struct.pack(">I", zlib.crc32(chunk_type + payload) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw_rows)) + chunk(b"IEND", b"")


class _QuietStaticHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:  # noqa: A003
        return None


def _start_static_server(directory: Path) -> tuple[ThreadingHTTPServer, threading.Thread, int]:
    handler = partial(_QuietStaticHandler, directory=str(directory))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread, int(server.server_address[1])


def _prepare_render_ready_package(report_path: Path, package_dir: Path) -> None:
    package = build_report_video_package(
        report_path,
        service_base_url="http://127.0.0.1:8020",
    )
    write_report_video_package(package, package_dir)

    manifest_path = package_dir / "scene-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["scenes"] = manifest["scenes"][:1]
    manifest["scenes"][0]["duration_seconds"] = 1
    manifest["scenes"][0]["shots"] = manifest["scenes"][0]["shots"][:1]
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    captures_dir = package_dir / "captures"
    captures_dir.mkdir(parents=True, exist_ok=True)
    (captures_dir / "scene-01.png").write_bytes(_make_png_bytes())

    synthesize_package_audio(package_dir, provider="silent", overwrite=True)


@unittest.skipUnless(
    PLAYWRIGHT_SMOKE_AVAILABLE,
    f"studio Playwright smoke tests require optional dependencies: {PLAYWRIGHT_SMOKE_IMPORT_ERROR}",
)
class ServiceStudioPlaywrightTests(unittest.TestCase):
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
                payload, status_code = _request_json(health_url, timeout=1.0)
            except Exception:
                time.sleep(0.1)
                continue
            if status_code == 200 and payload.get("status") == "ok":
                return
        self._stop_service(process)
        self.fail("service did not become ready before timeout")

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

    def test_studio_ui_can_create_package_bind_remote_material_save_override_and_render(self):
        sample_report = """# NVDA 分析报告

- Request ID: req:studio:playwright
- 股票代码: NVDA

## 市场报告

数据中心与 AI 芯片需求依旧强劲。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            reports_dir = temp_root / "generated"
            incoming_dir = reports_dir / "incoming"
            incoming_dir.mkdir(parents=True, exist_ok=True)

            create_report_path = incoming_dir / "create-report.md"
            create_report_path.write_text(sample_report, encoding="utf-8")
            render_report_path = incoming_dir / "render-report.md"
            render_report_path.write_text(sample_report, encoding="utf-8")

            render_ready_package_dir = reports_dir / "render-ready" / "video_package"
            _prepare_render_ready_package(render_report_path, render_ready_package_dir)

            remote_assets_dir = temp_root / "remote-assets"
            remote_assets_dir.mkdir(parents=True, exist_ok=True)
            remote_asset_path = remote_assets_dir / "studio-remote-smoke.png"
            remote_asset_path.write_bytes(_make_png_bytes(color=(16, 185, 129)))
            asset_server, asset_thread, asset_port = _start_static_server(remote_assets_dir)

            port = _reserve_local_port()
            process = self._start_service(reports_dir=reports_dir, port=port)
            browser = None
            try:
                self._wait_for_service(port=port, process=process)

                created_package_dir = reports_dir / "created-via-studio" / "video_package"
                remote_asset_url = f"http://127.0.0.1:{asset_port}/{remote_asset_path.name}"

                with sync_playwright() as playwright:
                    try:
                        browser = playwright.chromium.launch(headless=True)
                    except Exception as exc:
                        self.skipTest(f"Playwright Chromium is not installed: {exc}")

                    page = browser.new_page(viewport={"width": 1440, "height": 1200})
                    page.goto(f"http://127.0.0.1:{port}/studio/video", wait_until="networkidle")
                    page.wait_for_selector("#create-package-button")

                    page.fill("#create-report-path-input", str(create_report_path))
                    page.locator("#create-report-path-input").evaluate("(node) => node.blur()")
                    page.wait_for_function(
                        "document.querySelector('#create-output-dir-input')?.value.includes('-video_package')"
                    )
                    page.fill("#create-output-dir-input", str(created_package_dir))
                    page.select_option("#create-shot-density-select", "standard")
                    page.select_option("#create-tts-provider-select", "silent")
                    page.uncheck("#create-prepare-assets-checkbox")
                    with page.expect_response("**/studio/video/api/create-package", timeout=15000) as create_response_info:
                        page.click("#create-package-button")
                    create_response = create_response_info.value
                    self.assertEqual(create_response.status, 200)
                    create_payload = json.loads(create_response.text())
                    self.assertEqual(create_payload["createdPackageDir"], str(created_package_dir.resolve()))
                    page.wait_for_function(
                        "document.querySelector('#create-package-feedback')?.textContent.includes('已创建 package')"
                    )
                    self.assertIn(str(created_package_dir.resolve()), page.locator("#create-package-feedback").text_content() or "")

                    page.fill("#package-path-input", str(render_ready_package_dir.resolve()))
                    page.click("#load-package-button")
                    page.wait_for_function(
                        "document.querySelector('#status-line')?.textContent.includes('已加载 package')"
                    )
                    page.wait_for_selector("[data-shot-key='1:1']")
                    page.click("[data-shot-key='1:1']")

                    page.route(
                        "**/studio/video/api/remote-search**",
                        lambda route: route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=json.dumps(
                                {
                                    "provider": "wikimedia",
                                    "queries": ["local smoke asset"],
                                    "items": [
                                        {
                                            "provider": "wikimedia",
                                            "query": "local smoke asset",
                                            "url": remote_asset_url,
                                            "materialType": "image",
                                            "pageUrl": remote_asset_url,
                                            "durationSeconds": None,
                                            "width": 8,
                                            "height": 8,
                                            "name": remote_asset_path.name,
                                        }
                                    ],
                                }
                            ),
                        ),
                    )

                    page.fill("#remote-query-input", "local smoke asset")
                    page.click("#remote-search-button")
                    page.wait_for_selector("[data-remote-index='0']")
                    page.click("[data-remote-download='0']")
                    page.wait_for_function(
                        "document.querySelector('#status-line')?.textContent.includes('远端素材已下载并绑定')",
                        timeout=15000,
                    )

                    page.fill("#timeline-order-input", "0.5")
                    page.fill("#duration-weight-input", "1.7")
                    page.select_option("#camera-move-select", "pan_lr")
                    page.select_option("#crop-bias-select", "right")
                    page.fill("#motion-strength-input", "0.33")
                    page.fill("#clip-start-input", "0")
                    page.click("#save-shot-controls-button")
                    page.wait_for_function(
                        "document.querySelector('#status-line')?.textContent.includes('镜头精修已保存')",
                        timeout=15000,
                    )

                    page.click("#render-button")
                    page.wait_for_function(
                        "document.querySelector('#status-line')?.textContent.includes('渲染完成')",
                        timeout=90000,
                    )
                    browser.close()
                    browser = None

                final_video_path = render_ready_package_dir / "render" / "final-video.mp4"
                self.assertTrue(final_video_path.is_file())
                self.assertGreater(final_video_path.stat().st_size, 0)

                shot_overrides_path = render_ready_package_dir / "render" / "shot-overrides.json"
                shot_overrides = json.loads(shot_overrides_path.read_text(encoding="utf-8"))
                self.assertEqual(shot_overrides["entries"][0]["cameraMove"], "pan_lr")
                self.assertEqual(shot_overrides["entries"][0]["timelineOrder"], 0.5)

                material_index_path = render_ready_package_dir / "materials" / "material-index.json"
                material_index = json.loads(material_index_path.read_text(encoding="utf-8"))
                self.assertEqual(material_index["entries"][0]["selectionMode"], "manual")
                self.assertIn("wikimedia", material_index["entries"][0]["materialPath"])

                self.assertTrue(created_package_dir.is_dir())
                self.assertTrue((created_package_dir / "scene-manifest.json").is_file())
            finally:
                asset_server.shutdown()
                asset_server.server_close()
                asset_thread.join(timeout=5)
                self._stop_service(process)
                if browser is not None:
                    try:
                        browser.close()
                    except Exception:
                        pass
