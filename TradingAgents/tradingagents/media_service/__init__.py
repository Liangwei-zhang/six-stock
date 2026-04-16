from __future__ import annotations

from importlib import import_module

__all__ = [
    "create_video_studio_package",
    "discover_video_packages",
    "download_video_studio_remote_candidate",
    "generate_and_publish_stock_video",
    "load_video_studio_package",
    "render_video_studio_package",
    "render_video_studio_page",
    "resolve_video_studio_media_response",
    "resolve_video_studio_output_dir",
    "resolve_video_studio_package_dir",
    "resolve_video_studio_report_path",
    "save_video_studio_material_selection",
    "save_video_studio_shot_overrides",
    "search_video_studio_remote_candidates",
]

_STUDIO_EXPORTS = {
    "create_video_studio_package",
    "discover_video_packages",
    "download_video_studio_remote_candidate",
    "load_video_studio_package",
    "render_video_studio_package",
    "render_video_studio_page",
    "resolve_video_studio_media_response",
    "resolve_video_studio_output_dir",
    "resolve_video_studio_package_dir",
    "resolve_video_studio_report_path",
    "save_video_studio_material_selection",
    "save_video_studio_shot_overrides",
    "search_video_studio_remote_candidates",
}


def __getattr__(name: str):
    if name == "generate_and_publish_stock_video":
        module = import_module(".pipeline", __name__)
        return getattr(module, name)
    if name in _STUDIO_EXPORTS:
        module = import_module(".studio", __name__)
        return getattr(module, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")