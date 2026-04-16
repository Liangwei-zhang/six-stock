from __future__ import annotations

import io
import math
import re
import subprocess
import tempfile
import wave
from dataclasses import dataclass
from pathlib import Path

from .ffmpeg_utils import get_ffmpeg_executable
from .generator import build_report_video_package, write_report_video_package
from .package_io import resolve_package_paths
from .tts import (
    DEFAULT_EDGE_TTS_PITCH,
    DEFAULT_EDGE_TTS_RATE,
    DEFAULT_EDGE_TTS_VOICE,
    DEFAULT_EDGE_TTS_VOLUME,
    DEFAULT_GTTS_DOMAIN,
    DEFAULT_GTTS_LANGUAGE,
    DEFAULT_VIDEO_TTS_PROVIDER,
    synthesize_package_audio,
)

try:
    from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont
except ImportError as exc:
    raise RuntimeError("Pillow is required for one-click video rendering. Install the video extras first.") from exc


DEFAULT_ONECLICK_WATERMARK = (
    "免责声明：本视频仅用于教育与研究交流，不构成投资建议或收益承诺。\n"
    "市场有风险，投资需谨慎。"
)
_BASE_WIDTH = 1920
_BASE_HEIGHT = 1080
_DEFAULT_CURSOR = "_"


@dataclass(frozen=True)
class SubtitleCue:
    start_ms: int
    end_ms: int
    text: str


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def resolve_default_background_image_path() -> Path:
    candidates = [
        _repo_root() / "assets" / "video" / "bg.jpg",
        _repo_root() / "bg.jpg",
        Path.cwd() / "bg.jpg",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return candidates[0]


def build_oneclick_video(
    report: str | Path,
    background_image: str | Path,
    *,
    output_path: str | Path | None = None,
    target_minutes: float = 7.25,
    tts_provider: str = DEFAULT_VIDEO_TTS_PROVIDER,
    tts_voice: str = DEFAULT_EDGE_TTS_VOICE,
    tts_rate: str = DEFAULT_EDGE_TTS_RATE,
    tts_volume: str = DEFAULT_EDGE_TTS_VOLUME,
    tts_pitch: str = DEFAULT_EDGE_TTS_PITCH,
    tts_model: str | None = None,
    tts_language: str = DEFAULT_GTTS_LANGUAGE,
    tts_domain: str = DEFAULT_GTTS_DOMAIN,
    tts_api_base_url: str | None = None,
    fps: int = 30,
    width: int = _BASE_WIDTH,
    height: int = _BASE_HEIGHT,
    font_path: str | Path | None = None,
    watermark_text: str = DEFAULT_ONECLICK_WATERMARK,
    visible_line_count: int = 10,
) -> Path:
    report_path = Path(report).expanduser().resolve()
    background_path = Path(background_image).expanduser().resolve()
    if not report_path.is_file():
        raise FileNotFoundError(f"report file not found: {report_path}")
    if not background_path.is_file():
        raise FileNotFoundError(f"background image not found: {background_path}")

    resolved_output_path = Path(output_path).expanduser().resolve() if output_path else report_path.with_name(f"{report_path.stem}-oneclick.mp4")
    resolved_output_path.parent.mkdir(parents=True, exist_ok=True)

    chosen_font_path = _resolve_font_path(font_path)

    with tempfile.TemporaryDirectory(prefix="ta-oneclick-") as temp_dir:
        temp_root = Path(temp_dir)
        package_dir = temp_root / "video_package"

        package = build_report_video_package(
            report_path,
            service_base_url=None,
            target_duration_seconds=int(target_minutes * 60),
            shot_density="standard",
            render_template="oneclick_typewriter_v1",
        )
        write_report_video_package(package, package_dir)

        timings = synthesize_package_audio(
            package_dir,
            provider=tts_provider,
            voice=tts_voice,
            rate=tts_rate,
            volume=tts_volume,
            pitch=tts_pitch,
            model=tts_model,
            language=tts_language,
            domain=tts_domain,
            api_base_url=tts_api_base_url,
            overwrite=True,
        )
        if not timings:
            raise RuntimeError("one-click build produced no audio timings")

        full_audio_path = temp_root / "full-audio.wav"
        _concatenate_wav_files([Path(item.audio_path) for item in timings], full_audio_path)

        captions_path = resolve_package_paths(package_dir).captions_path
        if not captions_path.is_file():
            raise FileNotFoundError(f"generated captions not found: {captions_path}")

        _stream_typewriter_video(
            captions_path=captions_path,
            audio_path=full_audio_path,
            background_image_path=background_path,
            output_path=resolved_output_path,
            fps=fps,
            width=width,
            height=height,
            font_path=chosen_font_path,
            watermark_text=watermark_text,
            visible_line_count=visible_line_count,
        )

    return resolved_output_path


def _resolve_font_path(font_path: str | Path | None) -> Path | None:
    candidates: list[Path] = []
    if font_path is not None:
        candidates.append(Path(font_path).expanduser().resolve())

    repo_root = _repo_root()
    candidates.extend(
        [
            repo_root / "assets" / "fonts" / "simhei.ttf",
            repo_root / "simhei.ttf",
            Path.cwd() / "simhei.ttf",
            Path("/usr/share/fonts/truetype/wqy/wqy-microhei.ttc"),
            Path("/usr/share/fonts/truetype/arphic/ukai.ttc"),
            Path("/usr/share/fonts/truetype/arphic/uming.ttc"),
            Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        ]
    )

    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _parse_caption_file(path: str | Path) -> list[SubtitleCue]:
    content = Path(path).read_text(encoding="utf-8").strip()
    if not content:
        return []

    if content.startswith("WEBVTT"):
        content = re.sub(r"^WEBVTT.*?\n\n", "", content, count=1, flags=re.DOTALL)

    cues: list[SubtitleCue] = []
    for block in re.split(r"\n\s*\n", content):
        lines = [line.strip("\ufeff") for line in block.splitlines() if line.strip()]
        if len(lines) < 2:
            continue

        if "-->" in lines[0]:
            time_line = lines[0]
            text_lines = lines[1:]
        elif len(lines) >= 3 and "-->" in lines[1]:
            time_line = lines[1]
            text_lines = lines[2:]
        else:
            continue

        start_raw, end_raw = [part.strip() for part in time_line.split("-->", maxsplit=1)]
        start_ms = _parse_timestamp_to_ms(start_raw)
        end_ms = _parse_timestamp_to_ms(end_raw)
        if end_ms <= start_ms:
            continue

        text = "\n".join(text_lines).strip()
        if not text:
            continue
        cues.append(SubtitleCue(start_ms=start_ms, end_ms=end_ms, text=text))
    return cues


def _parse_timestamp_to_ms(value: str) -> int:
    timestamp = value.replace(",", ".")
    hours, minutes, seconds = timestamp.split(":")
    if "." in seconds:
        whole_seconds, milliseconds = seconds.split(".", maxsplit=1)
    else:
        whole_seconds, milliseconds = seconds, "0"
    milliseconds = (milliseconds + "000")[:3]
    return (
        int(hours) * 3_600_000
        + int(minutes) * 60_000
        + int(whole_seconds) * 1000
        + int(milliseconds)
    )


def _concatenate_wav_files(audio_paths: list[Path], output_path: str | Path) -> Path:
    if not audio_paths:
        raise ValueError("audio_paths must contain at least one wav file")

    resolved_output_path = Path(output_path).expanduser().resolve()
    resolved_output_path.parent.mkdir(parents=True, exist_ok=True)

    expected_params: tuple[int, int, int, str, str] | None = None
    with wave.open(str(resolved_output_path), "wb") as writer:
        for audio_path in audio_paths:
            with wave.open(str(audio_path), "rb") as reader:
                current_params = (
                    reader.getnchannels(),
                    reader.getsampwidth(),
                    reader.getframerate(),
                    reader.getcomptype(),
                    reader.getcompname(),
                )
                if expected_params is None:
                    expected_params = current_params
                    writer.setnchannels(current_params[0])
                    writer.setsampwidth(current_params[1])
                    writer.setframerate(current_params[2])
                elif current_params != expected_params:
                    raise ValueError("one-click audio segments must share the same WAV parameters")
                writer.writeframes(reader.readframes(reader.getnframes()))
    return resolved_output_path


def _stream_typewriter_video(
    *,
    captions_path: Path,
    audio_path: Path,
    background_image_path: Path,
    output_path: Path,
    fps: int,
    width: int,
    height: int,
    font_path: Path | None,
    watermark_text: str,
    visible_line_count: int,
) -> None:
    cues = _parse_caption_file(captions_path)
    if not cues:
        raise RuntimeError(f"no subtitle cues found in {captions_path}")

    base_image = _build_base_frame(background_image_path, width=width, height=height)
    main_font, watermark_font, layout = _build_layout(width=width, height=height, font_path=font_path)

    total_duration_ms = cues[-1].end_ms + 1500
    total_frames = max(1, int(math.ceil((total_duration_ms / 1000.0) * fps)))

    ffmpeg = get_ffmpeg_executable()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    command = [
        ffmpeg,
        "-loglevel",
        "error",
        "-y",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-r",
        str(fps),
        "-i",
        "-",
        "-i",
        str(audio_path),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        str(output_path),
    ]

    process = subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )

    cue_index = 0
    completed_text = ""
    last_visible_text: str | None = None
    last_cursor_visible: bool | None = None
    last_jpeg_bytes: bytes | None = None

    try:
        assert process.stdin is not None
        for frame_index in range(total_frames):
            current_ms = int((frame_index / fps) * 1000)
            cue_index, completed_text, visible_text = _visible_text_at_time(
                cues,
                current_ms=current_ms,
                cue_index=cue_index,
                completed_text=completed_text,
            )
            cursor_visible = (frame_index % fps) < (fps // 2)

            if visible_text != last_visible_text or cursor_visible != last_cursor_visible or last_jpeg_bytes is None:
                frame = base_image.copy()
                draw = ImageDraw.Draw(frame)
                wrapped_text = _wrap_text(visible_text, font=main_font, max_width=layout["text_bbox"][2] - layout["text_bbox"][0], draw=draw)
                visible_lines = wrapped_text.splitlines()[-visible_line_count:]
                display_text = "\n".join(visible_lines)
                if cursor_visible:
                    display_text = f"{display_text}{_DEFAULT_CURSOR}" if display_text else _DEFAULT_CURSOR

                draw.text(
                    (layout["text_bbox"][0], layout["text_bbox"][1]),
                    display_text,
                    font=main_font,
                    fill=(255, 255, 255),
                    spacing=layout["line_spacing"],
                )
                if watermark_text and current_ms <= 3000:
                    _draw_intro_disclaimer(
                        draw,
                        watermark_text=watermark_text,
                        watermark_font=watermark_font,
                        layout=layout,
                    )

                buffer = io.BytesIO()
                frame.save(buffer, format="JPEG", quality=85)
                last_jpeg_bytes = buffer.getvalue()
                last_visible_text = visible_text
                last_cursor_visible = cursor_visible

            process.stdin.write(last_jpeg_bytes)

        process.stdin.close()
        stderr_output = process.stderr.read().decode("utf-8", errors="replace") if process.stderr else ""
        return_code = process.wait()
        if return_code != 0:
            raise RuntimeError(stderr_output.strip() or f"FFmpeg exited with code {return_code}")
    finally:
        if process.stdin and not process.stdin.closed:
            process.stdin.close()
        if process.stderr:
            process.stderr.close()


def _build_base_frame(background_image_path: Path, *, width: int, height: int) -> Image.Image:
    scale = min(width / _BASE_WIDTH, height / _BASE_HEIGHT)
    blur_radius = max(1, int(round(15 * scale)))
    border_width = max(1, int(round(2 * scale)))
    panel_radius = max(12, int(round(30 * scale)))

    base_background = Image.open(background_image_path).convert("RGB").resize((width, height))
    base_background = base_background.filter(ImageFilter.GaussianBlur(blur_radius))
    base_background = ImageEnhance.Brightness(base_background).enhance(0.4)

    panel = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    panel_draw = ImageDraw.Draw(panel)
    panel_draw.rounded_rectangle(
        _scale_rect((100, 100, 1820, 980), width=width, height=height),
        radius=panel_radius,
        fill=(20, 30, 40, 180),
        outline=(255, 255, 255, 50),
        width=border_width,
    )
    base_background.paste(panel, (0, 0), panel)
    return base_background


def _build_layout(*, width: int, height: int, font_path: Path | None) -> tuple[ImageFont.FreeTypeFont | ImageFont.ImageFont, ImageFont.FreeTypeFont | ImageFont.ImageFont, dict[str, tuple[int, int] | tuple[int, int, int, int] | int]]:
    scale = min(width / _BASE_WIDTH, height / _BASE_HEIGHT)
    font_size = max(22, int(round(60 * scale)))
    watermark_size = max(14, int(round(30 * scale)))
    line_spacing = max(10, int(round(24 * scale)))
    watermark_spacing = max(8, int(round(10 * scale)))
    watermark_outline_width = max(1, int(round(2 * scale)))
    watermark_radius = max(12, int(round(24 * scale)))

    main_font = _load_font(font_path, font_size)
    watermark_font = _load_font(font_path, watermark_size)
    layout = {
        "text_bbox": _scale_rect((160, 160, 1760, 920), width=width, height=height),
        "watermark_bbox": _scale_rect((130, 36, 1790, 174), width=width, height=height),
        "watermark_text_position": _scale_point((168, 66), width=width, height=height),
        "watermark_spacing": watermark_spacing,
        "watermark_outline_width": watermark_outline_width,
        "watermark_radius": watermark_radius,
        "line_spacing": line_spacing,
    }
    return main_font, watermark_font, layout


def _draw_intro_disclaimer(
    draw: ImageDraw.ImageDraw,
    *,
    watermark_text: str,
    watermark_font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    layout: dict[str, tuple[int, int] | tuple[int, int, int, int] | int],
) -> None:
    watermark_bbox = layout["watermark_bbox"]
    watermark_text_position = layout["watermark_text_position"]
    draw.rounded_rectangle(
        watermark_bbox,
        radius=int(layout["watermark_radius"]),
        fill=(10, 18, 28),
        outline=(228, 233, 240),
        width=int(layout["watermark_outline_width"]),
    )
    shadow_position = (int(watermark_text_position[0]) + 2, int(watermark_text_position[1]) + 2)
    draw.multiline_text(
        shadow_position,
        watermark_text,
        font=watermark_font,
        fill=(0, 0, 0),
        spacing=int(layout["watermark_spacing"]),
    )
    draw.multiline_text(
        watermark_text_position,
        watermark_text,
        font=watermark_font,
        fill=(245, 247, 250),
        spacing=int(layout["watermark_spacing"]),
    )


def _load_font(font_path: Path | None, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    if font_path is None:
        return ImageFont.load_default()
    return ImageFont.truetype(str(font_path), size=size)


def _visible_text_at_time(
    cues: list[SubtitleCue],
    *,
    current_ms: int,
    cue_index: int,
    completed_text: str,
) -> tuple[int, str, str]:
    while cue_index < len(cues) and current_ms >= cues[cue_index].end_ms:
        completed_text += cues[cue_index].text + "\n"
        cue_index += 1

    visible_text = completed_text
    if cue_index < len(cues) and current_ms >= cues[cue_index].start_ms:
        cue = cues[cue_index]
        cue_duration = max(cue.end_ms - cue.start_ms, 1)
        progress = min(max((current_ms - cue.start_ms) / cue_duration, 0.0), 1.0)
        visible_char_count = int(len(cue.text) * progress)
        visible_text += cue.text[:visible_char_count]
    return cue_index, completed_text, visible_text


def _wrap_text(text: str, *, font, max_width: int, draw: ImageDraw.ImageDraw) -> str:
    lines: list[str] = []
    for paragraph in text.splitlines() or [text]:
        if not paragraph:
            lines.append("")
            continue
        current_line = ""
        for character in paragraph:
            test_line = current_line + character
            bbox = draw.textbbox((0, 0), test_line, font=font)
            if bbox[2] - bbox[0] <= max_width or not current_line:
                current_line = test_line
            else:
                lines.append(current_line)
                current_line = character
        if current_line:
            lines.append(current_line)
    return "\n".join(lines)


def _scale_rect(rect: tuple[int, int, int, int], *, width: int, height: int) -> tuple[int, int, int, int]:
    left, top, right, bottom = rect
    return (
        int(round(left * width / _BASE_WIDTH)),
        int(round(top * height / _BASE_HEIGHT)),
        int(round(right * width / _BASE_WIDTH)),
        int(round(bottom * height / _BASE_HEIGHT)),
    )


def _scale_point(point: tuple[int, int], *, width: int, height: int) -> tuple[int, int]:
    x, y = point
    return (
        int(round(x * width / _BASE_WIDTH)),
        int(round(y * height / _BASE_HEIGHT)),
    )
