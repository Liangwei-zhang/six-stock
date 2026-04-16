from __future__ import annotations

from dataclasses import dataclass
import json
import logging
from pathlib import Path
import shutil
import subprocess
import tempfile

from .ffmpeg_utils import get_ffmpeg_executable, quote_filter_value, wav_duration_seconds
from .materials import build_material_index, resolve_material_type, resolve_materials_dir
from .package_io import load_capture_index, load_material_index, load_scene_manifest, load_shot_overrides, resolve_package_paths


logger = logging.getLogger(__name__)


MOTION_STYLE_ALIASES = {
    "remotion": "editorial",
    "remotion-like": "editorial",
}

SUPPORTED_MOTION_STYLES = ("editorial", "presentation", "minimal")
DEFAULT_FADE_DURATION = 0.18
AUTO_PRESENTER_FILENAMES = (
    "presenter.webm",
    "presenter.mov",
    "presenter.mp4",
    "presenter.png",
    "presenter.webp",
    "avatar.webm",
    "avatar.mov",
    "avatar.mp4",
    "avatar.png",
    "host.webm",
    "host.mov",
    "host.mp4",
    "host.png",
)


@dataclass(frozen=True)
class PresenterOverlay:
    asset_path: Path
    asset_type: str
    mode: str
    anchor: str
    width_ratio: float
    max_height_ratio: float
    margin_x: int
    margin_y: int
    opacity: float
    chroma_key_color: str
    chroma_similarity: float
    chroma_blend: float


def render_package_video(
    package_dir: str | Path,
    *,
    output_path: str | Path | None = None,
    materials_dir: str | Path | None = None,
    fps: int = 30,
    width: int = 1920,
    height: int = 1080,
    motion_style: str = "editorial",
    embed_subtitles: bool = True,
    burn_subtitles: bool = False,
    subtitle_font_path: str | Path | None = None,
    background_music_path: str | Path | None = None,
    background_music_volume: float = 0.14,
    overwrite: bool = False,
) -> Path:
    motion_style = normalize_motion_style(motion_style)
    manifest = load_scene_manifest(package_dir)
    capture_index = load_capture_index(package_dir)
    shot_overrides = load_shot_overrides(package_dir)
    paths = resolve_package_paths(package_dir)
    material_index = _resolve_material_index(package_dir=package_dir, materials_dir=materials_dir)
    paths.segments_dir.mkdir(parents=True, exist_ok=True)

    ffmpeg = get_ffmpeg_executable()
    final_output = Path(output_path).expanduser().resolve() if output_path else paths.output_video_path
    final_output.parent.mkdir(parents=True, exist_ok=True)
    presenter_overlay = _resolve_presenter_overlay(paths)

    scene_segments: list[Path] = []
    for scene in manifest.get("scenes", []):
        scene_index = int(scene["index"])
        audio_path = paths.audio_dir / f"scene-{scene_index:02d}.wav"
        if not audio_path.is_file():
            raise FileNotFoundError(f"scene audio missing: {audio_path}")

        segment_path = paths.segments_dir / f"scene-{scene_index:02d}.mp4"
        if not segment_path.exists() or overwrite:
            capture_entries = _collect_capture_entries_for_scene(
                scene=scene,
                capture_index=capture_index,
                material_index=material_index,
                shot_overrides=shot_overrides,
                paths=paths,
            )
            if capture_entries:
                _render_dynamic_scene_segment(
                    ffmpeg=ffmpeg,
                    scene=scene,
                    capture_entries=capture_entries,
                    audio_path=audio_path,
                    output_path=segment_path,
                    fps=fps,
                    width=width,
                    height=height,
                    motion_style=motion_style,
                )
            else:
                image_path = paths.captures_dir / f"scene-{scene_index:02d}.png"
                if not image_path.is_file():
                    raise FileNotFoundError(f"scene screenshot missing: {image_path}")
                _render_scene_segment(
                    ffmpeg=ffmpeg,
                    image_path=image_path,
                    audio_path=audio_path,
                    output_path=segment_path,
                    fps=fps,
                    width=width,
                    height=height,
                )
        scene_segments.append(segment_path)

    with tempfile.TemporaryDirectory() as temp_dir:
        concat_output = Path(temp_dir) / "concatenated.mp4"
        _concat_mp4_segments(ffmpeg, scene_segments, concat_output)

        prepared_output = concat_output
        if presenter_overlay is not None:
            presenter_output = Path(temp_dir) / "presenter-overlay.mp4"
            _apply_presenter_overlay(
                ffmpeg,
                video_path=prepared_output,
                presenter=presenter_overlay,
                output_path=presenter_output,
                width=width,
                height=height,
            )
            prepared_output = presenter_output

        if background_music_path is not None:
            mixed_output = Path(temp_dir) / "mixed-audio.mp4"
            _mix_background_music(
                ffmpeg,
                video_path=prepared_output,
                background_music_path=Path(background_music_path).expanduser().resolve(),
                output_path=mixed_output,
                volume=background_music_volume,
            )
            prepared_output = mixed_output

        if burn_subtitles and paths.captions_path.is_file():
            burned_output = Path(temp_dir) / "burned-subtitles.mp4"
            _burn_subtitles(
                ffmpeg,
                video_path=prepared_output,
                captions_path=paths.captions_path,
                output_path=burned_output,
                height=height,
                subtitle_font_path=subtitle_font_path,
            )
            prepared_output = burned_output

        if embed_subtitles and paths.captions_path.is_file():
            _embed_subtitle_track(
                ffmpeg,
                video_path=prepared_output,
                captions_path=paths.captions_path,
                output_path=final_output,
            )
        else:
            shutil.copy2(prepared_output, final_output)

    return final_output


def normalize_motion_style(motion_style: str) -> str:
    normalized = motion_style.strip().lower()
    normalized = MOTION_STYLE_ALIASES.get(normalized, normalized)
    if normalized not in SUPPORTED_MOTION_STYLES:
        raise ValueError(f"motion_style must be one of: {', '.join(SUPPORTED_MOTION_STYLES)}")
    return normalized


def _resolve_material_index(*, package_dir: str | Path, materials_dir: str | Path | None) -> dict:
    resolved_materials_dir = resolve_materials_dir(package_dir, materials_dir)
    if resolved_materials_dir is None:
        return {"version": 0, "entries": []}

    material_index_path = build_material_index(package_dir, materials_dir=resolved_materials_dir)
    if material_index_path is None:
        return {"version": 0, "entries": []}
    return load_material_index(package_dir)


def _resolve_presenter_overlay(paths) -> PresenterOverlay | None:
    config = _load_presenter_overlay_config(paths.presenter_overlay_path)
    enabled = config.get("enabled")
    if enabled is False:
        return None

    asset_path = _resolve_presenter_asset_path(paths=paths, config=config)
    if asset_path is None:
        if enabled is True:
            raise FileNotFoundError(
                f"presenter overlay enabled but no presenter asset was found under {paths.presenter_dir}"
            )
        return None

    asset_type = str(resolve_material_type(asset_path) or "image").lower()
    mode = str(config.get("mode") or "auto").strip().lower()
    if mode not in {"auto", "transparent", "chroma", "image"}:
        mode = "auto"
    if mode == "auto":
        suffix = asset_path.suffix.lower()
        if asset_type == "video":
            mode = "transparent" if suffix in {".webm", ".mov"} else "image"
        else:
            mode = "transparent" if suffix in {".png", ".webp"} else "image"

    anchor = str(config.get("anchor") or "bottom-right").strip().lower()
    if anchor not in {"bottom-right", "bottom-left", "top-right", "top-left"}:
        anchor = "bottom-right"

    return PresenterOverlay(
        asset_path=asset_path,
        asset_type="video" if asset_type == "video" else "image",
        mode=mode,
        anchor=anchor,
        width_ratio=_coerce_float(config.get("widthRatio"), minimum=0.12) or 0.28,
        max_height_ratio=_coerce_float(config.get("maxHeightRatio"), minimum=0.2) or 0.82,
        margin_x=max(int(_coerce_float(config.get("marginX"), minimum=0.0) or 36), 0),
        margin_y=max(int(_coerce_float(config.get("marginY"), minimum=0.0) or 28), 0),
        opacity=max(0.0, min(float(_coerce_float(config.get("opacity")) or 1.0), 1.0)),
        chroma_key_color=str(config.get("chromaKeyColor") or "0x00FF00").strip() or "0x00FF00",
        chroma_similarity=max(0.01, min(float(_coerce_float(config.get("chromaSimilarity")) or 0.16), 1.0)),
        chroma_blend=max(0.0, min(float(_coerce_float(config.get("chromaBlend")) or 0.04), 1.0)),
    )


def _load_presenter_overlay_config(path: Path) -> dict:
    if not path.is_file():
        return {}

    payload = json.loads(path.read_text(encoding="utf-8"))
    return payload if isinstance(payload, dict) else {}


def _resolve_presenter_asset_path(*, paths, config: dict) -> Path | None:
    raw_path = str(config.get("relativePath") or config.get("path") or "").strip()
    if raw_path:
        candidate = Path(raw_path).expanduser()
        if not candidate.is_absolute():
            candidate = (paths.package_dir / candidate).resolve()
        else:
            candidate = candidate.resolve()
        if candidate.is_file():
            return candidate

    for filename in AUTO_PRESENTER_FILENAMES:
        candidate = (paths.presenter_dir / filename).resolve()
        if candidate.is_file():
            return candidate

    if paths.presenter_dir.is_dir():
        for candidate in sorted(paths.presenter_dir.iterdir()):
            if not candidate.is_file():
                continue
            asset_type = str(resolve_material_type(candidate) or "").lower()
            if asset_type in {"image", "video"}:
                return candidate.resolve()
    return None


def _collect_capture_entries_for_scene(*, scene: dict, capture_index: dict, material_index: dict, shot_overrides: dict, paths) -> list[dict]:
    scene_index = int(scene["index"])
    indexed_entries: dict[int, dict] = {}
    for entry in capture_index.get("entries", []):
        try:
            if int(entry.get("sceneIndex", -1)) != scene_index:
                continue
            indexed_entries[int(entry.get("shotIndex", 1))] = entry
        except (TypeError, ValueError):
            continue

    material_entries: dict[int, dict] = {}
    for entry in material_index.get("entries", []):
        try:
            if int(entry.get("sceneIndex", -1)) != scene_index:
                continue
            material_entries[int(entry.get("shotIndex", 1))] = entry
        except (TypeError, ValueError):
            continue

    override_entries: dict[int, dict] = {}
    for entry in shot_overrides.get("entries", []):
        try:
            if int(entry.get("sceneIndex", -1)) != scene_index:
                continue
            override_entries[int(entry.get("shotIndex", 1))] = entry
        except (TypeError, ValueError):
            continue

    shot_entries: list[dict] = []
    for raw_shot in scene.get("shots") or []:
        shot_index = int(raw_shot.get("shot_index", len(shot_entries) + 1))
        indexed_entry = indexed_entries.get(shot_index)
        material_entry = material_entries.get(shot_index)
        image_path = _resolve_capture_path(
            indexed_entry=indexed_entry,
            fallback_path=paths.captures_dir / f"scene-{scene_index:02d}-shot-{shot_index:02d}.png",
        )
        material_path = _resolve_material_path(material_entry)
        if image_path is None and material_path is None:
            continue
        payload = {
            **raw_shot,
            **(indexed_entry or {}),
            "shotIndex": shot_index,
        }
        if image_path is not None:
            payload["path"] = str(image_path)
        if material_path is not None:
            payload["materialPath"] = str(material_path)
            payload["materialType"] = str(material_entry.get("materialType") or resolve_material_type(material_path) or "image")
            payload["materialMatch"] = material_entry.get("matchedBy")
        payload = _apply_shot_override(payload, override_entries.get(shot_index))
        shot_entries.append(payload)

    if shot_entries:
        shot_entries.sort(key=_shot_timeline_sort_key)
        return shot_entries

    fallback_scene_path = paths.captures_dir / f"scene-{scene_index:02d}.png"
    material_entry = material_entries.get(1)
    material_path = _resolve_material_path(material_entry)
    if not fallback_scene_path.is_file() and material_path is None:
        return []

    payload = {
        "shotIndex": 1,
        "label": scene.get("title", "Scene"),
        "capture_mode": scene.get("capture_mode", "focus"),
        "camera_profile": scene.get("camera_profile", "editorial_card"),
        "camera_move": scene.get("camera_move", "focus_push"),
        "crop_bias": scene.get("crop_bias", "center"),
        "motion_strength": scene.get("motion_strength", 0.16),
        "duration_weight": 1.0,
        "focus_targets": list(scene.get("focus_targets") or []),
    }
    if fallback_scene_path.is_file():
        payload["path"] = str(fallback_scene_path)
    if material_path is not None:
        payload["materialPath"] = str(material_path)
        payload["materialType"] = str(material_entry.get("materialType") or resolve_material_type(material_path) or "image")
        payload["materialMatch"] = material_entry.get("matchedBy")
    payload = _apply_shot_override(payload, override_entries.get(1))
    return [payload]


def _apply_shot_override(payload: dict, override_entry: dict | None) -> dict:
    if override_entry is None:
        return payload

    updated = dict(payload)

    timeline_order = _coerce_float(
        override_entry.get("timelineOrder", override_entry.get("timeline_order")),
        minimum=0.0,
    )
    if timeline_order is not None:
        updated["timelineOrder"] = timeline_order

    duration_weight = _coerce_float(
        override_entry.get("durationWeight", override_entry.get("duration_weight")),
        minimum=0.05,
    )
    if duration_weight is not None:
        updated["duration_weight"] = duration_weight
        updated["durationWeight"] = duration_weight

    camera_move = str(override_entry.get("cameraMove", override_entry.get("camera_move")) or "").strip()
    if camera_move:
        updated["camera_move"] = camera_move
        updated["cameraMove"] = camera_move

    crop_bias = str(override_entry.get("cropBias", override_entry.get("crop_bias")) or "").strip()
    if crop_bias:
        updated["crop_bias"] = crop_bias
        updated["cropBias"] = crop_bias

    motion_strength = _coerce_float(
        override_entry.get("motionStrength", override_entry.get("motion_strength")),
        minimum=0.02,
    )
    if motion_strength is not None:
        updated["motion_strength"] = motion_strength
        updated["motionStrength"] = motion_strength

    clip_start = _coerce_float(
        override_entry.get("materialClipStartSeconds", override_entry.get("material_clip_start_seconds")),
        minimum=0.0,
    )
    if clip_start is not None:
        updated["materialClipStartSeconds"] = clip_start

    return updated


def _shot_timeline_sort_key(item: dict) -> tuple[float, int]:
    timeline_order = _coerce_float(item.get("timelineOrder", item.get("timeline_order")), minimum=0.0)
    if timeline_order is None:
        timeline_order = float(int(item.get("shotIndex", 1)))
    return timeline_order, int(item.get("shotIndex", 1))


def _coerce_float(value: object, *, minimum: float | None = None) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if minimum is not None:
        parsed = max(parsed, minimum)
    return parsed


def _resolve_capture_path(*, indexed_entry: dict | None, fallback_path: Path) -> Path | None:
    candidate = None
    if indexed_entry is not None:
        raw_path = str(indexed_entry.get("path", "")).strip()
        if raw_path:
            candidate = Path(raw_path).expanduser().resolve()
    if candidate is not None and candidate.is_file():
        return candidate
    if fallback_path.is_file():
        return fallback_path
    return None


def _resolve_material_path(material_entry: dict | None) -> Path | None:
    if material_entry is None:
        return None
    raw_path = str(material_entry.get("materialPath", "")).strip()
    if not raw_path:
        return None
    candidate = Path(raw_path).expanduser().resolve()
    return candidate if candidate.is_file() else None


def _render_dynamic_scene_segment(
    *,
    ffmpeg: str,
    scene: dict,
    capture_entries: list[dict],
    audio_path: Path,
    output_path: Path,
    fps: int,
    width: int,
    height: int,
    motion_style: str,
) -> None:
    scene_duration = max(wav_duration_seconds(audio_path), 0.2)
    shot_plan = _build_shot_plan(capture_entries, total_duration=scene_duration)

    with tempfile.TemporaryDirectory() as temp_dir:
        temp_root = Path(temp_dir)
        shot_segments: list[Path] = []

        for shot in shot_plan:
            shot_index = int(shot.get("shotIndex", 1))
            segment_path = temp_root / f"scene-{int(scene['index']):02d}-shot-{shot_index:02d}.mp4"
            material_path = _resolve_optional_path(shot.get("materialPath"))
            material_type = str(shot.get("materialType") or resolve_material_type(material_path) or "").lower()
            if material_path is not None and material_type == "video":
                _render_dynamic_video_shot_segment(
                    ffmpeg=ffmpeg,
                    video_path=material_path,
                    shot=shot,
                    output_path=segment_path,
                    fps=fps,
                    width=width,
                    height=height,
                    motion_style=motion_style,
                )
            else:
                render_image_path = material_path or Path(str(shot["path"])).expanduser().resolve()
                _render_dynamic_shot_segment(
                    ffmpeg=ffmpeg,
                    image_path=render_image_path,
                    shot=shot,
                    output_path=segment_path,
                    fps=fps,
                    width=width,
                    height=height,
                    motion_style=motion_style,
                )
            shot_segments.append(segment_path)

        scene_video = temp_root / f"scene-{int(scene['index']):02d}-video.mp4"
        _concat_mp4_segments(ffmpeg, shot_segments, scene_video)
        _mux_audio(ffmpeg, video_path=scene_video, audio_path=audio_path, output_path=output_path)


def _build_shot_plan(capture_entries: list[dict], *, total_duration: float) -> list[dict]:
    weights = [max(float(item.get("duration_weight", 1.0)), 0.05) for item in capture_entries]
    total_weight = sum(weights) or float(len(capture_entries))
    remaining_duration = total_duration
    shot_plan: list[dict] = []

    for index, entry in enumerate(capture_entries):
        remaining_shots = len(capture_entries) - index - 1
        minimum_tail = remaining_shots * 0.18
        target_duration = total_duration * (weights[index] / total_weight)
        if remaining_shots == 0:
            shot_duration = max(remaining_duration, 0.18)
        else:
            shot_duration = max(0.18, min(target_duration, remaining_duration - minimum_tail))
        remaining_duration = max(remaining_duration - shot_duration, 0.0)
        shot_plan.append({**entry, "duration_seconds": round(shot_duration, 3)})

    return shot_plan


def _render_dynamic_shot_segment(
    *,
    ffmpeg: str,
    image_path: Path,
    shot: dict,
    output_path: Path,
    fps: int,
    width: int,
    height: int,
    motion_style: str,
) -> None:
    duration_seconds = max(float(shot.get("duration_seconds", 1.0)), 0.18)
    filtergraph = _build_motion_filter(
        shot=shot,
        duration_seconds=duration_seconds,
        width=width,
        height=height,
        motion_style=motion_style,
    )
    _run_ffmpeg(
        ffmpeg,
        [
            "-loop",
            "1",
            "-framerate",
            str(fps),
            "-i",
            str(image_path),
            "-t",
            f"{duration_seconds:.3f}",
            "-vf",
            filtergraph,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-an",
            str(output_path),
        ],
    )


def _render_dynamic_video_shot_segment(
    *,
    ffmpeg: str,
    video_path: Path,
    shot: dict,
    output_path: Path,
    fps: int,
    width: int,
    height: int,
    motion_style: str,
) -> None:
    duration_seconds = max(float(shot.get("duration_seconds", 1.0)), 0.18)
    clip_start_seconds = max(
        float(shot.get("materialClipStartSeconds") or shot.get("material_clip_start_seconds") or 0.0),
        0.0,
    )
    filtergraph = _build_motion_filter(
        shot=shot,
        duration_seconds=duration_seconds,
        width=width,
        height=height,
        motion_style=motion_style,
    )
    _run_ffmpeg(
        ffmpeg,
        [
            *(["-ss", f"{clip_start_seconds:.3f}"] if clip_start_seconds > 0 else []),
            "-stream_loop",
            "-1",
            "-i",
            str(video_path),
            "-t",
            f"{duration_seconds:.3f}",
            "-vf",
            filtergraph,
            "-r",
            str(fps),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-an",
            "-movflags",
            "+faststart",
            str(output_path),
        ],
    )


def _build_motion_filter(
    *,
    shot: dict,
    duration_seconds: float,
    width: int,
    height: int,
    motion_style: str,
) -> str:
    motion = _resolve_motion_params(shot=shot, motion_style=motion_style)
    zoom_expr = f"{motion['start_zoom']:.6f}+({motion['end_zoom'] - motion['start_zoom']:.6f})*(t/{duration_seconds:.6f})"
    focus_x_expr = f"{motion['start_focus_x']:.6f}+({motion['end_focus_x'] - motion['start_focus_x']:.6f})*(t/{duration_seconds:.6f})"
    focus_y_expr = f"{motion['start_focus_y']:.6f}+({motion['end_focus_y'] - motion['start_focus_y']:.6f})*(t/{duration_seconds:.6f})"
    scale_width_expr = f"{width}*({zoom_expr})"
    scale_height_expr = f"{height}*({zoom_expr})"
    crop_x_expr = f"max(min(({focus_x_expr})*iw-{width}/2,iw-{width}),0)"
    crop_y_expr = f"max(min(({focus_y_expr})*ih-{height}/2,ih-{height}),0)"
    fade_duration = min(DEFAULT_FADE_DURATION, duration_seconds / 4)

    filters = [
        f"scale=w={quote_filter_value(scale_width_expr)}:h={quote_filter_value(scale_height_expr)}:force_original_aspect_ratio=increase:eval=frame",
        f"crop={width}:{height}:{quote_filter_value(crop_x_expr)}:{quote_filter_value(crop_y_expr)}",
        "setsar=1",
        *_style_filters(motion_style=motion_style, duration_seconds=duration_seconds),
        f"fade=t=in:st=0:d={fade_duration:.3f}",
        f"fade=t=out:st={max(duration_seconds - fade_duration, 0):.3f}:d={fade_duration:.3f}",
        "format=yuv420p",
    ]
    return ",".join(filters)


def _style_filters(*, motion_style: str, duration_seconds: float) -> list[str]:
    progress_expr = quote_filter_value(f"iw*min(t/{duration_seconds:.6f},1)")
    if motion_style == "minimal":
        return ["eq=saturation=1.00:contrast=1.01:brightness=0.01"]
    if motion_style == "presentation":
        return [
            "eq=saturation=1.02:contrast=1.02:brightness=0.01",
            "drawbox=x=0:y=0:w=iw:h=42:color=0x10233a@0.10:t=fill",
            f"drawbox=x=0:y=ih-8:w={progress_expr}:h=8:color=0x1d4ed8@0.45:t=fill",
        ]
    return [
        "eq=saturation=1.04:contrast=1.03:brightness=0.01",
        "unsharp=5:5:0.4:5:5:0.0",
        "drawbox=x=0:y=0:w=iw:h=52:color=0x111827@0.12:t=fill",
        "drawbox=x=0:y=ih-14:w=iw:h=14:color=0x111827@0.10:t=fill",
        f"drawbox=x=0:y=ih-10:w={progress_expr}:h=10:color=0xb45a36@0.52:t=fill",
    ]


def _resolve_motion_params(*, shot: dict, motion_style: str) -> dict[str, float]:
    focus_x, focus_y = _resolve_focus_point(shot)
    movement = str(shot.get("camera_move") or shot.get("cameraMove") or "focus_push")
    motion_strength = max(float(shot.get("motion_strength") or shot.get("motionStrength") or 0.16), 0.02)
    style_zoom_factor = {"editorial": 0.55, "presentation": 0.4, "minimal": 0.18}[motion_style]
    base_zoom = 1.0 + motion_strength * 0.18
    travel_zoom = 1.03 + motion_strength * style_zoom_factor

    start_focus_x = end_focus_x = focus_x
    start_focus_y = end_focus_y = focus_y
    start_zoom = base_zoom
    end_zoom = travel_zoom

    if movement == "zoom_out":
        start_zoom = max(travel_zoom, 1.08)
        end_zoom = 1.0
    elif movement in {"zoom_in", "focus_push"}:
        start_zoom = 1.0
        end_zoom = max(travel_zoom, 1.08)
    elif movement == "pan_lr":
        start_zoom = end_zoom = max(base_zoom, 1.06)
        start_focus_x = _clamp(focus_x - 0.16, 0.22, 0.78)
        end_focus_x = _clamp(focus_x + 0.16, 0.22, 0.78)
    elif movement == "pan_rl":
        start_zoom = end_zoom = max(base_zoom, 1.06)
        start_focus_x = _clamp(focus_x + 0.16, 0.22, 0.78)
        end_focus_x = _clamp(focus_x - 0.16, 0.22, 0.78)
    elif movement == "compare_sweep":
        start_zoom = end_zoom = max(base_zoom, 1.05)
        start_focus_x = 0.32
        end_focus_x = 0.68
    elif movement == "path_sweep":
        start_zoom = end_zoom = max(base_zoom, 1.04)
        start_focus_x = _clamp(focus_x - 0.12, 0.28, 0.72)
        end_focus_x = _clamp(focus_x + 0.12, 0.28, 0.72)
        start_focus_y = _clamp(focus_y - 0.08, 0.22, 0.72)
        end_focus_y = _clamp(focus_y + 0.08, 0.22, 0.78)
    elif movement == "drift_up":
        start_zoom = end_zoom = max(base_zoom, 1.05)
        start_focus_y = _clamp(focus_y + 0.08, 0.28, 0.78)
        end_focus_y = _clamp(focus_y - 0.08, 0.22, 0.72)
    elif movement == "drift_down":
        start_zoom = end_zoom = max(base_zoom, 1.05)
        start_focus_y = _clamp(focus_y - 0.08, 0.22, 0.72)
        end_focus_y = _clamp(focus_y + 0.08, 0.28, 0.78)

    return {
        "start_focus_x": _clamp(start_focus_x, 0.16, 0.84),
        "end_focus_x": _clamp(end_focus_x, 0.16, 0.84),
        "start_focus_y": _clamp(start_focus_y, 0.16, 0.84),
        "end_focus_y": _clamp(end_focus_y, 0.16, 0.84),
        "start_zoom": max(start_zoom, 1.0),
        "end_zoom": max(end_zoom, 1.0),
    }


def _resolve_focus_point(shot: dict) -> tuple[float, float]:
    point = shot.get("focusPoint") or shot.get("focus_point")
    if isinstance(point, dict):
        try:
            return (
                _clamp(float(point.get("x", 0.5)), 0.0, 1.0),
                _clamp(float(point.get("y", 0.5)), 0.0, 1.0),
            )
        except (TypeError, ValueError):
            pass

    crop_rect = shot.get("cropRect") or shot.get("crop_rect")
    viewport = shot.get("viewport") if isinstance(shot.get("viewport"), dict) else None
    if isinstance(crop_rect, dict) and viewport is not None:
        try:
            viewport_width = float(viewport.get("width", 1.0)) or 1.0
            viewport_height = float(viewport.get("height", 1.0)) or 1.0
            return (
                _clamp((float(crop_rect.get("x", 0.0)) + float(crop_rect.get("width", viewport_width)) / 2) / viewport_width, 0.0, 1.0),
                _clamp((float(crop_rect.get("y", 0.0)) + float(crop_rect.get("height", viewport_height)) / 2) / viewport_height, 0.0, 1.0),
            )
        except (TypeError, ValueError):
            pass

    return _bias_point(str(shot.get("crop_bias") or shot.get("cropBias") or "center"))


def _bias_point(crop_bias: str) -> tuple[float, float]:
    return {
        "top": (0.5, 0.24),
        "upper": (0.5, 0.34),
        "center": (0.5, 0.5),
        "bottom": (0.5, 0.72),
        "left": (0.34, 0.5),
        "right": (0.66, 0.5),
    }.get(crop_bias, (0.5, 0.5))


def _concat_mp4_segments(ffmpeg: str, segments: list[Path], output_path: Path) -> None:
    if len(segments) == 1:
        shutil.copy2(segments[0], output_path)
        return

    with tempfile.TemporaryDirectory() as temp_dir:
        concat_list = Path(temp_dir) / "concat.txt"
        concat_list.write_text(
            "\n".join(f"file '{segment.as_posix()}'" for segment in segments) + "\n",
            encoding="utf-8",
        )
        _run_ffmpeg(
            ffmpeg,
            [
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-c",
                "copy",
                str(output_path),
            ],
        )


def _apply_presenter_overlay(
    ffmpeg: str,
    *,
    video_path: Path,
    presenter: PresenterOverlay,
    output_path: Path,
    width: int,
    height: int,
) -> None:
    scale_width = max(int(width * presenter.width_ratio), 96)
    scale_height = max(int(height * presenter.max_height_ratio), 120)
    overlay_filter = _build_presenter_overlay_filter(
        presenter=presenter,
        scale_width=scale_width,
        scale_height=scale_height,
    )
    overlay_position = _build_presenter_overlay_position(presenter=presenter)
    overlay_input = (
        ["-stream_loop", "-1", "-i", str(presenter.asset_path)]
        if presenter.asset_type == "video"
        else ["-loop", "1", "-i", str(presenter.asset_path)]
    )
    _run_ffmpeg(
        ffmpeg,
        [
            "-i",
            str(video_path),
            *overlay_input,
            "-filter_complex",
            f"[1:v]{overlay_filter}[presenter];[0:v][presenter]overlay={overlay_position}:format=auto:shortest=1[vout]",
            "-map",
            "[vout]",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-shortest",
            "-movflags",
            "+faststart",
            str(output_path),
        ],
    )


def _build_presenter_overlay_filter(*, presenter: PresenterOverlay, scale_width: int, scale_height: int) -> str:
    filters = [
        f"scale={scale_width}:{scale_height}:force_original_aspect_ratio=decrease",
        "setsar=1",
    ]
    if presenter.mode == "chroma":
        filters.extend(
            [
                "format=rgba",
                f"colorkey={presenter.chroma_key_color}:{presenter.chroma_similarity:.3f}:{presenter.chroma_blend:.3f}",
            ]
        )
    elif presenter.mode in {"transparent", "image"}:
        filters.append("format=rgba")

    if presenter.opacity < 0.999:
        filters.append(f"colorchannelmixer=aa={presenter.opacity:.3f}")
    return ",".join(filters)


def _build_presenter_overlay_position(*, presenter: PresenterOverlay) -> str:
    if presenter.anchor == "top-left":
        return f"{presenter.margin_x}:{presenter.margin_y}"
    if presenter.anchor == "top-right":
        return f"W-w-{presenter.margin_x}:{presenter.margin_y}"
    if presenter.anchor == "bottom-left":
        return f"{presenter.margin_x}:H-h-{presenter.margin_y}"
    return f"W-w-{presenter.margin_x}:H-h-{presenter.margin_y}"


def _embed_subtitle_track(ffmpeg: str, *, video_path: Path, captions_path: Path, output_path: Path) -> None:
    try:
        _run_ffmpeg(
            ffmpeg,
            [
                "-i",
                str(video_path),
                "-i",
                str(captions_path),
                "-c:v",
                "copy",
                "-c:a",
                "copy",
                "-c:s",
                "mov_text",
                "-metadata:s:s:0",
                "language=zho",
                str(output_path),
            ],
        )
    except subprocess.CalledProcessError:
        shutil.copy2(video_path, output_path)


def _mix_background_music(
    ffmpeg: str,
    *,
    video_path: Path,
    background_music_path: Path,
    output_path: Path,
    volume: float,
) -> None:
    if not background_music_path.is_file():
        shutil.copy2(video_path, output_path)
        return

    normalized_volume = max(0.0, min(float(volume), 1.0))
    try:
        _run_ffmpeg(
            ffmpeg,
            [
                "-stream_loop",
                "-1",
                "-i",
                str(background_music_path),
                "-i",
                str(video_path),
                "-filter_complex",
                f"[0:a]volume={normalized_volume:.3f}[bgm];[1:a][bgm]amix=inputs=2:duration=first:dropout_transition=3[aout]",
                "-map",
                "1:v:0",
                "-map",
                "[aout]",
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-shortest",
                "-movflags",
                "+faststart",
                str(output_path),
            ],
        )
    except subprocess.CalledProcessError:
        logger.warning("failed to mix background music; continuing with narration-only audio", exc_info=True)
        shutil.copy2(video_path, output_path)


def _burn_subtitles(
    ffmpeg: str,
    *,
    video_path: Path,
    captions_path: Path,
    output_path: Path,
    height: int,
    subtitle_font_path: str | Path | None,
) -> None:
    if not captions_path.is_file():
        shutil.copy2(video_path, output_path)
        return

    subtitle_font = _resolve_subtitle_font_path(subtitle_font_path)
    subtitle_filter = _build_subtitle_filter(
        captions_path=captions_path,
        subtitle_font_path=subtitle_font,
        height=height,
    )
    try:
        _run_ffmpeg(
            ffmpeg,
            [
                "-i",
                str(video_path),
                "-vf",
                subtitle_filter,
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "18",
                "-c:a",
                "copy",
                "-movflags",
                "+faststart",
                str(output_path),
            ],
        )
    except subprocess.CalledProcessError:
        logger.warning("failed to burn subtitles into video; continuing without hard subtitles", exc_info=True)
        shutil.copy2(video_path, output_path)


def _resolve_subtitle_font_path(subtitle_font_path: str | Path | None) -> Path | None:
    if subtitle_font_path is not None:
        candidate = Path(subtitle_font_path).expanduser().resolve()
        if candidate.is_file():
            return candidate

    candidates = [
        Path(__file__).resolve().parents[2] / "assets" / "fonts" / "simhei.ttf",
        Path.cwd() / "simhei.ttf",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _build_subtitle_filter(*, captions_path: Path, subtitle_font_path: Path | None, height: int) -> str:
    font_size = min(34, max(20, int(height * 0.031)))
    margin_v = max(30, int(height * 0.045))
    force_style_parts = [
        "FontName=SimHei",
        f"FontSize={font_size}",
        "PrimaryColour=&H00FFFFFF",
        "OutlineColour=&H00000000",
        "BackColour=&H00000000",
        "BorderStyle=1",
        "Outline=2",
        "Shadow=1",
        f"MarginV={margin_v}",
        "Alignment=2",
    ]
    options = [f"subtitles={_escape_filter_path(captions_path)}"]
    if subtitle_font_path is not None:
        options.append(f"fontsdir={_escape_filter_path(subtitle_font_path.parent)}")
    options.append(f"force_style='{','.join(force_style_parts)}'")
    return ":".join(options)


def _escape_filter_path(path: Path) -> str:
    return (
        str(path)
        .replace("\\", "\\\\")
        .replace(":", "\\:")
        .replace("'", "\\'")
        .replace(",", "\\,")
    )


def _mux_audio(ffmpeg: str, *, video_path: Path, audio_path: Path, output_path: Path) -> None:
    _run_ffmpeg(
        ffmpeg,
        [
            "-i",
            str(video_path),
            "-i",
            str(audio_path),
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-shortest",
            "-movflags",
            "+faststart",
            str(output_path),
        ],
    )


def _render_scene_segment(
    *,
    ffmpeg: str,
    image_path: Path,
    audio_path: Path,
    output_path: Path,
    fps: int,
    width: int,
    height: int,
) -> None:
    duration_seconds = max(wav_duration_seconds(audio_path), 0.1)
    scale_filter = (
        f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p"
    )
    _run_ffmpeg(
        ffmpeg,
        [
            "-loop",
            "1",
            "-framerate",
            str(fps),
            "-i",
            str(image_path),
            "-t",
            f"{duration_seconds:.3f}",
            "-i",
            str(audio_path),
            "-vf",
            scale_filter,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-tune",
            "stillimage",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-pix_fmt",
            "yuv420p",
            "-shortest",
            "-movflags",
            "+faststart",
            str(output_path),
        ],
    )


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return max(minimum, min(value, maximum))


def _resolve_optional_path(raw_path: object) -> Path | None:
    if raw_path is None:
        return None
    candidate = Path(str(raw_path)).expanduser().resolve()
    return candidate if candidate.is_file() else None


def _run_ffmpeg(ffmpeg: str, arguments: list[str]) -> None:
    subprocess.run([ffmpeg, "-y", *arguments], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)