from __future__ import annotations

from importlib import import_module

__all__ = [
    "ReportVideoPackage",
    "SceneShot",
    "VideoScene",
    "build_report_video_package",
    "write_report_video_package",
    "capture_package_screenshots",
    "build_material_index",
    "count_material_assets",
    "save_manual_material_selection",
    "DEFAULT_ONECLICK_WATERMARK",
    "build_oneclick_video",
    "DEFAULT_REMOTE_MATERIAL_PROVIDER",
    "REMOTE_MATERIAL_PROVIDERS",
    "RemoteMaterialFetchResult",
    "ReportVideoBuildResult",
    "build_report_video",
    "fetch_remote_materials",
    "normalize_remote_material_providers",
    "resolve_default_background_music_path",
    "resolve_material_type",
    "resolve_materials_dir",
    "SUPPORTED_TTS_PROVIDERS",
    "normalize_tts_provider",
    "synthesize_package_audio",
    "SUPPORTED_MOTION_STYLES",
    "normalize_motion_style",
    "render_package_video",
    "DEFAULT_YOUTUBE_CATEGORY_ID",
    "YOUTUBE_PRIVACY_STATUSES",
    "YouTubeUploadMetadata",
    "YouTubeUploadResult",
    "build_upload_metadata",
    "parse_youtube_metadata_markdown",
    "upload_youtube_video",
]

_EXPORT_TO_MODULE = {
    "ReportVideoPackage": ".generator",
    "SceneShot": ".generator",
    "VideoScene": ".generator",
    "build_report_video_package": ".generator",
    "write_report_video_package": ".generator",
    "capture_package_screenshots": ".capture",
    "build_material_index": ".materials",
    "count_material_assets": ".materials",
    "save_manual_material_selection": ".materials",
    "resolve_material_type": ".materials",
    "resolve_materials_dir": ".materials",
    "DEFAULT_ONECLICK_WATERMARK": ".oneclick",
    "build_oneclick_video": ".oneclick",
    "DEFAULT_REMOTE_MATERIAL_PROVIDER": ".remote_materials",
    "REMOTE_MATERIAL_PROVIDERS": ".remote_materials",
    "RemoteMaterialFetchResult": ".remote_materials",
    "fetch_remote_materials": ".remote_materials",
    "normalize_remote_material_providers": ".remote_materials",
    "SUPPORTED_TTS_PROVIDERS": ".tts",
    "normalize_tts_provider": ".tts",
    "synthesize_package_audio": ".tts",
    "SUPPORTED_MOTION_STYLES": ".render",
    "normalize_motion_style": ".render",
    "render_package_video": ".render",
    "ReportVideoBuildResult": ".workflow",
    "build_report_video": ".workflow",
    "resolve_default_background_music_path": ".workflow",
    "DEFAULT_YOUTUBE_CATEGORY_ID": ".youtube",
    "YOUTUBE_PRIVACY_STATUSES": ".youtube",
    "YouTubeUploadMetadata": ".youtube",
    "YouTubeUploadResult": ".youtube",
    "build_upload_metadata": ".youtube",
    "parse_youtube_metadata_markdown": ".youtube",
    "upload_youtube_video": ".youtube",
}


def __getattr__(name: str):
    module_name = _EXPORT_TO_MODULE.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module = import_module(module_name, __name__)
    return getattr(module, name)