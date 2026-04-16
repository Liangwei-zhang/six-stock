import json
import tempfile
import unittest
from pathlib import Path

from tradingagents.video.generator import build_report_video_package, write_report_video_package
from tradingagents.video.materials import (
    build_material_index,
    resolve_material_type,
    resolve_materials_dir,
    save_manual_material_selection,
)


SAMPLE_REPORT = """# NVDA 分析报告

- Request ID: req:nvda:materials
- 股票代码: NVDA

## 执行决策

维持观察。

## 市场报告

价格靠近关键均线，成交量尚未明显放大。

## 新闻报告

数据中心与 AI 芯片需求仍是主要催化。
"""


class VideoMaterialsTests(unittest.TestCase):
    def test_build_material_index_prefers_exact_scene_shot_filename(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, temp_root / "video_package")
            package_dir = files["storyboard"].parent

            materials_dir = temp_root / "materials"
            materials_dir.mkdir()
            exact_path = materials_dir / "scene-01-shot-01.mp4"
            exact_path.write_bytes(b"video")
            (materials_dir / "market-report-floor.mp4").write_bytes(b"generic")

            index_path = build_material_index(package_dir, materials_dir=materials_dir)

            self.assertIsNotNone(index_path)
            payload = json.loads(Path(index_path).read_text(encoding="utf-8"))
            first_entry = next(
                entry
                for entry in payload["entries"]
                if entry["sceneIndex"] == 1 and entry["shotIndex"] == 1
            )
            self.assertEqual(Path(first_entry["materialPath"]), exact_path.resolve())
            self.assertEqual(first_entry["materialType"], "video")
            self.assertIn("scene-shot-name", first_entry["matchedBy"])

    def test_resolve_material_helpers_cover_default_package_materials_dir(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            package_dir = temp_root / "video_package"
            materials_dir = package_dir / "materials"
            materials_dir.mkdir(parents=True)

            self.assertEqual(resolve_material_type(materials_dir / "hero.png"), "image")
            self.assertEqual(resolve_material_type(materials_dir / "hero.mp4"), "video")
            self.assertEqual(resolve_materials_dir(package_dir), materials_dir.resolve())

    def test_manual_material_selection_survives_index_rebuild(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            report_path = temp_root / "report.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, temp_root / "video_package")
            package_dir = files["storyboard"].parent

            materials_dir = package_dir / "materials"
            materials_dir.mkdir(parents=True)
            auto_path = materials_dir / "scene-01-shot-01.mp4"
            auto_path.write_bytes(b"auto")
            manual_path = materials_dir / "custom-floor.jpg"
            manual_path.write_bytes(b"manual")

            build_material_index(package_dir)
            rebuilt_path = save_manual_material_selection(
                package_dir,
                scene_index=1,
                shot_index=1,
                material_path=manual_path,
            )

            self.assertIsNotNone(rebuilt_path)
            payload = json.loads(Path(rebuilt_path).read_text(encoding="utf-8"))
            first_entry = next(
                entry
                for entry in payload["entries"]
                if entry["sceneIndex"] == 1 and entry["shotIndex"] == 1
            )
            self.assertEqual(Path(first_entry["materialPath"]), manual_path.resolve())
            self.assertEqual(first_entry["selectionMode"], "manual")
            self.assertEqual(first_entry["matchedBy"], "manual-selection")


if __name__ == "__main__":
    unittest.main()