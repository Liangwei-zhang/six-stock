from __future__ import annotations

from dataclasses import dataclass
import logging
from pathlib import Path

from .capture import capture_package_screenshots
from .generator import build_report_video_package, write_report_video_package
from .materials import count_material_assets, resolve_materials_dir
from .oneclick import (
    DEFAULT_ONECLICK_WATERMARK,
    build_oneclick_video,
    resolve_default_background_image_path,
)
from .remote_materials import fetch_remote_materials
from .render import render_package_video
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


logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ReportVideoBuildResult:
    output_video_path: Path
    mode: str
    package_dir: Path | None = None
    background_music_path: Path | None = None
    materials_dir: Path | None = None
    remote_materials_manifest_path: Path | None = None
    remote_materials_downloaded_count: int = 0


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def resolve_default_background_music_path() -> Path | None:
    candidates = [
        _repo_root() / "assets" / "video" / "bgm.mp3",
        _repo_root() / "assets" / "video" / "bgm.wav",
        _repo_root() / "assets" / "video" / "music.mp3",
        _repo_root() / "assets" / "video" / "music.wav",
        _repo_root() / "bgm.mp3",
        _repo_root() / "bgm.wav",
        Path.cwd() / "bgm.mp3",
        Path.cwd() / "bgm.wav",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    return None


def build_report_video(
    report: str | Path,
    *,
    output_path: str | Path,
    package_dir: str | Path | None = None,
    mode: str = "auto",
    service_base_url: str | None = None,
    html_report_url: str | None = None,
    target_minutes: float = 7.25,
    shot_density: str = "detailed",
    render_template: str = "editorial_v1",
    capture_width: int = 1920,
    capture_height: int = 1080,
    top_padding: int = 120,
    shot_padding: int = 24,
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
    width: int = 1920,
    height: int = 1080,
    motion_style: str = "editorial",
    embed_subtitles: bool = True,
    burn_subtitles: bool = True,
    subtitle_font_path: str | Path | None = None,
    background_music_path: str | Path | None = None,
    background_music_volume: float = 0.14,
    materials_dir: str | Path | None = None,
    fetch_remote_materials_enabled: bool = False,
    remote_material_providers: str | list[str] | tuple[str, ...] | None = None,
    remote_materials_per_shot: int = 1,
    background_image: str | Path | None = None,
    watermark_text: str = DEFAULT_ONECLICK_WATERMARK,
    visible_line_count: int = 10,
    overwrite: bool = False,
) -> ReportVideoBuildResult:
    normalized_mode = mode.strip().lower()
    if normalized_mode not in {"auto", "package", "oneclick"}:
        raise ValueError("mode must be one of: auto, package, oneclick")

    resolved_report_path = Path(report).expanduser().resolve()
    resolved_output_path = Path(output_path).expanduser().resolve()
    resolved_output_path.parent.mkdir(parents=True, exist_ok=True)

    resolved_package_dir = (
        Path(package_dir).expanduser().resolve()
        if package_dir is not None
        else resolved_output_path.parent / f"{resolved_output_path.stem}-package"
    )
    resolved_background_music = (
        Path(background_music_path).expanduser().resolve()
        if background_music_path is not None
        else resolve_default_background_music_path()
    )
    resolved_subtitle_font_path = (
        Path(subtitle_font_path).expanduser().resolve()
        if subtitle_font_path is not None
        else None
    )
    resolved_materials_dir = (
        Path(materials_dir).expanduser().resolve()
        if materials_dir is not None
        else None
    )

    if normalized_mode in {"auto", "package"}:
        try:
            package = build_report_video_package(
                resolved_report_path,
                service_base_url=service_base_url,
                target_duration_seconds=int(target_minutes * 60),
                shot_density=shot_density,
                render_template=render_template,
            )
            write_report_video_package(package, resolved_package_dir)
            effective_materials_dir = resolve_materials_dir(resolved_package_dir, resolved_materials_dir)
            remote_materials_result = None
            if fetch_remote_materials_enabled:
                try:
                    remote_materials_result = fetch_remote_materials(
                        resolved_package_dir,
                        providers=remote_material_providers,
                        materials_dir=resolved_materials_dir,
                        per_shot=remote_materials_per_shot,
                    )
                    effective_materials_dir = remote_materials_result.materials_dir
                except Exception:
                    if normalized_mode == "package":
                        raise
                    logger.warning(
                        "remote materials fetch failed; continuing without downloaded remote materials",
                        exc_info=True,
                    )

            try:
                capture_package_screenshots(
                    resolved_package_dir,
                    html_report_url=html_report_url,
                    width=capture_width,
                    height=capture_height,
                    top_padding=top_padding,
                    shot_padding=shot_padding,
                    overwrite=overwrite,
                )
            except Exception:
                if count_material_assets(effective_materials_dir) <= 0:
                    raise
                logger.warning(
                    "shot capture failed; continuing with local or remote materials only",
                    exc_info=True,
                )

            synthesize_package_audio(
                resolved_package_dir,
                provider=tts_provider,
                voice=tts_voice,
                rate=tts_rate,
                volume=tts_volume,
                pitch=tts_pitch,
                model=tts_model,
                language=tts_language,
                domain=tts_domain,
                api_base_url=tts_api_base_url,
                overwrite=overwrite,
            )
            final_video_path = render_package_video(
                resolved_package_dir,
                output_path=resolved_output_path,
                materials_dir=effective_materials_dir,
                fps=fps,
                width=width,
                height=height,
                motion_style=motion_style,
                embed_subtitles=embed_subtitles,
                burn_subtitles=burn_subtitles,
                subtitle_font_path=resolved_subtitle_font_path,
                background_music_path=resolved_background_music,
                background_music_volume=background_music_volume,
                overwrite=overwrite,
            )
            return ReportVideoBuildResult(
                output_video_path=final_video_path,
                mode="package",
                package_dir=resolved_package_dir,
                background_music_path=resolved_background_music,
                materials_dir=effective_materials_dir,
                remote_materials_manifest_path=(
                    remote_materials_result.manifest_path if remote_materials_result is not None else None
                ),
                remote_materials_downloaded_count=(
                    len(remote_materials_result.downloaded_paths) if remote_materials_result is not None else 0
                ),
            )
        except Exception:
            if normalized_mode == "package":
                raise
            logger.warning(
                "rich package render failed; falling back to oneclick output",
                exc_info=True,
            )

    resolved_background_image = (
        Path(background_image).expanduser().resolve()
        if background_image is not None
        else resolve_default_background_image_path()
    )
    final_video_path = build_oneclick_video(
        resolved_report_path,
        resolved_background_image,
        output_path=resolved_output_path,
        target_minutes=target_minutes,
        tts_provider=tts_provider,
        tts_voice=tts_voice,
        tts_rate=tts_rate,
        tts_volume=tts_volume,
        tts_pitch=tts_pitch,
        tts_model=tts_model,
        tts_language=tts_language,
        tts_domain=tts_domain,
        tts_api_base_url=tts_api_base_url,
        fps=fps,
        width=width,
        height=height,
        font_path=resolved_subtitle_font_path,
        watermark_text=watermark_text,
        visible_line_count=visible_line_count,
    )
    return ReportVideoBuildResult(
        output_video_path=final_video_path,
        mode="oneclick",
        package_dir=None,
        background_music_path=None,
        materials_dir=None,
        remote_materials_manifest_path=None,
        remote_materials_downloaded_count=0,
    )