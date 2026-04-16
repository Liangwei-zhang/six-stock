import importlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from typer.testing import CliRunner

from tradingagents.video.capture import _anchor_candidates, _resolve_html_source
from tradingagents.video.package_io import resolve_package_paths
from tradingagents.video.remote_materials import RemoteMaterialFetchResult
from tradingagents.video.service_e2e import ServiceE2EResult, ServiceReportUrls


RUNNER = CliRunner()


class VideoCliAndCaptureTests(unittest.TestCase):
    def test_video_cli_module_imports(self):
        module = importlib.import_module("tradingagents.video.cli")
        self.assertTrue(hasattr(module, "app"))

    def test_video_cli_registers_oneclick_command(self):
        module = importlib.import_module("tradingagents.video.cli")
        command_names = [command.name for command in module.app.registered_commands]
        self.assertIn("oneclick", command_names)
        self.assertIn("service-e2e", command_names)

    def test_anchor_candidates_support_bilingual_aliases(self):
        zh_candidates = _anchor_candidates("执行决策")
        en_candidates = _anchor_candidates("Executive Decision")

        self.assertIn("执行决策", zh_candidates)
        self.assertIn("Executive Decision", zh_candidates)
        self.assertIn("执行决策", en_candidates)
        self.assertIn("Executive Decision", en_candidates)

    def test_anchor_candidates_keep_unknown_anchor(self):
        self.assertEqual(_anchor_candidates("Unknown Heading"), ["Unknown Heading"])

    def test_resolve_html_source_prefers_local_snapshot_when_no_explicit_url(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            package_dir = Path(temp_dir)
            paths = resolve_package_paths(package_dir)
            paths.html_snapshot_path.write_text("<html></html>", encoding="utf-8")

            source = _resolve_html_source(
                manifest={"htmlReportUrl": "http://127.0.0.1:8020/report.html"},
                paths=paths,
                html_report_url=None,
            )

        self.assertEqual(source, paths.html_snapshot_path.as_uri())

    def test_resolve_html_source_keeps_explicit_remote_url_override(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            package_dir = Path(temp_dir)
            paths = resolve_package_paths(package_dir)
            paths.html_snapshot_path.write_text("<html></html>", encoding="utf-8")

            source = _resolve_html_source(
                manifest={"htmlReportUrl": "http://127.0.0.1:8020/report.html"},
                paths=paths,
                html_report_url="http://127.0.0.1:9999/live.html",
            )

        self.assertEqual(source, "http://127.0.0.1:9999/live.html")

    def test_render_command_fetches_remote_materials_before_render(self):
        module = importlib.import_module("tradingagents.video.cli")

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            package_dir = temp_root / "video_package"
            package_dir.mkdir()
            downloaded_materials_dir = temp_root / "downloaded-materials"
            downloaded_materials_dir.mkdir()
            output_path = temp_root / "final.mp4"

            remote_result = RemoteMaterialFetchResult(
                materials_dir=downloaded_materials_dir.resolve(),
                manifest_path=downloaded_materials_dir / "remote-materials.json",
                providers=("pexels",),
                downloaded_paths=(downloaded_materials_dir / "scene-01-shot-01-pexels-01.mp4",),
                entries=(),
            )

            with patch("tradingagents.video.cli.fetch_remote_materials", return_value=remote_result) as mock_fetch, patch(
                "tradingagents.video.cli.render_package_video",
                return_value=output_path,
            ) as mock_render:
                result = RUNNER.invoke(
                    module.app,
                    [
                        "render",
                        str(package_dir),
                        "--fetch-remote-materials",
                        "--remote-material-provider",
                        "pexels",
                    ],
                )

        self.assertEqual(result.exit_code, 0)
        self.assertIn("Downloaded 1 remote materials into:", result.stdout)
        self.assertEqual(mock_fetch.call_args.kwargs["providers"], ["pexels"])
        self.assertEqual(mock_render.call_args.kwargs["materials_dir"], downloaded_materials_dir.resolve())

    def test_build_command_continues_when_capture_fails_but_remote_materials_exist(self):
        module = importlib.import_module("tradingagents.video.cli")

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text("# NVDA report\n", encoding="utf-8")
            output_dir = temp_root / "video_package"
            downloaded_materials_dir = output_dir / "materials"
            final_video_path = temp_root / "final.mp4"

            remote_result = RemoteMaterialFetchResult(
                materials_dir=downloaded_materials_dir.resolve(),
                manifest_path=downloaded_materials_dir / "remote-materials.json",
                providers=("pexels",),
                downloaded_paths=(downloaded_materials_dir / "scene-01-shot-01-pexels-01.mp4",),
                entries=(),
            )

            with patch("tradingagents.video.cli.build_report_video_package", return_value=object()), patch(
                "tradingagents.video.cli.write_report_video_package"
            ), patch(
                "tradingagents.video.cli.fetch_remote_materials",
                return_value=remote_result,
            ), patch(
                "tradingagents.video.cli.capture_package_screenshots",
                side_effect=RuntimeError("playwright missing"),
            ), patch(
                "tradingagents.video.cli.count_material_assets",
                return_value=1,
            ), patch("tradingagents.video.cli.synthesize_package_audio"), patch(
                "tradingagents.video.cli.render_package_video",
                return_value=final_video_path,
            ) as mock_render:
                result = RUNNER.invoke(
                    module.app,
                    [
                        "build",
                        str(report_path),
                        "--output-dir",
                        str(output_dir),
                        "--fetch-remote-materials",
                        "--remote-material-provider",
                        "pexels",
                    ],
                )

        self.assertEqual(result.exit_code, 0)
        self.assertIn("Downloaded 1 remote materials into:", result.stdout)
        self.assertIn("Note: screenshot capture failed; continuing with local or remote materials only.", result.stdout)
        self.assertEqual(mock_render.call_args.kwargs["materials_dir"], downloaded_materials_dir.resolve())

    def test_service_e2e_command_prints_remote_material_summary(self):
        module = importlib.import_module("tradingagents.video.cli")

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            materials_dir = temp_root / "materials"
            remote_manifest_path = materials_dir / "remote-materials.json"
            service_result = ServiceE2EResult(
                request_id="req-e2e-1",
                job_id="job-e2e-1",
                final_action="BUY",
                output_dir=temp_root,
                request_payload_path=temp_root / "job-request.json",
                result_payload_path=temp_root / "job-result.json",
                english_report_path=temp_root / "report.md",
                english_html_path=temp_root / "report.html",
                chinese_report_path=temp_root / "report-zh.md",
                chinese_html_path=temp_root / "report-zh.html",
                youtube_description_path=temp_root / "youtube-description.txt",
                summary_path=temp_root / "summary.json",
                video_path=temp_root / "final.mp4",
                render_mode="package",
                video_package_dir=temp_root / "video-package",
                background_music_path=None,
                materials_dir=materials_dir,
                remote_materials_manifest_path=remote_manifest_path,
                remote_materials_downloaded_count=2,
                report_urls=ServiceReportUrls(
                    result="http://127.0.0.1:8020/jobs/by-request/req-e2e-1/result",
                    english_markdown="http://127.0.0.1:8020/jobs/by-request/req-e2e-1/report",
                    english_html="http://127.0.0.1:8020/jobs/by-request/req-e2e-1/report?format=html",
                    chinese_markdown="http://127.0.0.1:8020/jobs/by-request/req-e2e-1/report?lang=zh",
                    chinese_html="http://127.0.0.1:8020/jobs/by-request/req-e2e-1/report?lang=zh&format=html",
                ),
            )

            with patch("tradingagents.video.cli.run_service_e2e", return_value=service_result) as mock_run:
                result = RUNNER.invoke(
                    module.app,
                    [
                        "service-e2e",
                        "NVDA",
                        "2026-04-09",
                        "--fetch-remote-materials",
                        "--remote-material-provider",
                        "pexels",
                    ],
                )

        self.assertEqual(result.exit_code, 0)
        self.assertIn("Remote materials manifest:", result.stdout)
        self.assertIn("Remote materials downloaded: 2", result.stdout)
        self.assertTrue(mock_run.call_args.kwargs["fetch_remote_materials"])
        self.assertEqual(mock_run.call_args.kwargs["remote_material_providers"], ["pexels"])


if __name__ == "__main__":
    unittest.main()