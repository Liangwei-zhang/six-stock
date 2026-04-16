from __future__ import annotations

import json
import os
import time
import threading
import tempfile
import unittest
from pathlib import Path
import shutil
from unittest.mock import patch


try:
    from fastapi.testclient import TestClient

    from tradingagents.service.app import create_app
    from tradingagents.service.config import ServiceSettings, get_service_settings
    from tradingagents.service.execution_trace import ExecutionTraceArtifactManager
    from tradingagents.service.redis_metrics import RedisMetricsStore
    from tradingagents.service.redis_queue import RedisJobQueue
    from tradingagents.service.redis_store import RedisJobStore
    from tradingagents.service.report_artifacts import JobReportArtifactManager
    from tradingagents.service.schemas import AnalysisJob, AnalyzeRequest, AnalyzeResponse
    from tradingagents.service.worker import RedisQueueWorker
    from tradingagents.video.generator import build_report_video_package, write_report_video_package
    from tradingagents.video.remote_materials import RemoteMaterialCandidate
    from tests.redis_test_utils import FakeRedis
    from tests.webhook_test_utils import WebhookCaptureServer

    SERVICE_APP_AVAILABLE = True
    SERVICE_APP_IMPORT_ERROR = None
except ModuleNotFoundError as exc:
    SERVICE_APP_AVAILABLE = False
    SERVICE_APP_IMPORT_ERROR = str(exc)


@unittest.skipUnless(
    SERVICE_APP_AVAILABLE,
    f"service app tests require optional service dependencies: {SERVICE_APP_IMPORT_ERROR}",
)
class ServiceAppTests(unittest.TestCase):
    class _FakeJobQueue:
        def __init__(self):
            self.items: list[str] = []

        def enqueue(self, job_id: str) -> None:
            self.items.append(job_id)

        def dequeue(self) -> str | None:
            if not self.items:
                return None
            return self.items.pop(0)

    def _build_fake_redis_backends(self, queue_name: str = "tradingagents:jobs:test-app"):
        fake_redis = FakeRedis()
        return {
            "job_store": RedisJobStore(
                fake_redis,
                namespace=queue_name,
                description="fake-redis",
            ),
            "job_queue": RedisJobQueue(fake_redis, queue_name),
            "metrics_store": RedisMetricsStore(
                fake_redis,
                namespace=queue_name,
                history_size=50,
            ),
        }

    def setUp(self):
        self._env_patch = patch.dict(
            os.environ,
            {
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_URL": "",
                "TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN": "",
                "TRADINGAGENTS_SERVICE_REPORT_TRANSLATION_ENABLED": "0",
            },
            clear=False,
        )
        self._env_patch.start()
        get_service_settings.cache_clear()
        # Prevent real LLM API calls during tests (refiner used in ensure_markdown_report)
        self._refiner_patch = patch(
            "tradingagents.reports.runtime.refine_report_markdown_with_llm",
            side_effect=lambda *, raw_markdown, context: (
                "[//]: # (refined-report:v3)\n\n" + raw_markdown
            ),
        )
        self._refiner_patch.start()

    def tearDown(self):
        self._refiner_patch.stop()
        self._env_patch.stop()
        get_service_settings.cache_clear()

    def _response_payload(self, request_id: str, ticker: str = "NVDA") -> AnalyzeResponse:
        return AnalyzeResponse(
            request_id=request_id,
            status="succeeded",
            ticker=ticker,
            analysis_date="2026-01-15",
            selected_analysts=["market", "social", "news", "fundamentals"],
            llm_provider="openai",
            deep_model="gpt-5.4",
            quick_model="gpt-5.4-mini",
            output_language="English",
            final_action="BUY",
            final_decision_text="Buy with moderate conviction.",
            market_summary="Constructive market setup.",
            sentiment_summary="Positive sentiment.",
            news_summary="Supportive news flow.",
            fundamentals_summary="Strong fundamentals.",
            investment_debate_summary="Bull case wins.",
            risk_debate_summary="Risk remains manageable.",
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
                "neutral_history": "neutral",
                "history": "history",
                "judge_decision": "judge",
            },
            duration_ms=10,
            token_usage={
                "llm_calls": 1,
                "tool_calls": 0,
                "tokens_in": 0,
                "tokens_out": 0,
            },
        )

    def _create_dead_letter_job(
        self,
        backends,
        *,
        request_id: str,
        job_id: str,
        ticker: str = "NVDA",
        delivery_count: int = 2,
        reason_code: str = "provider_unavailable",
        reason_message: str = "temporary upstream failure",
    ):
        request = AnalyzeRequest(
            request_id=request_id,
            ticker=ticker,
            analysis_date="2026-01-15",
        )
        created = backends["job_store"].create_job(
            job_id=job_id,
            request_id=request.request_id or "",
            created_at="2026-01-01T00:00:00+00:00",
            request_payload=request.model_dump(mode="json"),
        )
        backends["job_store"].dead_letter_job(
            job_id=created.job_id,
            finished_at="2026-01-01T00:00:05+00:00",
            duration_ms=5000,
            error_payload={
                "code": reason_code,
                "message": reason_message,
                "retryable": True,
            },
        )
        backends["job_queue"].dead_letter(
            created.job_id,
            reason_code=reason_code,
            reason_message=reason_message,
            dead_lettered_at="2026-01-01T00:00:05+00:00",
            delivery_count=delivery_count,
        )
        return created

    def _create_queued_job(
        self,
        backends,
        *,
        request_id: str,
        job_id: str,
        ticker: str = "NVDA",
    ):
        request = AnalyzeRequest(
            request_id=request_id,
            ticker=ticker,
            analysis_date="2026-01-15",
        )
        created = backends["job_store"].create_job(
            job_id=job_id,
            request_id=request.request_id or "",
            created_at="2026-01-01T00:00:00+00:00",
            request_payload=request.model_dump(mode="json"),
        )
        backends["job_queue"].enqueue(created.job_id)
        return created

    def test_health_endpoint(self):
        expected_mode = get_service_settings().execution_mode
        with TestClient(create_app()) as client:
            response = client.get("/health")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "ok")
        self.assertIn("service", payload)
        self.assertEqual(payload["execution_mode"], expected_mode)

    def test_root_favicon_and_service_worker_endpoints(self):
        expected_mode = get_service_settings().execution_mode
        with TestClient(create_app()) as client:
            root_response = client.get("/", headers={"Accept": "text/html"})
            admin_response = client.get("/admin")
            root_json_response = client.get("/", headers={"Accept": "application/json"})
            favicon_response = client.get("/favicon.ico")
            service_worker_response = client.get("/sw.js")

        self.assertEqual(root_response.status_code, 200)
        self.assertIn("text/html", root_response.headers["content-type"])
        self.assertIn("TradingAgents Service", root_response.text)
        self.assertIn("Management Console", root_response.text)
        self.assertIn("Open API Docs", root_response.text)
        self.assertIn("Asset Library", root_response.text)
        self.assertIn("Video Studio", root_response.text)
        self.assertIn("Submit Analysis", root_response.text)
        self.assertIn("Queue Analysis Job", root_response.text)
        self.assertIn("submit-provider-select", root_response.text)
        self.assertIn("MiniMax", root_response.text)
        self.assertIn("OpenAI", root_response.text)
        self.assertIn("Recent Jobs", root_response.text)

        self.assertEqual(admin_response.status_code, 200)
        self.assertIn("text/html", admin_response.headers["content-type"])
        self.assertIn("Management Console", admin_response.text)

        self.assertEqual(root_json_response.status_code, 200)
        root_payload = root_json_response.json()
        self.assertEqual(root_payload["status"], "ok")
        self.assertEqual(root_payload["execution_mode"], expected_mode)
        self.assertEqual(root_payload["health_url"], "/health")
        self.assertEqual(root_payload["docs_url"], "/docs")
        self.assertEqual(root_payload["admin_url"], "/admin")
        self.assertEqual(root_payload["library_url"], "/library")
        self.assertEqual(root_payload["studio_url"], "/studio/video")

        self.assertEqual(favicon_response.status_code, 204)
        self.assertEqual(favicon_response.content, b"")

        self.assertEqual(service_worker_response.status_code, 204)
        self.assertEqual(service_worker_response.content, b"")

    def test_video_studio_page_and_package_apis(self):
        sample_report = """# ORCL 分析报告

- Request ID: req:studio:1
- 股票代码: ORCL

## 市场报告

企业软件与云基础设施需求保持稳定。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_artifacts_dir = temp_root / "generated"
            package_dir = report_artifacts_dir / "req-studio-1" / "video_package"
            report_path = temp_root / "report.md"
            report_path.write_text(sample_report, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            write_report_video_package(package, package_dir)
            materials_dir = package_dir / "materials"
            materials_dir.mkdir(parents=True, exist_ok=True)
            material_path = materials_dir / "scene-01-shot-01.jpg"
            material_path.write_bytes(b"fake-jpg")
            render_dir = package_dir / "render"
            render_dir.mkdir(parents=True, exist_ok=True)
            (render_dir / "final-video.mp4").write_bytes(b"fake-mp4")

            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=str(report_artifacts_dir),
                admin_token="secret-token",
            )

            with TestClient(create_app(settings)) as client:
                page_response = client.get("/studio/video")
                packages_response = client.get("/studio/video/api/packages")
                package_response = client.get(
                    "/studio/video/api/package",
                    params={"package_dir": str(package_dir)},
                )
                media_response = client.get(
                    "/studio/video/api/media",
                    params={
                        "package_dir": str(package_dir),
                        "relative_path": "report-view.html",
                    },
                )
                selection_response = client.post(
                    "/studio/video/api/material-selection",
                    json={
                        "packageDir": str(package_dir),
                        "sceneIndex": 1,
                        "shotIndex": 1,
                        "materialRelativePath": "materials/scene-01-shot-01.jpg",
                    },
                    headers={"X-TradingAgents-Admin-Token": "secret-token"},
                )

            self.assertEqual(page_response.status_code, 200)
            self.assertIn("TradingAgents Video Studio", page_response.text)
            self.assertIn("直接预览分镜", page_response.text)
            self.assertIn("镜头精修", page_response.text)
            self.assertIn("远端素材搜索", page_response.text)

            self.assertEqual(packages_response.status_code, 200)
            packages_payload = packages_response.json()
            self.assertTrue(
                any(item["packageDir"] == str(package_dir.resolve()) for item in packages_payload["items"])
            )

            self.assertEqual(package_response.status_code, 200)
            package_payload = package_response.json()
            self.assertEqual(package_payload["ticker"], "ORCL")
            self.assertEqual(package_payload["stats"]["materialAssetCount"], 1)
            self.assertEqual(package_payload["outputVideoRelativePath"], "render/final-video.mp4")
            self.assertIn("controls", package_payload["scenes"][0]["shots"][0])
            self.assertIn("remoteQueries", package_payload["scenes"][0]["shots"][0])

            self.assertEqual(media_response.status_code, 200)
            self.assertIn("text/html", media_response.headers["content-type"])

            self.assertEqual(selection_response.status_code, 200)
            selection_payload = selection_response.json()
            first_shot = selection_payload["scenes"][0]["shots"][0]
            self.assertEqual(first_shot["selection"]["selectionMode"], "manual")
            self.assertEqual(first_shot["selection"]["relativePath"], "materials/scene-01-shot-01.jpg")
            self.assertEqual(selection_payload["stats"]["manualSelectionCount"], 1)

    def test_asset_library_page_api_and_bundle_file_access(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_artifacts_dir = temp_root / "generated"
            report_manager = JobReportArtifactManager(str(report_artifacts_dir))
            trace_manager = ExecutionTraceArtifactManager(str(report_artifacts_dir))
            request_id = "req-library-1"
            job = AnalysisJob(
                job_id="job-library-1",
                request_id=request_id,
                status="succeeded",
                ticker="NVDA",
                analysis_date="2026-01-15",
                selected_analysts=["market", "social", "news", "fundamentals"],
                attempt_count=1,
                created_at="2026-01-15T08:00:00+00:00",
                started_at="2026-01-15T08:00:02+00:00",
                finished_at="2026-01-15T08:00:10+00:00",
                duration_ms=8000,
                error=None,
            )
            artifact = report_manager.ensure_markdown_report(
                job=job,
                result=self._response_payload(request_id, ticker="NVDA"),
            )
            trace_manager.append_event(
                request_id=request_id,
                event="analysis.started",
                data={"ticker": "NVDA"},
            )

            package_dir = report_artifacts_dir / request_id / "video_package"
            package = build_report_video_package(artifact.markdown_path, service_base_url="http://127.0.0.1:8020")
            write_report_video_package(package, package_dir)
            materials_dir = package_dir / "materials"
            materials_dir.mkdir(parents=True, exist_ok=True)
            (materials_dir / "scene-01-shot-01.jpg").write_bytes(b"jpg")
            render_dir = package_dir / "render"
            render_dir.mkdir(parents=True, exist_ok=True)
            (render_dir / "final-video.mp4").write_bytes(b"mp4")

            legacy_bundle_dir = report_artifacts_dir / "jobs" / "legacy-job-1"
            legacy_bundle_dir.mkdir(parents=True, exist_ok=True)
            (legacy_bundle_dir / "report.md").write_text(
                "# AAPL Analysis Report\n\n"
                "- Request ID: req-legacy-1\n"
                "- Ticker: AAPL\n"
                "- Analysis Date: 2026-01-16\n\n"
                "## Final Decision\n\n"
                "Hold.\n",
                encoding="utf-8",
            )
            (legacy_bundle_dir / "report.html").write_text("<h1>AAPL Analysis Report</h1>\n", encoding="utf-8")

            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=str(report_artifacts_dir),
                admin_token="secret-token",
            )

            with TestClient(create_app(settings)) as client:
                page_response = client.get("/library")
                api_response = client.get("/library/api/collections")
                bundle_manifest_response = client.get(
                    "/library/api/report-bundles/job-library-1/file",
                    params={"path": "manifest.json"},
                )
                bundle_markdown_response = client.get(
                    "/library/api/report-bundles/legacy-job-1/file",
                    params={"path": "report.md"},
                )

            self.assertEqual(page_response.status_code, 200)
            self.assertIn("研报资料库", page_response.text)
            self.assertIn("视频工作台", page_response.text)
            self.assertIn("Asset Library", page_response.text)

            self.assertEqual(api_response.status_code, 200)
            payload = api_response.json()
            self.assertEqual(payload["summary"]["reportsTotal"], 2)
            self.assertGreaterEqual(payload["summary"]["videoPackagesTotal"], 1)
            self.assertEqual(payload["summary"]["tracesTotal"], 1)
            self.assertGreaterEqual(payload["summary"]["materialAssetsTotal"], 1)

            library_item = next(item for item in payload["items"] if item["requestId"] == request_id)
            self.assertEqual(library_item["ticker"], "NVDA")
            self.assertEqual(library_item["kind"], "full")
            self.assertIsNotNone(library_item["report"])
            self.assertEqual(len(library_item["videoPackages"]), 1)
            self.assertEqual(library_item["trace"]["url"], f"/jobs/by-request/{request_id}/trace")
            self.assertTrue(
                any(document["relativePath"] == "report-refined.html" for document in library_item["report"]["documents"])
            )
            self.assertTrue(
                any(document["relativePath"] == "report.html" for document in library_item["report"]["documents"])
            )
            self.assertTrue(
                any(resource["label"] == "最终视频" for resource in library_item["videoPackages"][0]["resources"])
            )
            self.assertTrue(library_item["videoPackages"][0]["assetsPreview"])

            legacy_item = next(item for item in payload["items"] if item["requestId"] == "req-legacy-1")
            self.assertEqual(legacy_item["ticker"], "AAPL")
            self.assertEqual(legacy_item["kind"], "report-only")
            self.assertFalse(legacy_item["isOrphan"])

            self.assertEqual(bundle_manifest_response.status_code, 200)
            self.assertIn("application/json", bundle_manifest_response.headers["content-type"])
            self.assertEqual(bundle_manifest_response.json()["requestId"], request_id)

            self.assertEqual(bundle_markdown_response.status_code, 200)
            self.assertIn("text/markdown", bundle_markdown_response.headers["content-type"])
            self.assertIn("req-legacy-1", bundle_markdown_response.text)

    def test_video_studio_create_package_api(self):
        sample_report = """# AMD 分析报告

- Request ID: req:studio:create
- 股票代码: AMD

## 市场报告

数据中心和企业 AI 支出还在扩张。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_artifacts_dir = temp_root / "generated"
            report_source_dir = report_artifacts_dir / "incoming"
            report_source_dir.mkdir(parents=True, exist_ok=True)
            report_path = report_source_dir / "amd-report.md"
            report_path.write_text(sample_report, encoding="utf-8")
            package_dir = report_artifacts_dir / "created" / "video_package"

            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=str(report_artifacts_dir),
                admin_token="secret-token",
            )

            with patch("tradingagents.service.video_studio.capture_package_screenshots") as mock_capture, patch(
                "tradingagents.service.video_studio.synthesize_package_audio"
            ) as mock_tts:
                with TestClient(create_app(settings)) as client:
                    create_response = client.post(
                        "/studio/video/api/create-package",
                        json={
                            "reportPath": str(report_path),
                            "outputDir": str(package_dir),
                            "targetMinutes": 6.5,
                            "shotDensity": "standard",
                            "renderTemplate": "editorial_v1",
                            "ttsProvider": "silent",
                            "prepareRenderAssets": True,
                        },
                        headers={"X-TradingAgents-Admin-Token": "secret-token"},
                    )

            self.assertEqual(create_response.status_code, 200)
            payload = create_response.json()
            self.assertEqual(payload["createdPackageDir"], str(package_dir.resolve()))
            self.assertEqual(payload["package"]["packageDir"], str(package_dir.resolve()))
            self.assertEqual(payload["package"]["ticker"], "AMD")
            self.assertEqual(payload["package"]["shotDensity"], "standard")
            self.assertTrue(
                any(item["packageDir"] == str(package_dir.resolve()) for item in payload["packages"]["items"])
            )
            mock_capture.assert_called_once()
            mock_tts.assert_called_once()
            self.assertEqual(payload["preparedAssets"]["audioProvider"], "silent")

    def test_video_studio_create_package_api_accepts_request_id(self):
        sample_report = """# ORCL 分析报告

- Request ID: req:studio:create-by-request-id
- 股票代码: ORCL

## 市场报告

数据库订阅和云基础设施收入继续增长。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_artifacts_dir = temp_root / "generated"
            bundle_dir = report_artifacts_dir / "jobs" / "orcl-request-bundle"
            bundle_dir.mkdir(parents=True, exist_ok=True)
            report_path = bundle_dir / "report.md"
            refined_report_path = bundle_dir / "report-refined.md"
            report_path.write_text(sample_report, encoding="utf-8")
            refined_report_path.write_text(
                sample_report.replace("数据库订阅和云基础设施收入继续增长。", "数据库订阅增长延续，但执行上保持克制。"),
                encoding="utf-8",
            )
            package_dir = report_artifacts_dir / "created" / "request-id" / "video_package"

            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=str(report_artifacts_dir),
                admin_token="secret-token",
            )

            with TestClient(create_app(settings)) as client:
                create_response = client.post(
                    "/studio/video/api/create-package",
                    json={
                        "reportPath": "req:studio:create-by-request-id",
                        "outputDir": str(package_dir),
                        "targetMinutes": 5,
                        "shotDensity": "standard",
                        "renderTemplate": "editorial_v1",
                        "ttsProvider": "silent",
                        "prepareRenderAssets": False,
                    },
                    headers={"X-TradingAgents-Admin-Token": "secret-token"},
                )

            self.assertEqual(create_response.status_code, 200)
            payload = create_response.json()
            self.assertEqual(payload["reportPath"], str(refined_report_path.resolve()))
            self.assertEqual(payload["createdPackageDir"], str(package_dir.resolve()))
            self.assertEqual(payload["package"]["requestId"], "req:studio:create-by-request-id")
            self.assertEqual(payload["package"]["ticker"], "ORCL")

    def test_video_studio_remote_search_download_and_shot_overrides(self):
        sample_report = """# MSFT 分析报告

- Request ID: req:studio:remote
- 股票代码: MSFT

## 市场报告

云业务与企业软件需求稳定。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_artifacts_dir = temp_root / "generated"
            package_dir = report_artifacts_dir / "req-studio-remote" / "video_package"
            report_path = temp_root / "report.md"
            report_path.write_text(sample_report, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            write_report_video_package(package, package_dir)
            materials_dir = package_dir / "materials"
            materials_dir.mkdir(parents=True, exist_ok=True)

            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=str(report_artifacts_dir),
                admin_token="secret-token",
            )

            def _fake_download(*, session, candidate, materials_dir, scene_index, shot_index, ordinal, timeout_seconds=45):
                destination = materials_dir / f"scene-{scene_index:02d}-shot-{shot_index:02d}-{candidate.provider}-{ordinal:02d}.jpg"
                destination.write_bytes(b"remote")
                return destination

            with patch(
                "tradingagents.service.video_studio.search_remote_material_candidates",
                return_value=[
                    RemoteMaterialCandidate(
                        provider="wikimedia",
                        query="cloud data center",
                        url="https://upload.wikimedia.org/fake/cloud-data-center.jpg",
                        material_type="image",
                        page_url="https://commons.wikimedia.org/wiki/File:Cloud_data_center.jpg",
                        width=1280,
                        height=720,
                    )
                ],
            ), patch(
                "tradingagents.service.video_studio.download_remote_material_candidate",
                side_effect=_fake_download,
            ):
                with TestClient(create_app(settings)) as client:
                    search_response = client.get(
                        "/studio/video/api/remote-search",
                        params={
                            "package_dir": str(package_dir),
                            "scene_index": 1,
                            "shot_index": 1,
                            "provider": "wikimedia",
                            "query": "cloud data center",
                        },
                    )
                    override_response = client.post(
                        "/studio/video/api/shot-overrides",
                        json={
                            "packageDir": str(package_dir),
                            "sceneIndex": 1,
                            "shotIndex": 1,
                            "overrides": {
                                "timelineOrder": 2,
                                "durationWeight": 1.8,
                                "cameraMove": "pan_lr",
                                "cropBias": "right",
                                "motionStrength": 0.33,
                                "materialClipStartSeconds": 1.25,
                            },
                        },
                        headers={"X-TradingAgents-Admin-Token": "secret-token"},
                    )
                    download_response = client.post(
                        "/studio/video/api/remote-download",
                        json={
                            "packageDir": str(package_dir),
                            "sceneIndex": 1,
                            "shotIndex": 1,
                            "autoSelect": True,
                            "candidate": search_response.json()["items"][0],
                        },
                        headers={"X-TradingAgents-Admin-Token": "secret-token"},
                    )

            self.assertEqual(search_response.status_code, 200)
            search_payload = search_response.json()
            self.assertEqual(search_payload["provider"], "wikimedia")
            self.assertEqual(len(search_payload["items"]), 1)
            self.assertEqual(search_payload["items"][0]["materialType"], "image")

            self.assertEqual(override_response.status_code, 200)
            override_payload = override_response.json()
            controls = override_payload["scenes"][0]["shots"][0]["controls"]
            self.assertTrue(controls["hasOverride"])
            self.assertEqual(controls["cameraMove"], "pan_lr")
            self.assertEqual(controls["cropBias"], "right")
            self.assertEqual(controls["materialClipStartSeconds"], 1.25)
            self.assertEqual(override_payload["stats"]["shotOverrideCount"], 1)

            self.assertEqual(download_response.status_code, 200)
            download_payload = download_response.json()
            self.assertEqual(download_payload["downloadedRelativePath"], "materials/scene-01-shot-01-wikimedia-01.jpg")
            self.assertEqual(download_payload["package"]["stats"]["remoteDownloadedCount"], 1)
            self.assertEqual(
                download_payload["package"]["scenes"][0]["shots"][0]["selection"]["relativePath"],
                "materials/scene-01-shot-01-wikimedia-01.jpg",
            )

    def test_video_studio_render_requires_admin_token_and_returns_updated_package(self):
        sample_report = """# NVDA 分析报告

- Request ID: req:studio:render
- 股票代码: NVDA

## 市场报告

数据中心支出维持高位。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_artifacts_dir = temp_root / "generated"
            package_dir = report_artifacts_dir / "req-studio-render" / "video_package"
            report_path = temp_root / "report.md"
            report_path.write_text(sample_report, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            write_report_video_package(package, package_dir)
            materials_dir = package_dir / "materials"
            materials_dir.mkdir(parents=True, exist_ok=True)
            (materials_dir / "scene-01-shot-01.jpg").write_bytes(b"fake-jpg")
            render_dir = package_dir / "render"
            render_dir.mkdir(parents=True, exist_ok=True)
            output_path = render_dir / "final-video.mp4"
            output_path.write_bytes(b"fake-mp4")

            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=str(report_artifacts_dir),
                admin_token="secret-token",
            )

            with patch("tradingagents.service.video_studio.render_package_video", return_value=output_path):
                with TestClient(create_app(settings)) as client:
                    unauthorized = client.post(
                        "/studio/video/api/render",
                        json={"packageDir": str(package_dir)},
                    )
                    authorized = client.post(
                        "/studio/video/api/render",
                        json={"packageDir": str(package_dir)},
                        headers={"X-TradingAgents-Admin-Token": "secret-token"},
                    )

            self.assertEqual(unauthorized.status_code, 401)
            self.assertEqual(authorized.status_code, 200)
            payload = authorized.json()
            self.assertEqual(payload["outputVideoRelativePath"], "render/final-video.mp4")
            self.assertEqual(payload["package"]["packageDir"], str(package_dir.resolve()))

    def test_video_studio_render_returns_structured_error_when_dependencies_are_missing(self):
        sample_report = """# NVDA 分析报告

- Request ID: req:studio:render-missing-deps
- 股票代码: NVDA

## 市场报告

数据中心支出维持高位。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_artifacts_dir = temp_root / "generated"
            package_dir = report_artifacts_dir / "req-studio-render-missing-deps" / "video_package"
            report_path = temp_root / "report.md"
            report_path.write_text(sample_report, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            write_report_video_package(package, package_dir)

            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=str(report_artifacts_dir),
                admin_token="secret-token",
            )

            with patch(
                "tradingagents.service.video_studio.render_package_video",
                side_effect=RuntimeError("imageio-ffmpeg is required for video rendering. Install the video extras first."),
            ):
                with TestClient(create_app(settings)) as client:
                    response = client.post(
                        "/studio/video/api/render",
                        json={"packageDir": str(package_dir)},
                        headers={"X-TradingAgents-Admin-Token": "secret-token"},
                    )

            self.assertEqual(response.status_code, 503)
            payload = response.json()
            self.assertEqual(payload["detail"]["code"], "video_render_dependency_missing")
            self.assertIn("imageio-ffmpeg", payload["detail"]["message"])

    def test_video_studio_render_auto_captures_missing_scene_screenshots(self):
        sample_report = """# NVDA 分析报告

- Request ID: req:studio:auto-capture
- 股票代码: NVDA

## 市场报告

数据中心支出维持高位。
"""

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_artifacts_dir = temp_root / "generated"
            package_dir = report_artifacts_dir / "req-studio-auto-capture" / "video_package"
            report_path = temp_root / "report.md"
            report_path.write_text(sample_report, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            write_report_video_package(package, package_dir)
            render_dir = package_dir / "render"
            render_dir.mkdir(parents=True, exist_ok=True)
            output_path = render_dir / "final-video.mp4"
            output_path.write_bytes(b"fake-mp4")

            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=str(report_artifacts_dir),
                admin_token="secret-token",
            )

            def _fake_capture(package_dir_arg, *, html_report_url=None, overwrite=False, **kwargs):
                source_dir = Path(package_dir_arg)
                manifest = json.loads((source_dir / "scene-manifest.json").read_text(encoding="utf-8"))
                captures_dir = source_dir / "captures"
                captures_dir.mkdir(parents=True, exist_ok=True)
                created_paths: list[Path] = []
                for scene in manifest.get("scenes", []):
                    scene_index = int(scene["index"])
                    shot_capture_path = captures_dir / f"scene-{scene_index:02d}-shot-01.png"
                    primary_capture_path = captures_dir / f"scene-{scene_index:02d}.png"
                    shot_capture_path.write_bytes(b"fake-png")
                    shutil.copy2(shot_capture_path, primary_capture_path)
                    created_paths.append(primary_capture_path)
                return created_paths

            with patch(
                "tradingagents.service.video_studio.capture_package_screenshots",
                side_effect=_fake_capture,
            ) as mock_capture, patch(
                "tradingagents.service.video_studio.render_package_video",
                return_value=output_path,
            ) as mock_render:
                with TestClient(create_app(settings)) as client:
                    response = client.post(
                        "/studio/video/api/render",
                        json={"packageDir": str(package_dir)},
                        headers={"X-TradingAgents-Admin-Token": "secret-token"},
                    )

            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertEqual(payload["outputVideoRelativePath"], "render/final-video.mp4")
            self.assertTrue(mock_capture.called)
            self.assertTrue(mock_render.called)

    def test_metrics_endpoint(self):
        expected_mode = get_service_settings().execution_mode
        with TestClient(create_app()) as client:
            response = client.get("/metrics")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertIn("analyze_requests_total", payload)
        self.assertIn("job_status_counts", payload)
        self.assertEqual(payload["job_execution_backend"], "thread")
        self.assertIn("job_max_retries", payload)
        self.assertEqual(payload["job_timeout_seconds"], 0)
        self.assertIn("job_retention_seconds", payload)
        self.assertIn("job_retries_total", payload)
        self.assertIn("jobs_pruned_total", payload)
        self.assertIn("queue_metrics", payload)
        self.assertEqual(payload["execution_mode"], expected_mode)
        self.assertEqual(payload["queue_metrics"]["ready_depth"], 0)

    def test_prometheus_metrics_endpoint(self):
        with TestClient(create_app()) as client:
            response = client.get("/metrics/prometheus")

        self.assertEqual(response.status_code, 200)
        self.assertIn("text/plain", response.headers["content-type"])
        self.assertIn("# TYPE tradingagents_service_info gauge", response.text)
        self.assertIn("tradingagents_analyze_requests_total 0", response.text)
        self.assertIn('tradingagents_queue_depth{state="ready"} 0', response.text)
        self.assertIn('job_execution_backend="thread"', response.text)

    def test_analyst_catalog_endpoint(self):
        with TestClient(create_app()) as client:
            response = client.get("/analysis/analysts")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(
            payload["default_selected_analysts"],
            ["market", "social", "news", "fundamentals"],
        )
        self.assertEqual(
            [item["name"] for item in payload["items"]],
            ["market", "social", "news", "fundamentals"],
        )
        self.assertEqual(payload["items"][0]["label"], "Market Analyst")
        self.assertEqual(payload["items"][1]["report_field"], "sentiment")

    def test_sqlite_dispatch_backend_queues_jobs_without_local_execution(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="process",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=1,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                job_store_path=f"{temp_dir}/jobs.sqlite3",
                job_dispatch_backend="sqlite",
            )

            with TestClient(create_app(settings)) as client:
                submitted = client.post(
                    "/jobs",
                    json={
                        "request_id": "req-sqlite-dispatch-1",
                        "ticker": "NVDA",
                        "analysis_date": "2026-01-15",
                    },
                )
                self.assertEqual(submitted.status_code, 202)
                self.assertEqual(submitted.json()["status"], "queued")

                result_response = client.get(f"/jobs/{submitted.json()['job_id']}/result")
                self.assertEqual(result_response.status_code, 202)
                self.assertEqual(result_response.json()["job"]["status"], "queued")

                stock_result_response = client.get(
                    "/jobs/by-request/req-sqlite-dispatch-1/stock-result"
                )
                self.assertEqual(stock_result_response.status_code, 202)
                self.assertEqual(
                    stock_result_response.json()["tradingagents_status"],
                    "queued",
                )
                self.assertEqual(
                    stock_result_response.json()["trace_uri"],
                    "/jobs/by-request/req-sqlite-dispatch-1/trace",
                )
                self.assertIsNone(stock_result_response.json()["result_payload"])

                trace_response = client.get("/jobs/by-request/req-sqlite-dispatch-1/trace")
                self.assertEqual(trace_response.status_code, 202)
                self.assertEqual(trace_response.json()["job_status"], "queued")
                self.assertFalse(trace_response.json()["available"])
                self.assertEqual(trace_response.json()["items"], [])

    def test_sqlite_dispatch_metrics_include_worker_activity(self):
        from tradingagents.service.job_store import SQLiteJobStore
        from tradingagents.service.worker import SQLiteQueueWorker

        with tempfile.TemporaryDirectory() as temp_dir:
            store_path = f"{temp_dir}/jobs.sqlite3"
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="process",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=1,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                job_store_path=store_path,
                job_dispatch_backend="sqlite",
            )

            with TestClient(create_app(settings)) as client:
                submitted = client.post(
                    "/jobs",
                    json={
                        "request_id": "req-sqlite-metrics-1",
                        "ticker": "NVDA",
                        "analysis_date": "2026-01-15",
                    },
                )
                self.assertEqual(submitted.status_code, 202)

                worker = SQLiteQueueWorker(
                    job_store=SQLiteJobStore(store_path),
                    execution_backend="process",
                    process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                    poll_interval_ms=25,
                )
                self.assertTrue(worker.process_next_job())

                metrics = client.get("/metrics")
                self.assertEqual(metrics.status_code, 200)
                payload = metrics.json()
                self.assertEqual(payload["analyze_requests_total"], 1)
                self.assertEqual(payload["analyze_requests_succeeded"], 1)
                self.assertEqual(payload["jobs_submitted_total"], 1)
                self.assertEqual(payload["job_status_counts"]["succeeded"], 1)
                self.assertEqual(payload["queue_metrics"]["ready_depth"], 0)
                self.assertEqual(payload["queue_metrics"]["inflight_depth"], 0)

    def test_redis_dispatch_backend_queues_jobs_without_local_execution(self):
        backends = self._build_fake_redis_backends("tradingagents:jobs:test-app-queued")

        with patch(
            "tradingagents.service.app.RedisJobStore.from_url",
            return_value=backends["job_store"],
        ), patch(
            "tradingagents.service.app.RedisJobQueue.from_url",
            return_value=backends["job_queue"],
        ), patch(
            "tradingagents.service.app.RedisMetricsStore.from_url",
            return_value=backends["metrics_store"],
        ):
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="process",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=1,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                job_dispatch_backend="redis",
            )

            with TestClient(create_app(settings)) as client:
                submitted = client.post(
                    "/jobs",
                    json={
                        "request_id": "req-redis-dispatch-1",
                        "ticker": "NVDA",
                        "analysis_date": "2026-01-15",
                    },
                )
                self.assertEqual(submitted.status_code, 202)
                self.assertEqual(submitted.json()["status"], "queued")

                queued_items = backends["job_queue"]._redis.lrange(
                    backends["job_queue"]._queue_name,
                    0,
                    -1,
                )
                self.assertEqual(queued_items, [submitted.json()["job_id"]])

                result_response = client.get(f"/jobs/{submitted.json()['job_id']}/result")
                self.assertEqual(result_response.status_code, 202)
                self.assertEqual(result_response.json()["job"]["status"], "queued")

    def test_redis_dispatch_metrics_include_worker_activity(self):
        backends = self._build_fake_redis_backends("tradingagents:jobs:test-app-metrics")

        with patch(
            "tradingagents.service.app.RedisJobStore.from_url",
            return_value=backends["job_store"],
        ), patch(
            "tradingagents.service.app.RedisJobQueue.from_url",
            return_value=backends["job_queue"],
        ), patch(
            "tradingagents.service.app.RedisMetricsStore.from_url",
            return_value=backends["metrics_store"],
        ):
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="process",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=1,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                job_dispatch_backend="redis",
            )

            with TestClient(create_app(settings)) as client:
                submitted = client.post(
                    "/jobs",
                    json={
                        "request_id": "req-redis-metrics-1",
                        "ticker": "NVDA",
                        "analysis_date": "2026-01-15",
                    },
                )
                self.assertEqual(submitted.status_code, 202)

                worker = RedisQueueWorker(
                    job_store=backends["job_store"],
                    job_queue=backends["job_queue"],
                    metrics_store=backends["metrics_store"],
                    execution_backend="process",
                    process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                    poll_interval_ms=25,
                )
                self.assertTrue(worker.process_next_job())

                metrics = client.get("/metrics")
                self.assertEqual(metrics.status_code, 200)
                payload = metrics.json()
                self.assertEqual(payload["analyze_requests_total"], 1)
                self.assertEqual(payload["analyze_requests_succeeded"], 1)
                self.assertEqual(payload["jobs_submitted_total"], 1)
                self.assertEqual(payload["job_status_counts"]["succeeded"], 1)
                self.assertEqual(payload["queue_metrics"]["ready_depth"], 0)
                self.assertEqual(payload["queue_metrics"]["inflight_depth"], 0)
                self.assertEqual(payload["queue_metrics"]["claim_latency_ms"]["samples"], 1)

    def test_redis_dead_letter_endpoints_list_and_retry_job(self):
        queue_name = "tradingagents:jobs:test-app-dead-letter"
        backends = self._build_fake_redis_backends(queue_name)
        created = self._create_dead_letter_job(
            backends,
            request_id="req-app-dead-letter-1",
            job_id="job-app-dead-letter-1",
        )

        with patch(
            "tradingagents.service.app.RedisJobStore.from_url",
            return_value=backends["job_store"],
        ), patch(
            "tradingagents.service.app.RedisJobQueue.from_url",
            return_value=backends["job_queue"],
        ), patch(
            "tradingagents.service.app.RedisMetricsStore.from_url",
            return_value=backends["metrics_store"],
        ):
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="process",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=1,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                job_dispatch_backend="redis",
                admin_token="secret-token",
            )

            with TestClient(create_app(settings)) as client:
                listed = client.get(
                    "/jobs/dead-letter",
                    headers={"X-TradingAgents-Admin-Token": "secret-token"},
                )
                self.assertEqual(listed.status_code, 200)
                listed_payload = listed.json()
                self.assertEqual(listed_payload["total"], 1)
                self.assertEqual(listed_payload["items"][0]["job_id"], created.job_id)
                self.assertEqual(listed_payload["items"][0]["reason_code"], "provider_unavailable")

                retried = client.post(
                    f"/jobs/dead-letter/{created.job_id}/retry",
                    headers={"X-TradingAgents-Admin-Token": "secret-token"},
                )
                self.assertEqual(retried.status_code, 202)
                self.assertEqual(retried.json()["status"], "queued")
                self.assertEqual(backends["job_queue"].stats().dead_letter_depth, 0)

                worker = RedisQueueWorker(
                    job_store=backends["job_store"],
                    job_queue=backends["job_queue"],
                    metrics_store=backends["metrics_store"],
                    execution_backend="process",
                    process_worker_executor="tradingagents.service.test_executor:execute_analysis_to_payload",
                    poll_interval_ms=25,
                )
                self.assertTrue(worker.process_next_job())

                result = client.get(f"/jobs/{created.job_id}/result")
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json()["job"]["status"], "succeeded")

    def test_redis_dead_letter_bulk_retry_delete_and_inspection_endpoints(self):
        queue_name = "tradingagents:jobs:test-app-dead-letter-ops"
        backends = self._build_fake_redis_backends(queue_name)
        first = self._create_dead_letter_job(
            backends,
            request_id="req-app-dead-letter-ops-1",
            job_id="job-app-dead-letter-ops-1",
            delivery_count=3,
        )
        second = self._create_dead_letter_job(
            backends,
            request_id="req-app-dead-letter-ops-2",
            job_id="job-app-dead-letter-ops-2",
            delivery_count=4,
        )

        with patch(
            "tradingagents.service.app.RedisJobStore.from_url",
            return_value=backends["job_store"],
        ), patch(
            "tradingagents.service.app.RedisJobQueue.from_url",
            return_value=backends["job_queue"],
        ), patch(
            "tradingagents.service.app.RedisMetricsStore.from_url",
            return_value=backends["metrics_store"],
        ):
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="process",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=1,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                job_dispatch_backend="redis",
                admin_token="secret-token",
            )

            with TestClient(create_app(settings)) as client:
                inspection = client.get(f"/jobs/{first.job_id}/inspection")
                self.assertEqual(inspection.status_code, 200)
                inspection_payload = inspection.json()
                self.assertEqual(inspection_payload["dispatch_backend"], "redis")
                self.assertEqual(inspection_payload["request_payload"]["request_id"], "req-app-dead-letter-ops-1")
                self.assertEqual(inspection_payload["dead_letter"]["reason_code"], "provider_unavailable")
                self.assertEqual(inspection_payload["queue_delivery_count"], 3)

                dead_letter_detail = client.get(
                    f"/jobs/dead-letter/{first.job_id}",
                    headers={"X-TradingAgents-Admin-Token": "secret-token"},
                )
                self.assertEqual(dead_letter_detail.status_code, 200)
                self.assertEqual(dead_letter_detail.json()["delivery_count"], 3)

                batch_retry = client.post(
                    "/jobs/dead-letter/retry",
                    headers={"X-TradingAgents-Admin-Token": "secret-token"},
                    json={"job_ids": [first.job_id, "missing-dead-letter"], "limit": 10},
                )
                self.assertEqual(batch_retry.status_code, 200)
                batch_payload = batch_retry.json()
                self.assertEqual(batch_payload["requested_count"], 2)
                self.assertEqual(batch_payload["retried_count"], 1)
                self.assertEqual(batch_payload["failed_count"], 1)
                self.assertEqual(batch_payload["items"][0]["status"], "retried")
                self.assertEqual(batch_payload["items"][1]["status"], "failed")

                deleted = client.delete(
                    f"/jobs/dead-letter/{second.job_id}",
                    headers={"X-TradingAgents-Admin-Token": "secret-token"},
                )
                self.assertEqual(deleted.status_code, 200)
                self.assertEqual(deleted.json()["job"]["job_id"], second.job_id)

                listed = client.get(
                    "/jobs/dead-letter",
                    headers={"X-TradingAgents-Admin-Token": "secret-token"},
                )
                self.assertEqual(listed.status_code, 200)
                self.assertEqual(listed.json()["total"], 0)

    def test_operations_advisory_endpoint_exposes_autoscaling_and_alerts(self):
        queue_name = "tradingagents:jobs:test-app-advisory"
        backends = self._build_fake_redis_backends(queue_name)
        self._create_queued_job(
            backends,
            request_id="req-app-advisory-1",
            job_id="job-app-advisory-1",
        )
        self._create_queued_job(
            backends,
            request_id="req-app-advisory-2",
            job_id="job-app-advisory-2",
            ticker="MSFT",
        )
        self._create_dead_letter_job(
            backends,
            request_id="req-app-advisory-dl-1",
            job_id="job-app-advisory-dl-1",
        )
        backends["metrics_store"].record_queue_claimed(6500)

        with patch(
            "tradingagents.service.app.RedisJobStore.from_url",
            return_value=backends["job_store"],
        ), patch(
            "tradingagents.service.app.RedisJobQueue.from_url",
            return_value=backends["job_queue"],
        ), patch(
            "tradingagents.service.app.RedisMetricsStore.from_url",
            return_value=backends["metrics_store"],
        ):
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="process",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=1,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                job_dispatch_backend="redis",
                worker_autoscaling_min_workers=1,
                worker_autoscaling_max_workers=6,
                worker_autoscaling_target_queue_depth_per_worker=1,
                worker_autoscaling_scale_out_ready_age_seconds=1,
                worker_autoscaling_scale_out_claim_latency_ms=1000,
                worker_alert_ready_age_seconds=1,
                worker_alert_claim_latency_ms=5000,
                worker_alert_dead_letter_depth=1,
            )

            with TestClient(create_app(settings)) as client:
                advisory = client.get("/operations/advisory")
                self.assertEqual(advisory.status_code, 200)
                advisory_payload = advisory.json()
                self.assertGreaterEqual(
                    advisory_payload["worker_autoscaling"]["recommended_workers"],
                    3,
                )
                self.assertIn(
                    "queue_backlog",
                    advisory_payload["worker_autoscaling"]["reason_codes"],
                )
                self.assertIn(
                    "oldest_ready_age_high",
                    advisory_payload["worker_autoscaling"]["reason_codes"],
                )
                self.assertIn(
                    "claim_latency_high",
                    advisory_payload["worker_autoscaling"]["reason_codes"],
                )
                self.assertIn(
                    "dead_letter_present",
                    advisory_payload["worker_autoscaling"]["reason_codes"],
                )
                alert_codes = {item["code"] for item in advisory_payload["alerts"]}
                self.assertIn("queue_oldest_ready_age_high", alert_codes)
                self.assertIn("queue_claim_latency_high", alert_codes)
                self.assertIn("dead_letter_depth_high", alert_codes)

                metrics = client.get("/metrics")
                self.assertEqual(metrics.status_code, 200)
                self.assertIn("operational_advisory", metrics.json())

                prometheus = client.get("/metrics/prometheus")
                self.assertEqual(prometheus.status_code, 200)
                self.assertIn("tradingagents_autoscaling_recommended_workers", prometheus.text)
                self.assertIn(
                    'tradingagents_alert_state{code="dead_letter_depth_high",severity="critical"} 1',
                    prometheus.text,
                )

    @patch("tradingagents.service.app._execute_analysis")
    def test_local_job_pushes_stock_projection_webhook(self, mock_execute_analysis):
        mock_execute_analysis.return_value = self._response_payload("req-webhook-1")

        with tempfile.TemporaryDirectory() as reports_dir, WebhookCaptureServer() as webhook:
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=reports_dir,
                result_webhook_url=webhook.url,
                result_webhook_timeout_seconds=1,
                result_webhook_auth_token="push-secret",
            )
            with TestClient(create_app(settings)) as client:
                submitted = client.post(
                    "/jobs",
                    json={
                        "request_id": "req-webhook-1",
                        "ticker": "NVDA",
                        "analysis_date": "2026-01-15",
                    },
                )

                self.assertEqual(submitted.status_code, 202)

                deliveries = webhook.wait_for_requests(timeout=2.0)
                self.assertEqual(len(deliveries), 1)
                delivery = deliveries[0]
                self.assertEqual(delivery["headers"].get("authorization"), "Bearer push-secret")
                self.assertEqual(delivery["headers"].get("x-tradingagents-event"), "job_terminal")
                self.assertEqual(delivery["payload"]["projection"]["request_id"], "req-webhook-1")
                self.assertEqual(delivery["payload"]["projection"]["tradingagents_status"], "succeeded")
                self.assertEqual(delivery["payload"]["projection"]["final_action"], "BUY")
                self.assertEqual(
                    delivery["payload"]["projection"]["report_uri"],
                    "/jobs/by-request/req-webhook-1/report",
                )
                self.assertEqual(
                    delivery["payload"]["projection"]["trace_uri"],
                    "/jobs/by-request/req-webhook-1/trace",
                )
                self.assertEqual(
                    delivery["payload"]["projection"]["result_uri"],
                    "/jobs/by-request/req-webhook-1/result",
                )
                self.assertIsNone(delivery["payload"]["projection"]["result_payload"])

    @patch("tradingagents.service.app._execute_analysis")
    def test_job_endpoints(self, mock_execute_analysis):
        mock_execute_analysis.return_value = self._response_payload("req-job-1")

        with TestClient(create_app()) as client:
            submitted = client.post(
                "/jobs",
                json={
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )

            self.assertEqual(submitted.status_code, 202)
            job_id = submitted.json()["job_id"]

            deadline = time.monotonic() + 2.0
            result_response = None
            while time.monotonic() < deadline:
                result_response = client.get(f"/jobs/{job_id}/result")
                if result_response.status_code == 200:
                    break
                time.sleep(0.01)

        self.assertIsNotNone(result_response)
        self.assertEqual(result_response.status_code, 200)
        payload = result_response.json()
        self.assertEqual(payload["job"]["status"], "succeeded")
        self.assertEqual(payload["result"]["final_action"], "BUY")

    @patch("tradingagents.service.app._execute_analysis")
    def test_job_submission_is_idempotent_by_request_id(self, mock_execute_analysis):
        mock_execute_analysis.return_value = self._response_payload("req-idempotent-1")

        with TestClient(create_app()) as client:
            first = client.post(
                "/jobs",
                json={
                    "request_id": "req-idempotent-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )
            second = client.post(
                "/jobs",
                json={
                    "request_id": "req-idempotent-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )

        self.assertEqual(first.status_code, 202)
        self.assertEqual(second.status_code, 202)
        self.assertEqual(first.json()["job_id"], second.json()["job_id"])

    @patch("tradingagents.service.app._execute_analysis")
    def test_job_listing_supports_request_id_status_and_limit_filters(self, mock_execute_analysis):
        def execute(request, metrics_store=None, source="sync"):
            return self._response_payload(request.request_id or "generated-request-id", ticker=request.ticker)

        mock_execute_analysis.side_effect = execute

        with TestClient(create_app()) as client:
            first = client.post(
                "/jobs",
                json={
                    "request_id": "req-list-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )
            second = client.post(
                "/jobs",
                json={
                    "request_id": "req-list-2",
                    "ticker": "MSFT",
                    "analysis_date": "2026-01-15",
                },
            )

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                first_result = client.get(f"/jobs/{first.json()['job_id']}/result")
                second_result = client.get(f"/jobs/{second.json()['job_id']}/result")
                if first_result.status_code == 200 and second_result.status_code == 200:
                    break
                time.sleep(0.01)

            by_request = client.get("/jobs", params={"request_id": "req-list-2"})
            self.assertEqual(by_request.status_code, 200)
            by_request_payload = by_request.json()
            self.assertEqual(by_request_payload["total"], 1)
            self.assertEqual(len(by_request_payload["items"]), 1)
            self.assertEqual(by_request_payload["items"][0]["request_id"], "req-list-2")

            by_status = client.get("/jobs", params={"status": "succeeded", "limit": 1})
            self.assertEqual(by_status.status_code, 200)
            by_status_payload = by_status.json()
            self.assertEqual(by_status_payload["status"], "succeeded")
            self.assertEqual(by_status_payload["total"], 2)
            self.assertEqual(len(by_status_payload["items"]), 1)

    @patch("tradingagents.service.app._execute_analysis")
    def test_job_event_stream_emits_progress_snapshots(self, mock_execute_analysis):
        started = threading.Event()
        release = threading.Event()

        def slow_execute(request, metrics_store=None, source="sync"):
            started.set()
            release.wait(timeout=2.0)
            return self._response_payload(request.request_id or "generated-request-id", ticker=request.ticker)

        mock_execute_analysis.side_effect = slow_execute

        settings = ServiceSettings(
            title="TradingAgents Service",
            version="0.0.0-test",
            host="127.0.0.1",
            port=8000,
            reload=False,
            log_level="info",
            job_execution_backend="thread",
            job_workers=1,
            job_max_retries=0,
            job_timeout_seconds=0,
            job_retention_seconds=0,
            max_concurrent_sync_analyses=2,
            metrics_history_size=50,
        )

        snapshots = []

        with TestClient(create_app(settings)) as client:
            submitted = client.post(
                "/jobs",
                json={
                    "request_id": "req-stream-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )
            self.assertEqual(submitted.status_code, 202)
            self.assertTrue(started.wait(timeout=1.0))

            def release_later():
                time.sleep(0.35)
                release.set()

            releaser = threading.Thread(target=release_later, daemon=True)
            releaser.start()

            response = client.get(
                "/jobs/events?request_id=req-stream-1&poll_interval_ms=250"
            )
            self.assertEqual(response.status_code, 200)

            current_event = None
            for line in response.text.splitlines():
                if not line:
                    continue
                if line.startswith("event: "):
                    current_event = line.split(": ", 1)[1]
                    continue
                if not line.startswith("data: ") or current_event != "snapshot":
                    continue

                payload = json.loads(line.split(": ", 1)[1])
                jobs = payload["jobs"]["items"]
                if jobs:
                    snapshots.append(payload)

        statuses = [snapshot["jobs"]["items"][0]["status"] for snapshot in snapshots]
        self.assertGreaterEqual(len(statuses), 2)
        self.assertIn(statuses[0], {"queued", "running"})
        self.assertEqual(statuses[-1], "succeeded")

    @patch("tradingagents.service.app._execute_analysis")
    def test_job_lookup_by_request_id_endpoints(self, mock_execute_analysis):
        def execute(request, metrics_store=None, source="sync"):
            return self._response_payload(request.request_id or "generated-request-id", ticker=request.ticker)

        mock_execute_analysis.side_effect = execute

        with TestClient(create_app()) as client:
            submitted = client.post(
                "/jobs",
                json={
                    "request_id": "req-lookup-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )

            self.assertEqual(submitted.status_code, 202)
            submitted_payload = submitted.json()

            by_request = client.get("/jobs/by-request/req-lookup-1")
            self.assertEqual(by_request.status_code, 200)
            self.assertEqual(by_request.json()["job_id"], submitted_payload["job_id"])

            deadline = time.monotonic() + 2.0
            result_response = None
            while time.monotonic() < deadline:
                result_response = client.get("/jobs/by-request/req-lookup-1/result")
                if result_response.status_code == 200:
                    break
                time.sleep(0.01)

        self.assertIsNotNone(result_response)
        self.assertEqual(result_response.status_code, 200)
        self.assertEqual(result_response.json()["job"]["request_id"], "req-lookup-1")
        self.assertEqual(result_response.json()["result"]["final_action"], "BUY")

        with TestClient(create_app()) as client:
            submitted = client.post(
                "/jobs",
                json={
                    "request_id": "req-stock-lookup-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )

            self.assertEqual(submitted.status_code, 202)

            deadline = time.monotonic() + 2.0
            stock_result_response = None
            while time.monotonic() < deadline:
                stock_result_response = client.get(
                    "/jobs/by-request/req-stock-lookup-1/stock-result"
                )
                if stock_result_response.status_code == 200:
                    break
                time.sleep(0.01)

            compact_stock_result = client.get(
                "/jobs/by-request/req-stock-lookup-1/stock-result?include_full_result_payload=false"
            )

        self.assertIsNotNone(stock_result_response)
        self.assertEqual(stock_result_response.status_code, 200)
        stock_payload = stock_result_response.json()
        self.assertEqual(stock_payload["request_id"], "req-stock-lookup-1")
        self.assertEqual(stock_payload["tradingagents_status"], "succeeded")
        self.assertEqual(stock_payload["final_action"], "BUY")
        self.assertEqual(stock_payload["trace_uri"], "/jobs/by-request/req-stock-lookup-1/trace")
        self.assertEqual(stock_payload["report_uri"], "/jobs/by-request/req-stock-lookup-1/report")
        self.assertEqual(stock_payload["result_uri"], "/jobs/by-request/req-stock-lookup-1/result")
        self.assertEqual(stock_payload["result_payload"]["final_action"], "BUY")

        self.assertEqual(compact_stock_result.status_code, 200)
        self.assertIsNone(compact_stock_result.json()["result_payload"])

    def test_trace_endpoint_returns_request_execution_artifact(self):
        with tempfile.TemporaryDirectory() as reports_dir:
            settings = ServiceSettings(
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
                report_artifacts_dir=reports_dir,
            )

            with patch(
                "tradingagents.service.executor.get_service_settings",
                return_value=settings,
            ):
                with TestClient(create_app(settings)) as client:
                    submitted = client.post(
                        "/jobs",
                        json={
                            "request_id": "req-trace-1",
                            "ticker": "NVDA",
                            "analysis_date": "2026-01-15",
                        },
                    )
                    self.assertEqual(submitted.status_code, 202)

                    deadline = time.monotonic() + 2.0
                    trace_response = None
                    while time.monotonic() < deadline:
                        trace_response = client.get("/jobs/by-request/req-trace-1/trace")
                        if trace_response.status_code == 200 and trace_response.json()["available"]:
                            break
                        time.sleep(0.01)

        self.assertIsNotNone(trace_response)
        self.assertEqual(trace_response.status_code, 200)
        trace_payload = trace_response.json()
        self.assertEqual(trace_payload["request_id"], "req-trace-1")
        self.assertEqual(trace_payload["trace_uri"], "/jobs/by-request/req-trace-1/trace")
        self.assertEqual(trace_payload["job_status"], "succeeded")
        self.assertTrue(trace_payload["available"])
        self.assertGreaterEqual(len(trace_payload["items"]), 2)
        self.assertEqual(trace_payload["items"][0]["event"], "analysis_started")
        self.assertEqual(trace_payload["items"][-1]["event"], "analysis_completed")
        self.assertEqual(trace_payload["items"][0]["data"]["execution_mode"], "mock")
        self.assertEqual(trace_payload["items"][0]["data"]["ticker"], "NVDA")

    @patch("tradingagents.service.app._execute_analysis")
    def test_report_endpoint_returns_generated_markdown_artifact(self, mock_execute_analysis):
        mock_execute_analysis.return_value = self._response_payload("req-report-1", ticker="ORCL")

        with tempfile.TemporaryDirectory() as reports_dir:
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=reports_dir,
            )

            with TestClient(create_app(settings)) as client:
                submitted = client.post(
                    "/jobs",
                    json={
                        "request_id": "req-report-1",
                        "ticker": "ORCL",
                        "analysis_date": "2026-01-15",
                    },
                )
                self.assertEqual(submitted.status_code, 202)

                deadline = time.monotonic() + 2.0
                report_response = None
                html_report_response = None
                zh_report_response = None
                zh_html_report_response = None
                while time.monotonic() < deadline:
                    report_response = client.get("/jobs/by-request/req-report-1/report")
                    if report_response.status_code == 200:
                        break
                    time.sleep(0.01)

                job_id = submitted.json()["job_id"]
                zh_report_path = Path(reports_dir) / "jobs" / job_id / "report-zh.md"
                refined_report_path = Path(reports_dir) / "jobs" / job_id / "report-refined.md"
                zh_report_path.write_text(
                    "# ORCL 中文研报\n\n## 结论\n\n继续观察。\n",
                    encoding="utf-8",
                )

                html_report_response = client.get(
                    "/jobs/by-request/req-report-1/report?format=html",
                    headers={"Accept": "text/html"},
                )
                zh_report_response = client.get(
                    "/jobs/by-request/req-report-1/report?lang=zh"
                )
                zh_html_report_response = client.get(
                    "/jobs/by-request/req-report-1/report?lang=zh&format=html",
                    headers={"Accept": "text/html"},
                )

            with TestClient(create_app(settings)) as archived_client:
                archived_report_response = archived_client.get(
                    "/jobs/by-request/req-report-1/report"
                )
                archived_zh_report_response = archived_client.get(
                    "/jobs/by-request/req-report-1/report?lang=zh"
                )

        self.assertIsNotNone(report_response)
        self.assertEqual(report_response.status_code, 200)
        self.assertIn("text/markdown", report_response.headers["content-type"])
        self.assertIn("# ORCL Analysis Report", report_response.text)
        self.assertIn("Final action: BUY", report_response.text)
        self.assertIsNotNone(html_report_response)
        self.assertEqual(html_report_response.status_code, 200)
        self.assertIn("text/html", html_report_response.headers["content-type"])
        self.assertIn("TradingAgents Research Report", html_report_response.text)
        self.assertIn("Raw Markdown", html_report_response.text)
        self.assertIn("JSON Result", html_report_response.text)
        self.assertIn("ORCL Analysis Report", html_report_response.text)
        self.assertIsNotNone(zh_report_response)
        self.assertEqual(zh_report_response.status_code, 200)
        self.assertIn("text/markdown", zh_report_response.headers["content-type"])
        self.assertIn("# ORCL 中文研报", zh_report_response.text)
        self.assertIsNotNone(zh_html_report_response)
        self.assertEqual(zh_html_report_response.status_code, 200)
        self.assertIn("text/html", zh_html_report_response.headers["content-type"])
        self.assertIn("Simplified Chinese", zh_html_report_response.text)
        self.assertIn("ORCL 中文研报", zh_html_report_response.text)
        self.assertEqual(archived_report_response.status_code, 200)
        self.assertIn("# ORCL Analysis Report", archived_report_response.text)
        self.assertEqual(archived_zh_report_response.status_code, 200)
        self.assertIn("# ORCL 中文研报", archived_zh_report_response.text)

    @patch("tradingagents.service.report_artifacts.translate_report_markdown")
    @patch("tradingagents.service.app._execute_analysis")
    def test_zh_report_request_rebuilds_missing_translation_artifact(self, mock_execute_analysis, mock_translate_report):
        mock_execute_analysis.return_value = self._response_payload("req-report-zh-lazy", ticker="IVN")
        mock_translate_report.return_value = "# IVN 中文研报\n\n## 结论\n\n继续观察。\n"

        with tempfile.TemporaryDirectory() as reports_dir:
            settings = ServiceSettings(
                title="TradingAgents Service",
                version="0.0.0-test",
                host="127.0.0.1",
                port=8000,
                reload=False,
                log_level="info",
                job_execution_backend="thread",
                job_workers=1,
                job_max_retries=0,
                job_timeout_seconds=0,
                job_retention_seconds=0,
                max_concurrent_sync_analyses=2,
                metrics_history_size=50,
                report_artifacts_dir=reports_dir,
                report_translation_enabled=True,
            )

            with TestClient(create_app(settings)) as client:
                submitted = client.post(
                    "/jobs",
                    json={
                        "request_id": "req-report-zh-lazy",
                        "ticker": "IVN",
                        "analysis_date": "2026-01-15",
                    },
                )
                self.assertEqual(submitted.status_code, 202)

                deadline = time.monotonic() + 2.0
                report_response = None
                while time.monotonic() < deadline:
                    report_response = client.get("/jobs/by-request/req-report-zh-lazy/report")
                    if report_response.status_code == 200:
                        break
                    time.sleep(0.01)

                self.assertIsNotNone(report_response)
                self.assertEqual(report_response.status_code, 200)

                job_id = submitted.json()["job_id"]
                zh_report_path = Path(reports_dir) / "jobs" / job_id / "report-zh.md"

                deadline = time.monotonic() + 2.0
                while time.monotonic() < deadline and not zh_report_path.is_file():
                    time.sleep(0.01)

                self.assertTrue(zh_report_path.is_file())
                zh_report_path.unlink()
                self.assertFalse(zh_report_path.exists())

                zh_report_response = client.get("/jobs/by-request/req-report-zh-lazy/report?lang=zh")

                self.assertEqual(zh_report_response.status_code, 200)
                self.assertIn("# IVN 中文研报", zh_report_response.text)
                self.assertTrue(zh_report_path.is_file())

        self.assertGreaterEqual(mock_translate_report.call_count, 2)

    @patch("tradingagents.service.app._execute_analysis")
    def test_terminal_job_can_be_deleted_by_job_id_and_request_id(self, mock_execute_analysis):
        def execute(request, metrics_store=None, source="sync"):
            return self._response_payload(request.request_id or "generated-request-id", ticker=request.ticker)

        mock_execute_analysis.side_effect = execute

        with TestClient(create_app()) as client:
            first = client.post(
                "/jobs",
                json={
                    "request_id": "req-delete-app-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )
            second = client.post(
                "/jobs",
                json={
                    "request_id": "req-delete-app-2",
                    "ticker": "MSFT",
                    "analysis_date": "2026-01-15",
                },
            )

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                first_result = client.get(f"/jobs/{first.json()['job_id']}/result")
                second_result = client.get(f"/jobs/{second.json()['job_id']}/result")
                if first_result.status_code == 200 and second_result.status_code == 200:
                    break
                time.sleep(0.01)

            deleted_by_job_id = client.delete(f"/jobs/{first.json()['job_id']}")
            self.assertEqual(deleted_by_job_id.status_code, 200)
            self.assertTrue(deleted_by_job_id.json()["deleted"])
            self.assertEqual(deleted_by_job_id.json()["job"]["request_id"], "req-delete-app-1")

            deleted_by_request_id = client.delete("/jobs/by-request/req-delete-app-2")
            self.assertEqual(deleted_by_request_id.status_code, 200)
            self.assertTrue(deleted_by_request_id.json()["deleted"])
            self.assertEqual(deleted_by_request_id.json()["job"]["request_id"], "req-delete-app-2")

            self.assertEqual(client.get(f"/jobs/{first.json()['job_id']}").status_code, 404)
            self.assertEqual(client.get("/jobs/by-request/req-delete-app-2").status_code, 404)

    @patch("tradingagents.service.app._execute_analysis")
    def test_manual_prune_endpoint_removes_terminal_jobs(self, mock_execute_analysis):
        def execute(request, metrics_store=None, source="sync"):
            return self._response_payload(request.request_id or "generated-request-id", ticker=request.ticker)

        mock_execute_analysis.side_effect = execute

        with TestClient(create_app()) as client:
            first = client.post(
                "/jobs",
                json={
                    "request_id": "req-prune-app-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )
            second = client.post(
                "/jobs",
                json={
                    "request_id": "req-prune-app-2",
                    "ticker": "MSFT",
                    "analysis_date": "2026-01-15",
                },
            )

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                first_result = client.get(f"/jobs/{first.json()['job_id']}/result")
                second_result = client.get(f"/jobs/{second.json()['job_id']}/result")
                if first_result.status_code == 200 and second_result.status_code == 200:
                    break
                time.sleep(0.01)

            prune_response = client.post("/jobs/prune", params={"older_than_seconds": 0})
            self.assertEqual(prune_response.status_code, 200)
            prune_payload = prune_response.json()
            self.assertEqual(prune_payload["pruned_count"], 2)
            self.assertEqual(prune_payload["older_than_seconds"], 0)
            self.assertEqual(prune_payload["remaining_jobs_total"], 0)

            listed = client.get("/jobs")
            self.assertEqual(listed.status_code, 200)
            self.assertEqual(listed.json()["total"], 0)

    @patch("tradingagents.service.app._execute_analysis")
    def test_admin_token_protects_delete_and_prune_endpoints(self, mock_execute_analysis):
        def execute(request, metrics_store=None, source="sync"):
            return self._response_payload(request.request_id or "generated-request-id", ticker=request.ticker)

        mock_execute_analysis.side_effect = execute

        settings = ServiceSettings(
            title="TradingAgents Service",
            version="0.0.0-test",
            host="127.0.0.1",
            port=8000,
            reload=False,
            log_level="info",
            job_execution_backend="thread",
            job_workers=1,
            job_max_retries=0,
            job_timeout_seconds=0,
            job_retention_seconds=0,
            max_concurrent_sync_analyses=2,
            metrics_history_size=50,
            admin_token="secret-token",
        )

        with TestClient(create_app(settings)) as client:
            submitted = client.post(
                "/jobs",
                json={
                    "request_id": "req-admin-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                result = client.get(f"/jobs/{submitted.json()['job_id']}/result")
                if result.status_code == 200:
                    break
                time.sleep(0.01)

            unauthorized_delete = client.delete(f"/jobs/{submitted.json()['job_id']}")
            self.assertEqual(unauthorized_delete.status_code, 401)
            self.assertEqual(
                unauthorized_delete.json()["detail"]["code"],
                "admin_auth_required",
            )

            unauthorized_prune = client.post("/jobs/prune", params={"older_than_seconds": 0})
            self.assertEqual(unauthorized_prune.status_code, 401)
            self.assertEqual(
                unauthorized_prune.json()["detail"]["code"],
                "admin_auth_required",
            )

            unauthorized_dead_letter_list = client.get("/jobs/dead-letter")
            self.assertEqual(unauthorized_dead_letter_list.status_code, 401)
            self.assertEqual(
                unauthorized_dead_letter_list.json()["detail"]["code"],
                "admin_auth_required",
            )

            unauthorized_dead_letter_retry = client.post("/jobs/dead-letter/missing/retry")
            self.assertEqual(unauthorized_dead_letter_retry.status_code, 401)
            self.assertEqual(
                unauthorized_dead_letter_retry.json()["detail"]["code"],
                "admin_auth_required",
            )

            authorized_delete = client.delete(
                f"/jobs/{submitted.json()['job_id']}",
                headers={"X-TradingAgents-Admin-Token": "secret-token"},
            )
            self.assertEqual(authorized_delete.status_code, 200)

            authorized_prune = client.post(
                "/jobs/prune",
                params={"older_than_seconds": 0},
                headers={"X-TradingAgents-Admin-Token": "secret-token"},
            )
            self.assertEqual(authorized_prune.status_code, 200)

            authorized_dead_letter_list = client.get(
                "/jobs/dead-letter",
                headers={"X-TradingAgents-Admin-Token": "secret-token"},
            )
            self.assertEqual(authorized_dead_letter_list.status_code, 200)
            self.assertEqual(authorized_dead_letter_list.json()["total"], 0)

            authorized_dead_letter_retry = client.post(
                "/jobs/dead-letter/missing/retry",
                headers={"X-TradingAgents-Admin-Token": "secret-token"},
            )
            self.assertEqual(authorized_dead_letter_retry.status_code, 409)
            self.assertEqual(
                authorized_dead_letter_retry.json()["detail"]["code"],
                "dead_letter_not_supported",
            )

    @patch("tradingagents.service.app._execute_analysis")
    def test_cancel_queued_job_endpoint(self, mock_execute_analysis):
        started = threading.Event()
        release = threading.Event()

        def slow_execute(request, metrics_store=None, source="sync"):
            started.set()
            release.wait(timeout=2.0)
            return self._response_payload(request.request_id or "generated-request-id", ticker=request.ticker)

        mock_execute_analysis.side_effect = slow_execute

        settings = ServiceSettings(
            title="TradingAgents Service",
            version="0.0.0-test",
            host="127.0.0.1",
            port=8000,
            reload=False,
            log_level="info",
            job_execution_backend="thread",
            job_workers=1,
            job_max_retries=0,
            job_timeout_seconds=0,
            job_retention_seconds=0,
            max_concurrent_sync_analyses=2,
            metrics_history_size=50,
        )

        with TestClient(create_app(settings)) as client:
            running = client.post(
                "/jobs",
                json={
                    "request_id": "req-running-app-1",
                    "ticker": "NVDA",
                    "analysis_date": "2026-01-15",
                },
            )
            started.wait(timeout=1.0)

            queued = client.post(
                "/jobs",
                json={
                    "request_id": "req-queued-app-1",
                    "ticker": "MSFT",
                    "analysis_date": "2026-01-15",
                },
            )
            canceled = client.post(f"/jobs/{queued.json()['job_id']}/cancel")

        release.set()

        self.assertEqual(running.status_code, 202)
        self.assertEqual(queued.status_code, 202)
        self.assertEqual(canceled.status_code, 200)
        self.assertEqual(canceled.json()["status"], "canceled")