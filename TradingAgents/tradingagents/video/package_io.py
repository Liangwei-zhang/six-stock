from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import json


@dataclass(frozen=True)
class VideoPackagePaths:
    package_dir: Path
    manifest_path: Path
    html_snapshot_path: Path
    presenter_overlay_path: Path
    storyboard_path: Path
    narration_path: Path
    captions_path: Path
    presenter_dir: Path
    materials_dir: Path
    material_index_path: Path
    captures_dir: Path
    capture_index_path: Path
    audio_dir: Path
    render_dir: Path
    segments_dir: Path
    shot_overrides_path: Path
    timings_path: Path
    output_video_path: Path


def resolve_package_paths(package_dir: str | Path) -> VideoPackagePaths:
    root = Path(package_dir).expanduser().resolve()
    return VideoPackagePaths(
        package_dir=root,
        manifest_path=root / "scene-manifest.json",
        html_snapshot_path=root / "report-view.html",
        presenter_overlay_path=root / "presenter-overlay.json",
        storyboard_path=root / "storyboard-zh.md",
        narration_path=root / "narration-zh.md",
        captions_path=root / "captions-zh.srt",
        presenter_dir=root / "presenter",
        materials_dir=root / "materials",
        material_index_path=root / "materials" / "material-index.json",
        captures_dir=root / "captures",
        capture_index_path=root / "captures" / "capture-index.json",
        audio_dir=root / "audio",
        render_dir=root / "render",
        segments_dir=root / "render" / "segments",
        shot_overrides_path=root / "render" / "shot-overrides.json",
        timings_path=root / "audio" / "timings.json",
        output_video_path=root / "render" / "final-video.mp4",
    )


def load_scene_manifest(package_dir: str | Path) -> dict:
    paths = resolve_package_paths(package_dir)
    if not paths.manifest_path.is_file():
        raise FileNotFoundError(f"scene manifest not found: {paths.manifest_path}")
    return json.loads(paths.manifest_path.read_text(encoding="utf-8"))


def load_capture_index(package_dir: str | Path) -> dict:
    paths = resolve_package_paths(package_dir)
    if not paths.capture_index_path.is_file():
        return {"version": 0, "entries": []}

    payload = json.loads(paths.capture_index_path.read_text(encoding="utf-8"))
    if isinstance(payload, list):
        return {"version": 1, "entries": payload}
    if not isinstance(payload, dict):
        raise ValueError(f"capture index format is invalid: {paths.capture_index_path}")
    payload.setdefault("entries", [])
    payload.setdefault("version", 2)
    return payload


def load_material_index(package_dir: str | Path) -> dict:
    paths = resolve_package_paths(package_dir)
    if not paths.material_index_path.is_file():
        return {"version": 0, "entries": []}

    payload = json.loads(paths.material_index_path.read_text(encoding="utf-8"))
    if isinstance(payload, list):
        return {"version": 1, "entries": payload}
    if not isinstance(payload, dict):
        raise ValueError(f"material index format is invalid: {paths.material_index_path}")
    payload.setdefault("entries", [])
    payload.setdefault("version", 1)
    return payload


def load_shot_overrides(package_dir: str | Path) -> dict:
    paths = resolve_package_paths(package_dir)
    if not paths.shot_overrides_path.is_file():
        return {"version": 0, "entries": []}

    payload = json.loads(paths.shot_overrides_path.read_text(encoding="utf-8"))
    if isinstance(payload, list):
        return {"version": 1, "entries": payload}
    if not isinstance(payload, dict):
        raise ValueError(f"shot overrides format is invalid: {paths.shot_overrides_path}")
    payload.setdefault("entries", [])
    payload.setdefault("version", 1)
    return payload


def write_json(path: Path, payload: dict | list) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")