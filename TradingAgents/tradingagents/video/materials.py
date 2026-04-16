from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re

from .package_io import load_material_index, load_scene_manifest, resolve_package_paths, write_json


VIDEO_MATERIAL_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm", ".ogv", ".ogg"}
IMAGE_MATERIAL_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
SUPPORTED_MATERIAL_EXTENSIONS = tuple(sorted(VIDEO_MATERIAL_EXTENSIONS | IMAGE_MATERIAL_EXTENSIONS))
_TOKEN_RE = re.compile(r"[a-z0-9]+|[\u4e00-\u9fff]+", re.IGNORECASE)


@dataclass(frozen=True)
class MaterialAsset:
    path: Path
    material_type: str
    tokens: frozenset[str]


def resolve_material_type(path: str | Path | None) -> str | None:
    if path is None:
        return None
    suffix = Path(path).suffix.lower()
    if suffix in VIDEO_MATERIAL_EXTENSIONS:
        return "video"
    if suffix in IMAGE_MATERIAL_EXTENSIONS:
        return "image"
    return None


def resolve_materials_dir(package_dir: str | Path, materials_dir: str | Path | None = None) -> Path | None:
    if materials_dir is not None:
        resolved = Path(materials_dir).expanduser().resolve()
        return resolved if resolved.is_dir() else None

    candidate = resolve_package_paths(package_dir).materials_dir
    return candidate if candidate.is_dir() else None


def count_material_assets(materials_dir: str | Path | None) -> int:
    if materials_dir is None:
        return 0
    root = Path(materials_dir).expanduser().resolve()
    if not root.is_dir():
        return 0
    return sum(1 for path in root.rglob("*") if path.is_file() and resolve_material_type(path) is not None)


def build_material_index(
    package_dir: str | Path,
    *,
    materials_dir: str | Path | None = None,
) -> Path | None:
    resolved_materials_dir = resolve_materials_dir(package_dir, materials_dir)
    paths = resolve_package_paths(package_dir)
    if resolved_materials_dir is None:
        if paths.material_index_path.exists():
            paths.material_index_path.unlink()
        return None

    assets = _collect_material_assets(resolved_materials_dir)
    if not assets:
        if paths.material_index_path.exists():
            paths.material_index_path.unlink()
        return None

    manifest = load_scene_manifest(package_dir)
    usage_counts = {asset.path: 0 for asset in assets}
    assignments: list[dict[str, object]] = []
    manual_entries = _load_manual_material_entries(
        package_dir=package_dir,
        materials_dir=resolved_materials_dir,
    )
    manual_entry_map = {
        (int(entry["sceneIndex"]), int(entry["shotIndex"])): entry
        for entry in manual_entries
    }
    for entry in manual_entries:
        material_path = Path(str(entry["materialPath"])).expanduser().resolve()
        usage_counts[material_path] = usage_counts.get(material_path, 0) + 1
    assignments.extend(manual_entries)

    for scene in manifest.get("scenes", []):
        for shot in _iter_scene_shots(scene):
            shot_key = (int(scene.get("index", 0)), int(shot.get("shot_index", 1)))
            if shot_key in manual_entry_map:
                continue
            selected = _select_material_asset(
                scene=scene,
                shot=shot,
                assets=assets,
                usage_counts=usage_counts,
            )
            if selected is None:
                continue

            asset, matched_by, score = selected
            usage_counts[asset.path] = usage_counts.get(asset.path, 0) + 1
            assignments.append(
                {
                    "sceneIndex": int(scene.get("index", 0)),
                    "sceneTitle": scene.get("title", "Scene"),
                    "shotIndex": int(shot.get("shot_index", 1)),
                    "shotLabel": shot.get("label") or f"Shot {int(shot.get('shot_index', 1))}",
                    "materialPath": str(asset.path),
                    "materialType": asset.material_type,
                    "matchedBy": matched_by,
                    "score": score,
                    "selectionMode": "auto",
                }
            )

    if not assignments:
        if paths.material_index_path.exists():
            paths.material_index_path.unlink()
        return None

    write_json(
        paths.material_index_path,
        {
            "version": 1,
            "sourceDir": str(resolved_materials_dir),
            "entries": assignments,
        },
    )
    return paths.material_index_path


def save_manual_material_selection(
    package_dir: str | Path,
    *,
    scene_index: int,
    shot_index: int,
    material_path: str | Path | None,
    materials_dir: str | Path | None = None,
) -> Path | None:
    resolved_materials_dir = resolve_materials_dir(package_dir, materials_dir)
    if resolved_materials_dir is None:
        raise FileNotFoundError("materials directory not found for package")

    manifest = load_scene_manifest(package_dir)
    scene = next((item for item in manifest.get("scenes", []) if int(item.get("index", 0)) == int(scene_index)), None)
    if scene is None:
        raise KeyError(f"scene not found: {scene_index}")

    shot = next((item for item in _iter_scene_shots(scene) if int(item.get("shot_index", 1)) == int(shot_index)), None)
    if shot is None:
        raise KeyError(f"shot not found: {scene_index}:{shot_index}")

    paths = resolve_package_paths(package_dir)
    existing = load_material_index(package_dir)
    preserved_manual_entries = [
        entry
        for entry in existing.get("entries", [])
        if str(entry.get("selectionMode") or "").lower() == "manual"
        and not (
            int(entry.get("sceneIndex", -1)) == int(scene_index)
            and int(entry.get("shotIndex", -1)) == int(shot_index)
        )
    ]

    if material_path is not None:
        candidate = Path(material_path).expanduser().resolve()
        if not candidate.is_file():
            raise FileNotFoundError(f"material file not found: {candidate}")
        material_type = resolve_material_type(candidate)
        if material_type is None:
            raise ValueError(f"unsupported material file type: {candidate.suffix}")
        try:
            candidate.relative_to(resolved_materials_dir)
        except ValueError as exc:
            raise ValueError("manual material selection must stay inside the package materials directory") from exc
        preserved_manual_entries.append(
            {
                "sceneIndex": int(scene_index),
                "sceneTitle": scene.get("title", "Scene"),
                "shotIndex": int(shot_index),
                "shotLabel": shot.get("label") or f"Shot {int(shot_index)}",
                "materialPath": str(candidate),
                "materialType": material_type,
                "matchedBy": "manual-selection",
                "score": 1000,
                "selectionMode": "manual",
            }
        )

    if preserved_manual_entries:
        write_json(
            paths.material_index_path,
            {
                "version": 1,
                "sourceDir": str(resolved_materials_dir),
                "entries": preserved_manual_entries,
            },
        )
    elif paths.material_index_path.exists():
        paths.material_index_path.unlink()

    return build_material_index(package_dir, materials_dir=resolved_materials_dir)


def _collect_material_assets(materials_dir: Path) -> list[MaterialAsset]:
    assets: list[MaterialAsset] = []
    for path in sorted(materials_dir.rglob("*")):
        if not path.is_file():
            continue
        material_type = resolve_material_type(path)
        if material_type is None:
            continue
        assets.append(
            MaterialAsset(
                path=path.resolve(),
                material_type=material_type,
                tokens=frozenset(_tokenize(path.stem)),
            )
        )
    return assets


def _load_manual_material_entries(*, package_dir: str | Path, materials_dir: Path) -> list[dict[str, object]]:
    payload = load_material_index(package_dir)
    entries: list[dict[str, object]] = []
    for entry in payload.get("entries", []):
        if str(entry.get("selectionMode") or "").lower() != "manual":
            continue
        raw_path = str(entry.get("materialPath") or "").strip()
        if not raw_path:
            continue
        candidate = Path(raw_path).expanduser().resolve()
        if not candidate.is_file():
            continue
        try:
            candidate.relative_to(materials_dir)
        except ValueError:
            continue
        material_type = str(entry.get("materialType") or resolve_material_type(candidate) or "").lower()
        if material_type not in {"image", "video"}:
            continue
        entries.append(
            {
                "sceneIndex": int(entry.get("sceneIndex", 0)),
                "sceneTitle": entry.get("sceneTitle", "Scene"),
                "shotIndex": int(entry.get("shotIndex", 1)),
                "shotLabel": entry.get("shotLabel") or f"Shot {int(entry.get('shotIndex', 1) or 1)}",
                "materialPath": str(candidate),
                "materialType": material_type,
                "matchedBy": entry.get("matchedBy") or "manual-selection",
                "score": int(entry.get("score", 1000)),
                "selectionMode": "manual",
            }
        )
    return entries


def _iter_scene_shots(scene: dict) -> list[dict]:
    raw_shots = scene.get("shots")
    if isinstance(raw_shots, list) and raw_shots:
        return raw_shots
    return [
        {
            "shot_index": 1,
            "label": scene.get("title", "Scene"),
            "focus_targets": list(scene.get("focus_targets") or []),
        }
    ]


def _select_material_asset(
    *,
    scene: dict,
    shot: dict,
    assets: list[MaterialAsset],
    usage_counts: dict[Path, int],
) -> tuple[MaterialAsset, str, int] | None:
    scene_index = int(scene.get("index", 0))
    shot_index = int(shot.get("shot_index", 1))
    scene_shot_keys = {
        f"scene-{scene_index:02d}-shot-{shot_index:02d}",
        f"scene-{scene_index}-shot-{shot_index}",
    }
    scene_keys = {
        f"scene-{scene_index:02d}",
        f"scene-{scene_index}",
    }
    query_tokens = _query_tokens(scene=scene, shot=shot)

    best_asset: MaterialAsset | None = None
    best_reason = ""
    best_score = 0

    for asset in assets:
        stem = asset.path.stem.lower()
        score = 0
        reasons: list[str] = []

        if any(key == stem or key in stem for key in scene_shot_keys):
            score += 140
            reasons.append("scene-shot-name")
        elif any(key == stem or key in stem for key in scene_keys):
            score += 88
            reasons.append("scene-name")

        overlap = sorted(query_tokens & asset.tokens)
        if overlap:
            score += min(len(overlap), 4) * 12
            reasons.append("keywords=" + ",".join(overlap[:3]))

        if asset.material_type == "video":
            score += 6

        score -= usage_counts.get(asset.path, 0) * 18

        if score <= 0:
            continue

        if best_asset is None or score > best_score or (
            score == best_score and usage_counts.get(asset.path, 0) < usage_counts.get(best_asset.path, 0)
        ):
            best_asset = asset
            best_reason = ";".join(reasons) or "keywords"
            best_score = score

    if best_asset is None:
        return None
    return best_asset, best_reason, best_score


def _query_tokens(*, scene: dict, shot: dict) -> set[str]:
    tokens: set[str] = set()
    for value in [
        scene.get("title"),
        *list(scene.get("source_sections") or []),
        *list(scene.get("focus_targets") or []),
        shot.get("label"),
        *list(shot.get("focus_targets") or []),
    ]:
        tokens.update(_tokenize(str(value or "")))
    return tokens


def _tokenize(value: str) -> set[str]:
    return {token.lower() for token in _TOKEN_RE.findall(value or "") if token}