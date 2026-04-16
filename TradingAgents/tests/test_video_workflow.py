from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tradingagents.video.remote_materials import RemoteMaterialFetchResult
from tradingagents.video.workflow import build_report_video


class VideoWorkflowTests(unittest.TestCase):
    def test_auto_mode_prefers_package_render(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text("# NVDA 分析报告\n", encoding="utf-8")
            output_path = temp_root / "final.mp4"
            bgm_path = temp_root / "bgm.wav"
            bgm_path.write_bytes(b"fake")
            materials_dir = temp_root / "materials"
            materials_dir.mkdir()

            with patch("tradingagents.video.workflow.build_report_video_package", return_value=object()), patch(
                "tradingagents.video.workflow.write_report_video_package"
            ), patch("tradingagents.video.workflow.capture_package_screenshots"), patch(
                "tradingagents.video.workflow.synthesize_package_audio"
            ), patch(
                "tradingagents.video.workflow.render_package_video",
                return_value=output_path,
            ) as mock_render:
                result = build_report_video(
                    report_path,
                    output_path=output_path,
                    mode="auto",
                    background_music_path=bgm_path,
                    materials_dir=materials_dir,
                )

        self.assertEqual(result.mode, "package")
        self.assertEqual(result.output_video_path, output_path)
        self.assertEqual(result.background_music_path, bgm_path.resolve())
        self.assertEqual(result.materials_dir, materials_dir.resolve())
        self.assertTrue(mock_render.called)
        self.assertEqual(mock_render.call_args.kwargs["materials_dir"], materials_dir.resolve())

    def test_auto_mode_falls_back_to_oneclick_when_package_render_fails(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text("# TSLA 分析报告\n", encoding="utf-8")
            output_path = temp_root / "fallback.mp4"

            with patch("tradingagents.video.workflow.build_report_video_package", return_value=object()), patch(
                "tradingagents.video.workflow.write_report_video_package"
            ), patch(
                "tradingagents.video.workflow.capture_package_screenshots",
                side_effect=RuntimeError("playwright missing"),
            ), patch(
                "tradingagents.video.workflow.build_oneclick_video",
                return_value=output_path,
            ) as mock_oneclick:
                with self.assertLogs("tradingagents.video.workflow", level="WARNING") as captured:
                    result = build_report_video(
                        report_path,
                        output_path=output_path,
                        mode="auto",
                    )

        self.assertEqual(result.mode, "oneclick")
        self.assertEqual(result.output_video_path, output_path)
        self.assertTrue(mock_oneclick.called)
        self.assertIn("falling back to oneclick output", "\n".join(captured.output))

    def test_auto_mode_keeps_package_render_when_remote_materials_cover_capture_failure(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text("# ORCL 分析报告\n", encoding="utf-8")
            output_path = temp_root / "remote-final.mp4"
            materials_dir = temp_root / "materials"
            materials_dir.mkdir()
            remote_manifest_path = materials_dir / "remote-materials.json"
            downloaded_video = materials_dir / "scene-01-shot-01-pexels-01.mp4"
            downloaded_video.write_bytes(b"video")

            remote_result = RemoteMaterialFetchResult(
                materials_dir=materials_dir.resolve(),
                manifest_path=remote_manifest_path,
                providers=("pexels",),
                downloaded_paths=(downloaded_video.resolve(),),
                entries=(),
            )

            with patch("tradingagents.video.workflow.build_report_video_package", return_value=object()), patch(
                "tradingagents.video.workflow.write_report_video_package"
            ), patch(
                "tradingagents.video.workflow.fetch_remote_materials",
                return_value=remote_result,
            ), patch(
                "tradingagents.video.workflow.capture_package_screenshots",
                side_effect=RuntimeError("playwright missing"),
            ), patch(
                "tradingagents.video.workflow.synthesize_package_audio"
            ), patch(
                "tradingagents.video.workflow.render_package_video",
                return_value=output_path,
            ) as mock_render:
                with self.assertLogs("tradingagents.video.workflow", level="WARNING") as captured:
                    result = build_report_video(
                        report_path,
                        output_path=output_path,
                        mode="auto",
                        fetch_remote_materials_enabled=True,
                        remote_material_providers=["pexels"],
                    )

        self.assertEqual(result.mode, "package")
        self.assertEqual(result.output_video_path, output_path)
        self.assertEqual(result.materials_dir, materials_dir.resolve())
        self.assertEqual(result.remote_materials_manifest_path, remote_manifest_path)
        self.assertEqual(result.remote_materials_downloaded_count, 1)
        self.assertEqual(mock_render.call_args.kwargs["materials_dir"], materials_dir.resolve())
        self.assertTrue(mock_render.called)
        self.assertIn("continuing with local or remote materials only", "\n".join(captured.output))


if __name__ == "__main__":
    unittest.main()