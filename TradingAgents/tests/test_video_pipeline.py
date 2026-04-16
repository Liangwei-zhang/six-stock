import importlib.util
import json
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zlib
import wave
from pathlib import Path

from tradingagents.video.ffmpeg_utils import get_ffmpeg_executable
from tradingagents.video.generator import build_report_video_package, write_report_video_package
from tradingagents.video.package_io import load_capture_index, load_shot_overrides, resolve_package_paths, write_json
from tradingagents.video.render import (
    _collect_capture_entries_for_scene,
    _render_dynamic_video_shot_segment,
    normalize_motion_style,
    render_package_video,
)
from tradingagents.video.tts import normalize_tts_provider, synthesize_package_audio


SAMPLE_REPORT = """# TSLA 分析报告

- Request ID: req:tsla:render
- 股票代码: TSLA
- 最终动作: BUY

## 执行决策

**评级：HOLD（持有）**

**仓位策略：** 保持现有仓位，当前价位不新增资金。

**建仓方式：** 等待价格放量确认突破 $360 后再跟进，或者回测 $280-300 支撑区间时再考虑分批吸纳。

**关键风险位：**
- **止损：** $295（约比当前价低 15%）
- **目标上行：** $420-450（若 robotaxi 或 FSD 相关消息成为催化剂）

## 市场报告

| 指标 | 当前数值 | 信号 | 解读 |
|-----------|--------------|--------|----------------|
| 价格 | $352.82 | — | 接近两个月低位 |
| 50 SMA | 403.48 | 空头 | 价格低于均线约 50 点 |
| 200 SMA | 396.92 | 空头 | 低于长期基准 |
| MACD | -11.10 | 空头 | 动能明显为负 |
| RSI | 38.91 | 弱势 / 接近超卖 | 低于 50，接近超卖阈值 |
| 即时支撑 | 350.00 | 支撑 | 心理关口 |
| 强支撑 | 340.00 | 支撑 | 前期波段低点 |
| 主要支撑 | 320.00 | 支撑 | 重要区域 |
| 即时阻力 | 370.00 | 阻力 | 最近跌破的平台 |
| 中级阻力 | 383.86 | 阻力 | 布林中轨 |
| 强阻力 | 396.92 | 阻力 | 200 SMA |

最终交易建议：**SELL（卖出）**

## 情绪报告

摩根大通目标价：$145

## 新闻报告

特斯拉连续 7 周下跌。EMJ Capital 认为历史技术信号再次触发。

## 基本面报告

| 类别 | 指标 | 数值 |
|----------|--------|-------|
| 市场数据 | 市值 | $1.32T |
| 市场数据 | PE Ratio（TTM） | 326.69 |
| 市场数据 | Forward PE | 125.54 |
| 资产负债表 | Cash Position | $44.1B |
| 现金流 | Free Cash Flow | $3.73B |
| 资产负债表 | Debt/Equity | 17.76% |

毛利率维持在 18.0%。

## 投资计划与辩论整合

Q1 收入同比下降 9%，Q1 净利润环比下降 82%。
"""



def _make_png_bytes(width: int = 8, height: int = 8, color: tuple[int, int, int] = (245, 245, 245)) -> bytes:
    raw_rows = b"".join(b"\x00" + bytes(color) * width for _ in range(height))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack("!I", len(data))
            + tag
            + data
            + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw_rows)) + chunk(b"IEND", b"")


def _write_silent_wav(path: Path, *, duration_seconds: float, sample_rate: int = 24000) -> None:
    frame_count = int(duration_seconds * sample_rate)
    silence = b"\x00\x00" * frame_count
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(silence)


def _write_color_video(path: Path, *, duration_seconds: float, width: int = 640, height: int = 360, fps: int = 12) -> None:
    subprocess.run(
        [
            get_ffmpeg_executable(),
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c=0x3b82f6:s={width}x{height}:d={duration_seconds}:r={fps}",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(path),
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


def _read_video_pixel(path: Path, *, x: int, y: int) -> tuple[int, int, int]:
    result = subprocess.run(
        [
            get_ffmpeg_executable(),
            "-y",
            "-i",
            str(path),
            "-vf",
            f"format=rgb24,crop=1:1:{x}:{y}",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-",
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if len(result.stdout) < 3:
        raise AssertionError(f"failed to sample pixel at ({x}, {y}) from {path}")
    return tuple(result.stdout[:3])


@unittest.skipUnless(importlib.util.find_spec("imageio_ffmpeg"), "imageio-ffmpeg is required for render tests")
class VideoPipelineTests(unittest.TestCase):
    def test_provider_and_motion_aliases_normalize(self):
        self.assertEqual(normalize_tts_provider("google"), "gtts")
        self.assertEqual(normalize_motion_style("remotion"), "editorial")

    def test_silent_tts_and_render_produce_mp4(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report_path = Path(temp_dir) / "report-zh.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, Path(temp_dir) / "video_package")
            package_dir = files["storyboard"].parent

            manifest_path = package_dir / "scene-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["scenes"] = manifest["scenes"][:2]
            for scene in manifest["scenes"]:
                scene["duration_seconds"] = 1
                scene["shots"] = scene["shots"][:2]
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

            captures_dir = package_dir / "captures"
            captures_dir.mkdir(parents=True, exist_ok=True)
            png_bytes = _make_png_bytes()
            capture_entries = []
            for scene in manifest["scenes"]:
                scene_index = int(scene["index"])
                preview_path = captures_dir / f"scene-{scene_index:02d}.png"
                preview_path.write_bytes(png_bytes)
                for shot in scene["shots"]:
                    shot_index = int(shot["shot_index"])
                    shot_path = captures_dir / f"scene-{scene_index:02d}-shot-{shot_index:02d}.png"
                    shot_path.write_bytes(png_bytes)
                    capture_entries.append(
                        {
                            "sceneIndex": scene_index,
                            "sceneTitle": scene["title"],
                            "shotIndex": shot_index,
                            "shotLabel": shot["label"],
                            "path": str(shot_path),
                            "previewPath": str(preview_path),
                            "viewport": {"width": 640, "height": 360},
                            "captureMode": shot["capture_mode"],
                            "cameraProfile": shot["camera_profile"],
                            "cameraMove": shot["camera_move"],
                            "cropBias": shot["crop_bias"],
                            "motionStrength": shot["motion_strength"],
                            "focusTargets": shot["focus_targets"],
                            "focusPoint": {"x": 0.5, "y": 0.5},
                            "cropRect": {"x": 0, "y": 0, "width": 640, "height": 360},
                        }
                    )

            (captures_dir / "capture-index.json").write_text(
                json.dumps(
                    {
                        "version": 2,
                        "viewport": {"width": 640, "height": 360},
                        "entries": capture_entries,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )

            timings = synthesize_package_audio(package_dir, provider="silent", overwrite=True)
            self.assertEqual(len(timings), len(manifest["scenes"]))

            bgm_path = Path(temp_dir) / "bgm.wav"
            _write_silent_wav(bgm_path, duration_seconds=3)

            output_path = render_package_video(
                package_dir,
                fps=1,
                width=640,
                height=360,
                motion_style="remotion",
                embed_subtitles=False,
                burn_subtitles=True,
                background_music_path=bgm_path,
                background_music_volume=0.1,
            )
            self.assertTrue(output_path.is_file())
            self.assertGreater(output_path.stat().st_size, 0)

    def test_render_uses_local_video_materials_when_capture_is_missing(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report_path = Path(temp_dir) / "report-zh.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, Path(temp_dir) / "video_package")
            package_dir = files["storyboard"].parent

            manifest_path = package_dir / "scene-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["scenes"] = manifest["scenes"][:1]
            manifest["scenes"][0]["duration_seconds"] = 1
            manifest["scenes"][0]["shots"] = manifest["scenes"][0]["shots"][:1]
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

            synthesize_package_audio(package_dir, provider="silent", overwrite=True)

            materials_dir = package_dir / "materials"
            materials_dir.mkdir(parents=True, exist_ok=True)
            _write_color_video(materials_dir / "scene-01-shot-01.mp4", duration_seconds=2.0, fps=12)

            output_path = render_package_video(
                package_dir,
                materials_dir=materials_dir,
                fps=1,
                width=640,
                height=360,
                embed_subtitles=False,
                burn_subtitles=False,
            )

            self.assertTrue(output_path.is_file())
            self.assertGreater(output_path.stat().st_size, 0)
            self.assertTrue((materials_dir / "material-index.json").is_file())

    def test_render_can_overlay_presenter_asset(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report_path = Path(temp_dir) / "report-zh.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, Path(temp_dir) / "video_package")
            package_dir = files["storyboard"].parent

            manifest_path = package_dir / "scene-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["scenes"] = manifest["scenes"][:1]
            manifest["scenes"][0]["duration_seconds"] = 1
            manifest["scenes"][0]["shots"] = manifest["scenes"][0]["shots"][:1]
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

            captures_dir = package_dir / "captures"
            captures_dir.mkdir(parents=True, exist_ok=True)
            white_png = _make_png_bytes(width=100, height=100, color=(245, 245, 245))
            (captures_dir / "scene-01.png").write_bytes(white_png)
            shot_path = captures_dir / "scene-01-shot-01.png"
            shot_path.write_bytes(white_png)
            write_json(
                captures_dir / "capture-index.json",
                {
                    "version": 2,
                    "entries": [
                        {
                            "sceneIndex": 1,
                            "shotIndex": 1,
                            "path": str(shot_path),
                            "cameraMove": "focus_push",
                            "cropBias": "center",
                            "motionStrength": 0.16,
                        }
                    ],
                },
            )

            synthesize_package_audio(package_dir, provider="silent", overwrite=True)

            presenter_dir = package_dir / "presenter"
            presenter_dir.mkdir(parents=True, exist_ok=True)
            (presenter_dir / "presenter.png").write_bytes(_make_png_bytes(width=100, height=100, color=(24, 189, 120)))
            write_json(
                package_dir / "presenter-overlay.json",
                {
                    "enabled": True,
                    "relativePath": "presenter/presenter.png",
                    "mode": "image",
                    "widthRatio": 0.25,
                    "maxHeightRatio": 0.7,
                    "marginX": 24,
                    "marginY": 24,
                },
            )

            output_path = render_package_video(
                package_dir,
                fps=1,
                width=640,
                height=360,
                embed_subtitles=False,
                burn_subtitles=False,
            )

            self.assertTrue(output_path.is_file())
            self.assertGreater(output_path.stat().st_size, 0)
            pixel = _read_video_pixel(output_path, x=520, y=240)
            self.assertGreater(pixel[1], 120)
            self.assertGreater(pixel[1], pixel[0] + 40)
            self.assertGreater(pixel[1], pixel[2] + 20)

    def test_render_collects_shot_overrides_and_uses_clip_start_offset(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report_path = Path(temp_dir) / "report-zh.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(report_path, service_base_url="http://127.0.0.1:8020")
            files = write_report_video_package(package, Path(temp_dir) / "video_package")
            package_dir = files["storyboard"].parent

            manifest_path = package_dir / "scene-manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["scenes"] = manifest["scenes"][:1]
            manifest["scenes"][0]["shots"] = manifest["scenes"][0]["shots"][:2]
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

            paths = resolve_package_paths(package_dir)
            captures_dir = paths.captures_dir
            captures_dir.mkdir(parents=True, exist_ok=True)
            png_bytes = _make_png_bytes()
            capture_entries = []
            for shot in manifest["scenes"][0]["shots"]:
                shot_index = int(shot["shot_index"])
                shot_path = captures_dir / f"scene-01-shot-{shot_index:02d}.png"
                shot_path.write_bytes(png_bytes)
                capture_entries.append(
                    {
                        "sceneIndex": 1,
                        "sceneTitle": manifest["scenes"][0]["title"],
                        "shotIndex": shot_index,
                        "shotLabel": shot["label"],
                        "path": str(shot_path),
                        "cameraMove": shot["camera_move"],
                        "cropBias": shot["crop_bias"],
                        "motionStrength": shot["motion_strength"],
                    }
                )

            write_json(
                paths.capture_index_path,
                {
                    "version": 2,
                    "entries": capture_entries,
                },
            )
            write_json(
                paths.shot_overrides_path,
                {
                    "version": 1,
                    "entries": [
                        {
                            "sceneIndex": 1,
                            "shotIndex": 2,
                            "timelineOrder": 0.5,
                            "durationWeight": 2.5,
                            "cameraMove": "pan_lr",
                            "cropBias": "right",
                            "motionStrength": 0.33,
                            "materialClipStartSeconds": 1.25,
                        }
                    ],
                },
            )

            collected = _collect_capture_entries_for_scene(
                scene=manifest["scenes"][0],
                capture_index=load_capture_index(package_dir),
                material_index={"version": 0, "entries": []},
                shot_overrides=load_shot_overrides(package_dir),
                paths=paths,
            )

            self.assertEqual(collected[0]["shotIndex"], 2)
            self.assertEqual(collected[0]["duration_weight"], 2.5)
            self.assertEqual(collected[0]["cameraMove"], "pan_lr")
            self.assertEqual(collected[0]["cropBias"], "right")
            self.assertEqual(collected[0]["materialClipStartSeconds"], 1.25)

            with patch("tradingagents.video.render._run_ffmpeg") as run_ffmpeg:
                _render_dynamic_video_shot_segment(
                    ffmpeg="ffmpeg",
                    video_path=Path(temp_dir) / "sample.mp4",
                    shot={**collected[0], "duration_seconds": 1.0},
                    output_path=Path(temp_dir) / "segment.mp4",
                    fps=1,
                    width=640,
                    height=360,
                    motion_style="editorial",
                )

            arguments = run_ffmpeg.call_args.args[1]
            self.assertIn("-ss", arguments)
            self.assertEqual(arguments[arguments.index("-ss") + 1], "1.250")


if __name__ == "__main__":
    unittest.main()