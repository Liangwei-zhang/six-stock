import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import requests

from tradingagents.video.generator import build_report_video_package, write_report_video_package
from tradingagents.video.remote_materials import (
    DEFAULT_REMOTE_MATERIAL_PROVIDER,
    fetch_remote_materials,
    normalize_remote_material_providers,
)


SAMPLE_REPORT = """# TSLA 分析报告

- Request ID: req:tsla:remote-materials
- 股票代码: TSLA

## 执行决策

维持观察。

## 市场报告

价格靠近关键均线，成交量尚未明显放大。
"""


class VideoRemoteMaterialsTests(unittest.TestCase):
    def test_normalize_remote_material_providers_accepts_csv(self):
        self.assertEqual(
            normalize_remote_material_providers("wikimedia,pexels,pixabay"),
            ("wikimedia", "pexels", "pixabay"),
        )
        self.assertEqual(
            normalize_remote_material_providers(None),
            (DEFAULT_REMOTE_MATERIAL_PROVIDER,),
        )

    def test_fetch_remote_materials_supports_wikimedia_without_api_key(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, temp_root / "video_package")
            package_dir = files["storyboard"].parent

            manifest_path = package_dir / "scene-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["scenes"] = manifest["scenes"][:1]
            manifest["scenes"][0]["shots"] = manifest["scenes"][0]["shots"][:1]
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

            remote_bytes = b"fake-wikimedia-video"

            class _Response:
                def __init__(self, payload):
                    self._payload = payload

                def raise_for_status(self):
                    return None

                def json(self):
                    return self._payload

                def iter_content(self, chunk_size=262144):
                    yield remote_bytes

            class _Session:
                def get(self, url, **kwargs):
                    if "commons.wikimedia.org/w/api.php" in url:
                        return _Response(
                            {
                                "query": {
                                    "pages": {
                                        "1": {
                                            "index": 1,
                                            "title": "File:Stock trading floor.webm",
                                            "imageinfo": [
                                                {
                                                    "url": "https://upload.wikimedia.org/fake/stock_trading_floor.webm",
                                                    "descriptionurl": "https://commons.wikimedia.org/wiki/File:Stock_trading_floor.webm",
                                                    "mime": "video/webm",
                                                    "width": 1280,
                                                    "height": 720,
                                                }
                                            ],
                                        }
                                    }
                                }
                            }
                        )
                    return _Response({})

                def __enter__(self):
                    return self

                def __exit__(self, exc_type, exc, tb):
                    return False

            with patch("tradingagents.video.remote_materials.requests.Session", return_value=_Session()):
                result = fetch_remote_materials(
                    package_dir,
                    providers=["wikimedia"],
                    per_shot=1,
                )

            self.assertEqual(len(result.downloaded_paths), 1)
            self.assertTrue(result.downloaded_paths[0].name.startswith("scene-01-shot-01-wikimedia-01"))
            self.assertEqual(result.downloaded_paths[0].suffix, ".webm")
            self.assertEqual(result.downloaded_paths[0].read_bytes(), remote_bytes)
            payload = json.loads(result.manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["downloadedCount"], 1)
            self.assertEqual(payload["entries"][0]["provider"], "wikimedia")

    def test_fetch_remote_materials_downloads_named_assets_and_writes_manifest(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, temp_root / "video_package")
            package_dir = files["storyboard"].parent

            manifest_path = package_dir / "scene-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["scenes"] = manifest["scenes"][:1]
            manifest["scenes"][0]["shots"] = manifest["scenes"][0]["shots"][:1]
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

            remote_bytes = b"fake-video"

            class _Response:
                def __init__(self, payload):
                    self._payload = payload

                def raise_for_status(self):
                    return None

                def json(self):
                    return self._payload

                def iter_content(self, chunk_size=262144):
                    yield remote_bytes

            class _Session:
                def get(self, url, **kwargs):
                    if "pexels.com/videos/search" in url:
                        return _Response(
                            {
                                "videos": [
                                    {
                                        "url": "https://www.pexels.com/video/stock-chart-1/",
                                        "duration": 12,
                                        "video_files": [
                                            {
                                                "link": "https://cdn.example.com/stock-chart.mp4",
                                                "width": 1920,
                                                "height": 1080,
                                            }
                                        ],
                                    }
                                ]
                            }
                        )
                    return _Response({})

                def __enter__(self):
                    return self

                def __exit__(self, exc_type, exc, tb):
                    return False

            with patch.dict(os.environ, {"TRADINGAGENTS_VIDEO_PEXELS_API_KEY": "test-key"}, clear=False), patch(
                "tradingagents.video.remote_materials.requests.Session",
                return_value=_Session(),
            ):
                result = fetch_remote_materials(
                    package_dir,
                    providers=["pexels"],
                    per_shot=1,
                )

            self.assertEqual(len(result.downloaded_paths), 1)
            self.assertTrue(result.downloaded_paths[0].name.startswith("scene-01-shot-01-pexels-01"))
            self.assertEqual(result.downloaded_paths[0].read_bytes(), remote_bytes)
            payload = json.loads(result.manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["downloadedCount"], 1)
            self.assertEqual(payload["entries"][0]["provider"], "pexels")

    def test_fetch_remote_materials_skips_download_failures(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, temp_root / "video_package")
            package_dir = files["storyboard"].parent

            manifest_path = package_dir / "scene-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["scenes"] = manifest["scenes"][:1]
            manifest["scenes"][0]["shots"] = manifest["scenes"][0]["shots"][:1]
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

            download_attempts = 0

            class _Response:
                def __init__(self, payload=None, *, raise_http=False, status_code=200):
                    self._payload = payload or {}
                    self._raise_http = raise_http
                    self.status_code = status_code

                def raise_for_status(self):
                    if self._raise_http:
                        raise requests.HTTPError("429 Too Many Requests", response=self)

                def json(self):
                    return self._payload

                def iter_content(self, chunk_size=262144):
                    yield b""

            class _Session:
                def get(self, url, **kwargs):
                    nonlocal download_attempts
                    if "commons.wikimedia.org/w/api.php" in url:
                        return _Response(
                            {
                                "query": {
                                    "pages": {
                                        "1": {
                                            "index": 1,
                                            "title": "File:Stock trading floor.webm",
                                            "imageinfo": [
                                                {
                                                    "url": "https://upload.wikimedia.org/fake/stock_trading_floor.webm",
                                                    "descriptionurl": "https://commons.wikimedia.org/wiki/File:Stock_trading_floor.webm",
                                                    "mime": "video/webm",
                                                }
                                            ],
                                        }
                                    }
                                }
                            }
                        )
                    download_attempts += 1
                    return _Response(raise_http=True, status_code=429)

                def __enter__(self):
                    return self

                def __exit__(self, exc_type, exc, tb):
                    return False

            with self.assertLogs("tradingagents.video.remote_materials", level="WARNING") as captured:
                with patch("tradingagents.video.remote_materials.requests.Session", return_value=_Session()):
                    result = fetch_remote_materials(
                        package_dir,
                        providers=["wikimedia"],
                        per_shot=1,
                    )

            self.assertEqual(len(result.downloaded_paths), 0)
            self.assertEqual(download_attempts, 1)
            payload = json.loads(result.manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["downloadedCount"], 0)
            self.assertEqual(payload["entries"], [])
            self.assertIn("rate limited", "\n".join(captured.output))


if __name__ == "__main__":
    unittest.main()