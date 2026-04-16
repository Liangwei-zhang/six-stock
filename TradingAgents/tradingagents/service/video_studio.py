from __future__ import annotations

from pathlib import Path

from tradingagents.media_service.studio import (
    create_video_studio_package as _create_video_studio_package,
    discover_video_packages,
    download_video_studio_remote_candidate as _download_video_studio_remote_candidate,
    load_video_studio_package,
    render_video_studio_package as _render_video_studio_package,
    render_video_studio_page,
    resolve_video_studio_media_response,
    resolve_video_studio_output_dir,
    resolve_video_studio_package_dir,
    resolve_video_studio_report_path,
    save_video_studio_material_selection,
    save_video_studio_shot_overrides,
    search_video_studio_remote_candidates as _search_video_studio_remote_candidates,
)
from tradingagents.video.capture import capture_package_screenshots
from tradingagents.video.remote_materials import (
    RemoteMaterialCandidate,
    build_remote_material_queries,
    download_remote_material_candidate,
    normalize_remote_material_providers,
    search_remote_material_candidates,
)
from tradingagents.video.render import render_package_video
from tradingagents.video.tts import synthesize_package_audio

from .config import ServiceSettings


def create_video_studio_package(
    settings: ServiceSettings,
    *,
    report_path: str | Path,
    output_dir: str | Path | None,
    service_base_url: str | None,
    target_minutes: float,
    shot_density: str,
    render_template: str,
    tts_provider: str,
    prepare_render_assets: bool,
    overwrite: bool,
) -> dict[str, object]:
    return _create_video_studio_package(
        settings,
        report_path=report_path,
        output_dir=output_dir,
        service_base_url=service_base_url,
        target_minutes=target_minutes,
        shot_density=shot_density,
        render_template=render_template,
        tts_provider=tts_provider,
        prepare_render_assets=prepare_render_assets,
        overwrite=overwrite,
        synthesize_package_audio_impl=synthesize_package_audio,
        capture_package_screenshots_impl=capture_package_screenshots,
    )


def search_video_studio_remote_candidates(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
    scene_index: int,
    shot_index: int,
    provider: str,
    query: str | None = None,
    limit: int = 12,
) -> dict[str, object]:
    return _search_video_studio_remote_candidates(
        settings,
        package_dir=package_dir,
        scene_index=scene_index,
        shot_index=shot_index,
        provider=provider,
        query=query,
        limit=limit,
        search_remote_material_candidates_impl=search_remote_material_candidates,
    )


def download_video_studio_remote_candidate(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
    scene_index: int,
    shot_index: int,
    candidate_payload: dict[str, object],
    auto_select: bool = True,
) -> dict[str, object]:
    return _download_video_studio_remote_candidate(
        settings,
        package_dir=package_dir,
        scene_index=scene_index,
        shot_index=shot_index,
        candidate_payload=candidate_payload,
        auto_select=auto_select,
        download_remote_material_candidate_impl=download_remote_material_candidate,
    )


def render_video_studio_package(
    settings: ServiceSettings,
    *,
    package_dir: str | Path,
) -> dict[str, object]:
    return _render_video_studio_package(
        settings,
        package_dir=package_dir,
        render_package_video_impl=render_package_video,
        capture_package_screenshots_impl=capture_package_screenshots,
    )


__all__ = [
    "RemoteMaterialCandidate",
    "build_remote_material_queries",
    "capture_package_screenshots",
    "create_video_studio_package",
    "discover_video_packages",
    "download_remote_material_candidate",
    "download_video_studio_remote_candidate",
    "load_video_studio_package",
    "normalize_remote_material_providers",
    "render_package_video",
    "render_video_studio_package",
    "render_video_studio_page",
    "resolve_video_studio_media_response",
    "resolve_video_studio_output_dir",
    "resolve_video_studio_package_dir",
    "resolve_video_studio_report_path",
    "save_video_studio_material_selection",
    "save_video_studio_shot_overrides",
    "search_remote_material_candidates",
    "search_video_studio_remote_candidates",
    "synthesize_package_audio",
]
