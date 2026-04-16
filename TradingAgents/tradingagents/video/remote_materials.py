from __future__ import annotations

from dataclasses import dataclass
import logging
import os
from pathlib import Path
import re
from threading import Lock
from urllib.parse import urlencode, urlparse

import requests

from tradingagents.common.env import load_project_dotenv

from .materials import resolve_material_type, resolve_materials_dir
from .package_io import load_scene_manifest, resolve_package_paths, write_json


load_project_dotenv()


logger = logging.getLogger(__name__)


REMOTE_MATERIAL_PROVIDERS = ("wikimedia", "pexels", "pixabay")
DEFAULT_REMOTE_MATERIAL_PROVIDER = "wikimedia"
_TOKEN_RE = re.compile(r"[a-z0-9]+|[\u4e00-\u9fff]+", re.IGNORECASE)
_API_KEY_LOCK = Lock()
_API_KEY_INDEX: dict[str, int] = {provider: 0 for provider in REMOTE_MATERIAL_PROVIDERS}
_PROVIDER_ENV_VARS = {
    "pexels": (
        "TRADINGAGENTS_VIDEO_PEXELS_API_KEYS",
        "TRADINGAGENTS_VIDEO_PEXELS_API_KEY",
        "PEXELS_API_KEYS",
        "PEXELS_API_KEY",
    ),
    "pixabay": (
        "TRADINGAGENTS_VIDEO_PIXABAY_API_KEYS",
        "TRADINGAGENTS_VIDEO_PIXABAY_API_KEY",
        "PIXABAY_API_KEYS",
        "PIXABAY_API_KEY",
    ),
}
_SECTION_QUERY_MAP = {
    "执行决策": ["financial analyst desk", "stock trader monitors", "business strategy meeting"],
    "市场报告": ["stock market chart", "trading screen close up", "financial dashboard"],
    "情绪报告": ["investor reaction", "financial district timelapse", "stock exchange crowd"],
    "新闻报告": ["financial newsroom", "breaking news studio", "newspaper press"],
    "基本面报告": ["data center servers", "business office team", "semiconductor factory"],
    "投资计划": ["financial planning desk", "analyst team meeting", "risk management chart"],
    "投资计划与辩论整合": ["risk analysis chart", "business strategy meeting", "trading screen"],
    "最终决策": ["financial analyst desk", "trading desk monitors", "business decision meeting"],
}
_KEYWORD_QUERY_MAP = {
    "ai": ["artificial intelligence data center", "semiconductor chip close up"],
    "人工智能": ["artificial intelligence data center", "semiconductor chip close up"],
    "chip": ["semiconductor chip close up", "chip factory"],
    "芯片": ["semiconductor chip close up", "chip factory"],
    "server": ["data center server room"],
    "数据中心": ["data center server room"],
    "robotaxi": ["self driving car city"],
    "fsd": ["self driving car dashboard"],
    "tesla": ["electric vehicle factory", "electric car charging"],
    "tsla": ["electric vehicle factory", "electric car charging"],
    "nvda": ["semiconductor factory", "data center servers"],
    "orcl": ["server room", "enterprise office"],
    "msft": ["cloud data center", "corporate office"],
    "news": ["financial newsroom"],
    "新闻": ["financial newsroom"],
    "risk": ["risk analysis chart", "falling stock chart"],
    "风险": ["risk analysis chart", "falling stock chart"],
    "market": ["stock market chart", "trading screen close up"],
    "市场": ["stock market chart", "trading screen close up"],
}


@dataclass(frozen=True)
class RemoteMaterialCandidate:
    provider: str
    query: str
    url: str
    material_type: str = "video"
    page_url: str | None = None
    duration_seconds: float | None = None
    width: int | None = None
    height: int | None = None


@dataclass(frozen=True)
class RemoteMaterialFetchResult:
    materials_dir: Path
    manifest_path: Path
    providers: tuple[str, ...]
    downloaded_paths: tuple[Path, ...]
    entries: tuple[dict[str, object], ...]


def normalize_remote_material_providers(
    providers: str | list[str] | tuple[str, ...] | None,
) -> tuple[str, ...]:
    raw_values: list[str] = []
    if providers is None:
        raw_values = [DEFAULT_REMOTE_MATERIAL_PROVIDER]
    elif isinstance(providers, str):
        raw_values = re.split(r"[\s,;]+", providers)
    else:
        for provider in providers:
            raw_values.extend(re.split(r"[\s,;]+", str(provider)))

    normalized: list[str] = []
    for value in raw_values:
        candidate = value.strip().lower()
        if not candidate:
            continue
        if candidate not in REMOTE_MATERIAL_PROVIDERS:
            raise ValueError(f"remote material provider must be one of: {', '.join(REMOTE_MATERIAL_PROVIDERS)}")
        if candidate not in normalized:
            normalized.append(candidate)

    if not normalized:
        return (DEFAULT_REMOTE_MATERIAL_PROVIDER,)
    return tuple(normalized)


def fetch_remote_materials(
    package_dir: str | Path,
    *,
    providers: str | list[str] | tuple[str, ...] | None = None,
    materials_dir: str | Path | None = None,
    per_shot: int = 1,
    timeout_seconds: int = 45,
) -> RemoteMaterialFetchResult:
    normalized_providers = normalize_remote_material_providers(providers)
    resolved_materials_dir = _resolve_download_materials_dir(package_dir, materials_dir)
    manifest = load_scene_manifest(package_dir)
    _validate_provider_keys(normalized_providers)

    downloaded_paths: list[Path] = []
    entries: list[dict[str, object]] = []
    used_urls: set[str] = set()

    with requests.Session() as session:
        for scene in manifest.get("scenes", []):
            scene_index = int(scene.get("index", 0))
            for shot in _iter_scene_shots(scene):
                shot_index = int(shot.get("shot_index", 1))
                queries = build_remote_material_queries(manifest=manifest, scene=scene, shot=shot)
                if not queries:
                    continue

                per_shot_downloaded = 0
                for provider in normalized_providers:
                    provider_rate_limited = False
                    for query in queries:
                        if provider_rate_limited:
                            break
                        candidates = search_remote_material_candidates(
                            session=session,
                            provider=provider,
                            query=query,
                            timeout_seconds=timeout_seconds,
                        )
                        for candidate in candidates:
                            if candidate.url in used_urls:
                                continue
                            try:
                                destination_path = download_remote_material_candidate(
                                    session=session,
                                    candidate=candidate,
                                    materials_dir=resolved_materials_dir,
                                    scene_index=scene_index,
                                    shot_index=shot_index,
                                    ordinal=per_shot_downloaded + 1,
                                    timeout_seconds=timeout_seconds,
                                )
                            except requests.HTTPError as exc:
                                status_code = _http_error_status_code(exc)
                                if status_code == 429:
                                    logger.warning(
                                        "remote material provider is rate limited; stopping further downloads for this provider during the current fetch",
                                        extra={
                                            "provider": candidate.provider,
                                            "query": candidate.query,
                                            "url": candidate.url,
                                        },
                                        exc_info=True,
                                    )
                                    provider_rate_limited = True
                                    break
                                logger.warning(
                                    "failed to download remote material candidate; continuing with the next candidate",
                                    extra={
                                        "provider": candidate.provider,
                                        "query": candidate.query,
                                        "url": candidate.url,
                                    },
                                    exc_info=True,
                                )
                                continue
                            except requests.RequestException:
                                logger.warning(
                                    "failed to download remote material candidate; continuing with the next candidate",
                                    extra={
                                        "provider": candidate.provider,
                                        "query": candidate.query,
                                        "url": candidate.url,
                                    },
                                    exc_info=True,
                                )
                                continue
                            if destination_path is None:
                                continue

                            used_urls.add(candidate.url)
                            downloaded_paths.append(destination_path)
                            entries.append(
                                {
                                    "sceneIndex": scene_index,
                                    "sceneTitle": scene.get("title", "Scene"),
                                    "shotIndex": shot_index,
                                    "shotLabel": shot.get("label") or f"Shot {shot_index}",
                                    "provider": candidate.provider,
                                    "query": candidate.query,
                                    "remoteUrl": candidate.url,
                                    "pageUrl": candidate.page_url,
                                    "downloadedPath": str(destination_path),
                                    "durationSeconds": candidate.duration_seconds,
                                }
                            )
                            per_shot_downloaded += 1
                            if per_shot_downloaded >= max(per_shot, 1):
                                break
                        if provider_rate_limited:
                            break
                        if per_shot_downloaded >= max(per_shot, 1):
                            break
                    if per_shot_downloaded >= max(per_shot, 1):
                        break

    manifest_path = resolved_materials_dir / "remote-materials.json"
    write_json(
        manifest_path,
        {
            "version": 1,
            "providers": list(normalized_providers),
            "materialsDir": str(resolved_materials_dir),
            "downloadedCount": len(downloaded_paths),
            "entries": entries,
        },
    )

    return RemoteMaterialFetchResult(
        materials_dir=resolved_materials_dir,
        manifest_path=manifest_path,
        providers=normalized_providers,
        downloaded_paths=tuple(downloaded_paths),
        entries=tuple(entries),
    )


def build_remote_material_queries(*, manifest: dict, scene: dict, shot: dict) -> list[str]:
    queries: list[str] = []
    for section in list(scene.get("source_sections") or []):
        queries.extend(_SECTION_QUERY_MAP.get(str(section), []))

    query_tokens = _query_tokens(manifest=manifest, scene=scene, shot=shot)
    for token in query_tokens:
        queries.extend(_KEYWORD_QUERY_MAP.get(token, []))

    queries.extend(["stock market chart", "business office team", "financial newsroom"])

    deduplicated: list[str] = []
    for query in queries:
        normalized = query.strip().lower()
        if not normalized:
            continue
        if normalized not in deduplicated:
            deduplicated.append(normalized)
    return deduplicated[:8]


def search_remote_material_candidates(
    *,
    session: requests.Session,
    provider: str,
    query: str,
    timeout_seconds: int = 45,
) -> list[RemoteMaterialCandidate]:
    normalized_provider = provider.strip().lower()
    if normalized_provider == "wikimedia":
        return _search_wikimedia_commons_media(session=session, query=query, timeout_seconds=timeout_seconds)
    if normalized_provider == "pexels":
        return _search_pexels_videos(session=session, query=query, timeout_seconds=timeout_seconds)
    if normalized_provider == "pixabay":
        return _search_pixabay_videos(session=session, query=query, timeout_seconds=timeout_seconds)
    raise ValueError(f"unsupported remote material provider: {provider}")


def download_remote_material_candidate(
    *,
    session: requests.Session,
    candidate: RemoteMaterialCandidate,
    materials_dir: Path,
    scene_index: int,
    shot_index: int,
    ordinal: int,
    timeout_seconds: int = 45,
) -> Path | None:
    suffix = _remote_material_suffix(candidate.url, material_type=candidate.material_type)
    destination_path = materials_dir / f"scene-{scene_index:02d}-shot-{shot_index:02d}-{candidate.provider}-{ordinal:02d}{suffix}"
    if destination_path.exists() and destination_path.stat().st_size > 0:
        return destination_path

    response = session.get(
        candidate.url,
        timeout=(15, timeout_seconds),
        stream=True,
        headers={"User-Agent": "TradingAgents/0.2.3"},
    )
    response.raise_for_status()

    with destination_path.open("wb") as handle:
        for chunk in response.iter_content(chunk_size=1024 * 256):
            if chunk:
                handle.write(chunk)

    if destination_path.stat().st_size <= 0:
        destination_path.unlink(missing_ok=True)
        return None
    return destination_path


def _resolve_download_materials_dir(package_dir: str | Path, materials_dir: str | Path | None) -> Path:
    if materials_dir is not None:
        resolved = Path(materials_dir).expanduser().resolve()
    else:
        resolved = resolve_package_paths(package_dir).materials_dir
    resolved.mkdir(parents=True, exist_ok=True)
    return resolved


def _validate_provider_keys(providers: tuple[str, ...]) -> None:
    missing = [provider for provider in providers if _provider_requires_api_key(provider) and not _provider_api_keys(provider)]
    if missing:
        joined = ", ".join(missing)
        raise RuntimeError(
            f"remote material fetch requested but API keys are missing for: {joined}. "
            "Set TRADINGAGENTS_VIDEO_PEXELS_API_KEY / TRADINGAGENTS_VIDEO_PIXABAY_API_KEY or the provider-specific fallback env vars."
        )


def _provider_requires_api_key(provider: str) -> bool:
    return provider in _PROVIDER_ENV_VARS


def _http_error_status_code(exc: requests.HTTPError) -> int | None:
    status_code = getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(status_code, int):
        return status_code
    match = re.search(r"\b([1-5]\d{2})\b", str(exc))
    if match:
        return int(match.group(1))
    return None


def _provider_api_keys(provider: str) -> tuple[str, ...]:
    if provider not in _PROVIDER_ENV_VARS:
        return ()
    values: list[str] = []
    for env_name in _PROVIDER_ENV_VARS[provider]:
        raw_value = os.getenv(env_name, "").strip()
        if not raw_value:
            continue
        values.extend(part.strip() for part in re.split(r"[\n,;]+", raw_value) if part.strip())
    return tuple(dict.fromkeys(values))


def _next_provider_api_key(provider: str) -> str:
    keys = _provider_api_keys(provider)
    if not keys:
        raise RuntimeError(f"missing API key for remote material provider: {provider}")
    with _API_KEY_LOCK:
        index = _API_KEY_INDEX[provider] % len(keys)
        _API_KEY_INDEX[provider] += 1
    return keys[index]


def _search_pexels_videos(*, session: requests.Session, query: str, timeout_seconds: int) -> list[RemoteMaterialCandidate]:
    response = session.get(
        f"https://api.pexels.com/videos/search?{urlencode({'query': query, 'per_page': 8, 'orientation': 'landscape'})}",
        headers={
            "Authorization": _next_provider_api_key("pexels"),
            "User-Agent": "TradingAgents/0.2.3",
        },
        timeout=(15, timeout_seconds),
    )
    response.raise_for_status()
    payload = response.json()
    candidates: list[RemoteMaterialCandidate] = []
    for item in payload.get("videos", []):
        video_files = [entry for entry in item.get("video_files", []) if entry.get("link")]
        if not video_files:
            continue
        best = max(video_files, key=lambda entry: (int(entry.get("width") or 0), int(entry.get("height") or 0)))
        candidates.append(
            RemoteMaterialCandidate(
                provider="pexels",
                query=query,
                url=str(best["link"]),
                page_url=str(item.get("url") or "").strip() or None,
                duration_seconds=float(item.get("duration") or 0) or None,
                width=int(best.get("width") or 0) or None,
                height=int(best.get("height") or 0) or None,
            )
        )
    return candidates


def _search_pixabay_videos(*, session: requests.Session, query: str, timeout_seconds: int) -> list[RemoteMaterialCandidate]:
    response = session.get(
        f"https://pixabay.com/api/videos/?{urlencode({'q': query, 'per_page': 8, 'key': _next_provider_api_key('pixabay')})}",
        headers={"User-Agent": "TradingAgents/0.2.3"},
        timeout=(15, timeout_seconds),
    )
    response.raise_for_status()
    payload = response.json()
    candidates: list[RemoteMaterialCandidate] = []
    for item in payload.get("hits", []):
        variants = [entry for entry in item.get("videos", {}).values() if entry.get("url")]
        if not variants:
            continue
        best = max(variants, key=lambda entry: (int(entry.get("width") or 0), int(entry.get("height") or 0)))
        candidates.append(
            RemoteMaterialCandidate(
                provider="pixabay",
                query=query,
                url=str(best["url"]),
                page_url=str(item.get("pageURL") or "").strip() or None,
                duration_seconds=float(item.get("duration") or 0) or None,
                width=int(best.get("width") or 0) or None,
                height=int(best.get("height") or 0) or None,
            )
        )
    return candidates


def _search_wikimedia_commons_media(*, session: requests.Session, query: str, timeout_seconds: int) -> list[RemoteMaterialCandidate]:
    response = session.get(
        "https://commons.wikimedia.org/w/api.php",
        params={
            "action": "query",
            "format": "json",
            "generator": "search",
            "gsrsearch": query,
            "gsrnamespace": 6,
            "gsrwhat": "text",
            "gsrlimit": 8,
            "prop": "imageinfo",
            "iiprop": "url|mime|size",
            "iiurlwidth": 960,
        },
        headers={"User-Agent": "TradingAgents/0.2.3"},
        timeout=(15, timeout_seconds),
    )
    response.raise_for_status()
    payload = response.json()
    pages = payload.get("query", {}).get("pages", {})

    candidates: list[RemoteMaterialCandidate] = []
    ordered_pages = sorted(
        pages.values(),
        key=lambda item: int(item.get("index") or 10**9),
    )
    for item in ordered_pages:
        title = str(item.get("title") or "").strip()
        imageinfo = item.get("imageinfo") or []
        if not imageinfo:
            continue
        info = imageinfo[0]
        media_url = str(info.get("url") or "").strip()
        if not media_url:
            continue

        material_type = _wikimedia_material_type(
            title=title,
            media_url=media_url,
            mime=str(info.get("mime") or ""),
        )
        if material_type is None:
            continue

        preferred_url = media_url
        if material_type == "image":
            thumb_url = str(info.get("thumburl") or "").strip()
            if thumb_url:
                preferred_url = thumb_url

        candidates.append(
            RemoteMaterialCandidate(
                provider="wikimedia",
                query=query,
                url=preferred_url,
                material_type=material_type,
                page_url=str(info.get("descriptionurl") or "").strip() or None,
                width=int(info.get("width") or 0) or None,
                height=int(info.get("height") or 0) or None,
            )
        )
    return candidates


def _iter_scene_shots(scene: dict) -> list[dict]:
    raw_shots = scene.get("shots")
    if isinstance(raw_shots, list) and raw_shots:
        return raw_shots
    return [{"shot_index": 1, "label": scene.get("title", "Scene"), "focus_targets": list(scene.get("focus_targets") or [])}]


def _query_tokens(*, manifest: dict, scene: dict, shot: dict) -> list[str]:
    values = [manifest.get("ticker"), scene.get("title"), shot.get("label"), *(scene.get("focus_targets") or []), *(shot.get("focus_targets") or [])]
    tokens: list[str] = []
    for value in values:
        for token in _TOKEN_RE.findall(str(value or "")):
            normalized = token.lower()
            if normalized not in tokens:
                tokens.append(normalized)
    return tokens


def _wikimedia_material_type(*, title: str, media_url: str, mime: str) -> str | None:
    normalized_mime = mime.strip().lower()
    if normalized_mime.startswith("video/"):
        return "video"
    if normalized_mime.startswith("image/"):
        if resolve_material_type(media_url) == "image" or resolve_material_type(title.replace("File:", "")) == "image":
            return "image"
        return None

    resolved = resolve_material_type(media_url) or resolve_material_type(title.replace("File:", ""))
    return resolved


def _remote_material_suffix(url: str, *, material_type: str) -> str:
    path = urlparse(url).path
    suffix = Path(path).suffix.lower()
    if resolve_material_type(path) is not None:
        return suffix
    if material_type == "image":
        return ".jpg"
    return ".mp4"