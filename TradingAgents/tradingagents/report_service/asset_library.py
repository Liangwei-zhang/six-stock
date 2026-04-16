from __future__ import annotations

from datetime import datetime, timezone
from html import escape
import json
import mimetypes
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote

from fastapi.responses import FileResponse

from tradingagents.contracts.report_bundle import (
    ANALYSIS_RESULT_FILENAME,
    REPORT_BUNDLE_KIND,
    REPORT_BUNDLE_MANIFEST_FILENAME,
    REPORT_HTML_FILENAME,
    REPORT_MARKDOWN_FILENAME,
    REPORT_REFINED_HTML_FILENAME,
    REPORT_REFINED_MARKDOWN_FILENAME,
    REPORT_ZH_HTML_FILENAME,
    REPORT_ZH_MARKDOWN_FILENAME,
    load_report_bundle_manifest,
)

from .config import ServiceSettings
from .errors import ServiceError
from .execution_trace import build_job_trace_uri
from .video_studio import discover_video_packages, load_video_studio_package

_REPORT_HEADER_PREFIXES = {
    "requestId": ("- Request ID:",),
    "ticker": ("- Ticker:", "- 股票代码:"),
    "analysisDate": ("- Analysis Date:", "- 分析日期:"),
}

_REPORT_DOCUMENT_LABELS = {
    "refinedReportHtml": "英文精炼 HTML",
    "refinedReportMarkdown": "英文精炼 Markdown",
    "reportHtml": "英文 HTML",
    "reportMarkdown": "英文 Markdown",
    "translatedHtml": "中文精炼 HTML",
    "translatedMarkdown": "中文精炼 Markdown",
}

_KNOWN_REPORT_DOCUMENTS = [
    ("refinedReportHtml", REPORT_REFINED_HTML_FILENAME, "英文精炼 HTML", "en"),
    ("refinedReportMarkdown", REPORT_REFINED_MARKDOWN_FILENAME, "英文精炼 Markdown", "en"),
    ("reportHtml", REPORT_HTML_FILENAME, "英文 HTML", "en"),
    ("reportMarkdown", REPORT_MARKDOWN_FILENAME, "英文 Markdown", "en"),
    ("translatedHtml", REPORT_ZH_HTML_FILENAME, "中文精炼 HTML", "zh-CN"),
    ("translatedMarkdown", REPORT_ZH_MARKDOWN_FILENAME, "中文精炼 Markdown", "zh-CN"),
]

_KNOWN_VIDEO_RESOURCE_LABELS = [
    ("reportHtmlRelativePath", "报告快照"),
    ("outputVideoRelativePath", "最终视频"),
    ("captionsRelativePath", "字幕文件"),
    ("materialIndexRelativePath", "素材索引"),
    ("remoteMaterialsRelativePath", "远端素材记录"),
    ("shotOverridesRelativePath", "镜头覆盖"),
    ("scene-manifest.json", "分镜清单"),
    ("production-plan.md", "制作计划"),
    ("storyboard-zh.md", "中文分镜脚本"),
    ("narration-zh.md", "中文旁白稿"),
    ("youtube-metadata.md", "YouTube 元数据"),
]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _resolve_reports_root(settings: ServiceSettings) -> Path:
    candidate = Path(settings.report_artifacts_dir).expanduser()
    if not candidate.is_absolute():
        candidate = (Path.cwd() / candidate).resolve()
    return candidate.resolve()


def _format_timestamp_label(timestamp_value: float | None) -> str:
    if not timestamp_value:
        return "未知"
    return datetime.fromtimestamp(timestamp_value).strftime("%Y-%m-%d %H:%M")


def _parse_iso_timestamp(value: object) -> float | None:
    if not isinstance(value, str) or not value.strip():
        return None
    normalized = value.strip().replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(normalized).timestamp()
    except ValueError:
        return None


def _format_size_label(size_bytes: int) -> str:
    if size_bytes < 1024:
        return f"{size_bytes} B"
    if size_bytes < 1024 * 1024:
        return f"{size_bytes / 1024:.1f} KB"
    return f"{size_bytes / (1024 * 1024):.1f} MB"


def _is_within(candidate: Path, parent: Path) -> bool:
    try:
        candidate.relative_to(parent)
        return True
    except ValueError:
        return False


def _build_bundle_file_url(bundle_id: str, relative_path: str) -> str:
    return (
        f"/library/api/report-bundles/{quote(bundle_id, safe='')}"
        f"/file?path={quote(relative_path, safe='')}"
    )


def _build_video_media_url(package_dir: str, relative_path: str) -> str:
    return (
        f"/studio/video/api/media?package_dir={quote(package_dir, safe='')}"
        f"&relative_path={quote(relative_path, safe='')}"
    )


def _extract_report_header_metadata(report_path: Path) -> dict[str, str]:
    metadata: dict[str, str] = {}
    try:
        with report_path.open("r", encoding="utf-8") as handle:
            for _ in range(18):
                line = handle.readline()
                if not line:
                    break
                stripped = line.strip()
                if stripped.startswith("# ") and "title" not in metadata:
                    metadata["title"] = stripped[2:].strip()
                for field_name, prefixes in _REPORT_HEADER_PREFIXES.items():
                    if field_name in metadata:
                        continue
                    for prefix in prefixes:
                        if stripped.startswith(prefix):
                            metadata[field_name] = stripped.removeprefix(prefix).strip()
                            break
    except OSError:
        return metadata
    return metadata


def _bundle_document_entries(
    bundle_dir: Path,
    bundle_id: str,
    manifest: dict[str, object] | None,
) -> list[dict[str, object]]:
    documents_payload = manifest.get("documents") if isinstance(manifest, dict) else None
    items: list[dict[str, object]] = []
    seen_paths: set[str] = set()

    if isinstance(documents_payload, dict):
        known_keys = {item[0] for item in _KNOWN_REPORT_DOCUMENTS}
        ordered_keys = [key for key, *_ in _KNOWN_REPORT_DOCUMENTS] + [
            key for key in documents_payload.keys() if key not in known_keys
        ]
        for key in ordered_keys:
            value = documents_payload.get(key)
            if not isinstance(value, dict):
                continue
            relative_path = str(value.get("path") or "").strip()
            if not relative_path or relative_path in seen_paths:
                continue
            candidate = (bundle_dir / relative_path).resolve()
            if not candidate.is_file() or not _is_within(candidate, bundle_dir):
                continue
            seen_paths.add(relative_path)
            items.append(
                {
                    "key": key,
                    "label": _REPORT_DOCUMENT_LABELS.get(key, relative_path),
                    "relativePath": relative_path,
                    "language": value.get("language"),
                    "url": _build_bundle_file_url(bundle_id, relative_path),
                }
            )

    for key, relative_path, label, language in _KNOWN_REPORT_DOCUMENTS:
        if relative_path in seen_paths:
            continue
        candidate = (bundle_dir / relative_path).resolve()
        if not candidate.is_file() or not _is_within(candidate, bundle_dir):
            continue
        seen_paths.add(relative_path)
        items.append(
            {
                "key": key,
                "label": label,
                "relativePath": relative_path,
                "language": language,
                "url": _build_bundle_file_url(bundle_id, relative_path),
            }
        )

    return items


def _bundle_artifact_entries(
    bundle_dir: Path,
    bundle_id: str,
    manifest: dict[str, object] | None,
) -> list[dict[str, object]]:
    items: list[dict[str, object]] = []
    artifacts_payload = manifest.get("artifacts") if isinstance(manifest, dict) else None
    seen_paths: set[str] = set()

    if isinstance(artifacts_payload, dict):
        for key, value in artifacts_payload.items():
            if not isinstance(value, dict):
                continue
            relative_path = str(value.get("path") or "").strip()
            if not relative_path or relative_path in seen_paths:
                continue
            candidate = (bundle_dir / relative_path).resolve()
            if not candidate.is_file() or not _is_within(candidate, bundle_dir):
                continue
            seen_paths.add(relative_path)
            items.append(
                {
                    "key": key,
                    "label": "分析结果 JSON" if key == "analysisResult" else relative_path,
                    "relativePath": relative_path,
                    "url": _build_bundle_file_url(bundle_id, relative_path),
                }
            )

    analysis_result_path = (bundle_dir / ANALYSIS_RESULT_FILENAME).resolve()
    if (
        ANALYSIS_RESULT_FILENAME not in seen_paths
        and analysis_result_path.is_file()
        and _is_within(analysis_result_path, bundle_dir)
    ):
        items.append(
            {
                "key": "analysisResult",
                "label": "分析结果 JSON",
                "relativePath": ANALYSIS_RESULT_FILENAME,
                "url": _build_bundle_file_url(bundle_id, ANALYSIS_RESULT_FILENAME),
            }
        )

    manifest_path = (bundle_dir / REPORT_BUNDLE_MANIFEST_FILENAME).resolve()
    if manifest_path.is_file() and _is_within(manifest_path, bundle_dir):
        items.append(
            {
                "key": "manifest",
                "label": "Bundle Manifest",
                "relativePath": REPORT_BUNDLE_MANIFEST_FILENAME,
                "url": _build_bundle_file_url(bundle_id, REPORT_BUNDLE_MANIFEST_FILENAME),
            }
        )

    return items


def _discover_report_entries(base_dir: Path) -> list[dict[str, object]]:
    jobs_dir = base_dir / "jobs"
    if not jobs_dir.is_dir():
        return []

    items: list[dict[str, object]] = []
    for bundle_dir in sorted(jobs_dir.iterdir()):
        if not bundle_dir.is_dir():
            continue
        report_path = (bundle_dir / REPORT_REFINED_MARKDOWN_FILENAME).resolve()
        if not report_path.is_file():
            report_path = (bundle_dir / REPORT_MARKDOWN_FILENAME).resolve()
        manifest_path = (bundle_dir / REPORT_BUNDLE_MANIFEST_FILENAME).resolve()
        if not report_path.is_file() and not manifest_path.is_file():
            continue

        manifest: dict[str, object] | None = None
        if manifest_path.is_file():
            try:
                loaded_manifest = load_report_bundle_manifest(bundle_dir)
            except (FileNotFoundError, OSError, ValueError, json.JSONDecodeError):
                loaded_manifest = None
            if isinstance(loaded_manifest, dict):
                kind = str(loaded_manifest.get("kind") or "").strip()
                manifest = loaded_manifest if not kind or kind == REPORT_BUNDLE_KIND else None

        header_metadata = _extract_report_header_metadata(report_path) if report_path.is_file() else {}
        bundle_id = bundle_dir.name
        request_id = (
            str((manifest or {}).get("requestId") or "").strip()
            or header_metadata.get("requestId")
            or None
        )
        ticker = (
            str((manifest or {}).get("ticker") or "").strip()
            or header_metadata.get("ticker")
            or None
        )
        analysis_date = (
            str((manifest or {}).get("analysisDate") or "").strip()
            or header_metadata.get("analysisDate")
            or None
        )
        status = str((manifest or {}).get("status") or "").strip() or None
        final_action = str((manifest or {}).get("finalAction") or "").strip() or None
        output_language = str((manifest or {}).get("outputLanguage") or "").strip() or None
        generated_at_timestamp = _parse_iso_timestamp((manifest or {}).get("generatedAt"))

        candidate_paths = [
            path
            for path in (
                report_path,
                (bundle_dir / REPORT_REFINED_HTML_FILENAME).resolve(),
                (bundle_dir / REPORT_HTML_FILENAME).resolve(),
                (bundle_dir / REPORT_ZH_MARKDOWN_FILENAME).resolve(),
                (bundle_dir / REPORT_ZH_HTML_FILENAME).resolve(),
                manifest_path,
                (bundle_dir / ANALYSIS_RESULT_FILENAME).resolve(),
            )
            if path.is_file() and _is_within(path, bundle_dir)
        ]
        updated_at = generated_at_timestamp or max(
            (path.stat().st_mtime for path in candidate_paths),
            default=bundle_dir.stat().st_mtime,
        )

        documents = _bundle_document_entries(bundle_dir, bundle_id, manifest)
        artifacts = _bundle_artifact_entries(bundle_dir, bundle_id, manifest)
        primary_document = next(
            (
                item
                for item in documents
                if item["relativePath"] in {
                    REPORT_REFINED_HTML_FILENAME,
                    REPORT_ZH_HTML_FILENAME,
                    REPORT_HTML_FILENAME,
                }
            ),
            documents[0] if documents else None,
        )

        items.append(
            {
                "bundleId": bundle_id,
                "jobId": str((manifest or {}).get("jobId") or "").strip() or bundle_id,
                "requestId": request_id,
                "ticker": ticker,
                "title": header_metadata.get("title") or (f"{ticker} Research Report" if ticker else bundle_id),
                "analysisDate": analysis_date,
                "status": status,
                "finalAction": final_action,
                "outputLanguage": output_language,
                "updatedAt": updated_at,
                "updatedAtLabel": _format_timestamp_label(updated_at),
                "documents": documents,
                "artifacts": artifacts,
                "primaryUrl": primary_document["url"] if primary_document is not None else None,
                "traceUrl": build_job_trace_uri(request_id) if request_id else None,
                "reportUrl": str((manifest or {}).get("reportUri") or "").strip() or None,
            }
        )

    items.sort(key=lambda item: float(item.get("updatedAt") or 0.0), reverse=True)
    return items


def _discover_trace_entries(base_dir: Path) -> list[dict[str, object]]:
    requests_dir = base_dir / "requests"
    if not requests_dir.is_dir():
        return []

    items: list[dict[str, object]] = []
    for request_dir in sorted(requests_dir.iterdir()):
        if not request_dir.is_dir():
            continue
        trace_path = (request_dir / "trace.jsonl").resolve()
        if not trace_path.is_file() or not _is_within(trace_path, request_dir):
            continue
        request_id = unquote(request_dir.name)
        updated_at = trace_path.stat().st_mtime
        size_bytes = trace_path.stat().st_size
        items.append(
            {
                "requestId": request_id,
                "url": build_job_trace_uri(request_id),
                "updatedAt": updated_at,
                "updatedAtLabel": _format_timestamp_label(updated_at),
                "sizeBytes": size_bytes,
                "sizeLabel": _format_size_label(size_bytes),
            }
        )

    items.sort(key=lambda item: float(item.get("updatedAt") or 0.0), reverse=True)
    return items


def _package_resource_entries(package_dir: Path, package_payload: dict[str, object]) -> list[dict[str, str]]:
    resources: list[dict[str, str]] = []
    seen_relative_paths: set[str] = set()
    resolved_package_dir = package_dir.resolve()

    for key_or_path, label in _KNOWN_VIDEO_RESOURCE_LABELS:
        relative_path = (
            str(package_payload.get(key_or_path) or "").strip()
            if key_or_path.endswith("RelativePath")
            else key_or_path
        )
        if not relative_path or relative_path in seen_relative_paths:
            continue
        candidate = (resolved_package_dir / relative_path).resolve()
        if not candidate.is_file() or not _is_within(candidate, resolved_package_dir):
            continue
        seen_relative_paths.add(relative_path)
        resources.append(
            {
                "label": label,
                "relativePath": relative_path,
                "url": _build_video_media_url(str(resolved_package_dir), relative_path),
            }
        )

    return resources


def _package_asset_preview_entries(
    package_dir: Path,
    package_payload: dict[str, object],
    *,
    preview_limit: int,
) -> list[dict[str, object]]:
    preview_items: list[dict[str, object]] = []
    assets = package_payload.get("assets")
    if not isinstance(assets, list):
        return preview_items

    resolved_package_dir = package_dir.resolve()
    for asset in assets[: max(preview_limit, 0)]:
        if not isinstance(asset, dict):
            continue
        relative_path = str(asset.get("relativePath") or "").strip()
        if not relative_path:
            continue
        candidate = (resolved_package_dir / relative_path).resolve()
        if not candidate.is_file() or not _is_within(candidate, resolved_package_dir):
            continue
        preview_items.append(
            {
                "name": str(asset.get("name") or candidate.name),
                "relativePath": relative_path,
                "materialType": str(asset.get("materialType") or "asset"),
                "selectionCount": int(asset.get("selectionCount") or 0),
                "url": _build_video_media_url(str(resolved_package_dir), relative_path),
            }
        )
    return preview_items


def _discover_video_entries(
    settings: ServiceSettings,
    *,
    preview_limit: int,
    discovery_limit: int,
) -> list[dict[str, object]]:
    try:
        discovery_payload = discover_video_packages(settings, limit=max(discovery_limit, 1))
    except Exception:
        return []

    discovered_items = discovery_payload.get("items") if isinstance(discovery_payload, dict) else None
    if not isinstance(discovered_items, list):
        return []

    items: list[dict[str, object]] = []
    for item in discovered_items:
        if not isinstance(item, dict):
            continue
        package_dir_value = str(item.get("packageDir") or "").strip()
        if not package_dir_value:
            continue
        try:
            package_payload = load_video_studio_package(settings, package_dir_value)
        except Exception:
            continue
        package_dir = Path(package_payload.get("packageDir") or package_dir_value).expanduser().resolve()
        updated_at = float(item.get("updatedAt") or package_dir.stat().st_mtime)
        stats = package_payload.get("stats") if isinstance(package_payload.get("stats"), dict) else {}
        asset_count = int(stats.get("materialAssetCount") or 0)
        asset_preview = _package_asset_preview_entries(
            package_dir,
            package_payload,
            preview_limit=preview_limit,
        )
        items.append(
            {
                "packageDir": str(package_dir),
                "label": str(item.get("label") or package_payload.get("reportTitle") or package_dir.name),
                "reportTitle": str(package_payload.get("reportTitle") or package_dir.name),
                "ticker": str(package_payload.get("ticker") or "").strip() or None,
                "requestId": str(package_payload.get("requestId") or "").strip() or None,
                "updatedAt": updated_at,
                "updatedAtLabel": _format_timestamp_label(updated_at),
                "resources": _package_resource_entries(package_dir, package_payload),
                "assetsPreview": asset_preview,
                "assetsPreviewMoreCount": max(asset_count - len(asset_preview), 0),
                "stats": {
                    "sceneCount": int(stats.get("sceneCount") or 0),
                    "shotCount": int(stats.get("shotCount") or 0),
                    "materialAssetCount": asset_count,
                    "manualSelectionCount": int(stats.get("manualSelectionCount") or 0),
                    "remoteDownloadedCount": int(stats.get("remoteDownloadedCount") or 0),
                    "finalVideoExists": bool(stats.get("finalVideoExists") or False),
                },
            }
        )

    items.sort(key=lambda item: float(item.get("updatedAt") or 0.0), reverse=True)
    return items


def _group_key(request_id: str | None, fallback_key: str) -> str:
    return request_id or fallback_key


def _ensure_group(groups: dict[str, dict[str, object]], *, key: str, request_id: str | None) -> dict[str, object]:
    existing = groups.get(key)
    if existing is not None:
        return existing

    group = {
        "id": key,
        "requestId": request_id,
        "ticker": None,
        "title": None,
        "analysisDate": None,
        "status": None,
        "finalAction": None,
        "updatedAt": 0.0,
        "updatedAtLabel": "未知",
        "report": None,
        "trace": None,
        "videoPackages": [],
        "kind": "trace-only",
        "isOrphan": request_id is None,
        "counts": {
            "videoPackageCount": 0,
            "materialAssetCount": 0,
        },
    }
    groups[key] = group
    return group


def _prefer_group_value(group: dict[str, object], field_name: str, value: object) -> None:
    if group.get(field_name):
        return
    if isinstance(value, str) and value.strip():
        group[field_name] = value.strip()


def _finalize_group(group: dict[str, object]) -> None:
    video_packages = list(group.get("videoPackages") or [])
    video_packages.sort(key=lambda item: float(item.get("updatedAt") or 0.0), reverse=True)
    group["videoPackages"] = video_packages

    report = group.get("report")
    trace = group.get("trace")
    has_report = isinstance(report, dict)
    has_video = bool(video_packages)
    if has_report and has_video:
        kind = "full"
    elif has_report:
        kind = "report-only"
    elif has_video:
        kind = "video-only"
    else:
        kind = "trace-only"
    group["kind"] = kind
    group["isOrphan"] = group.get("requestId") in {None, ""}
    group["title"] = (
        str(group.get("title") or "").strip()
        or str(group.get("ticker") or "").strip()
        or str(group.get("requestId") or "").strip()
        or str(group.get("id") or "").strip()
    )
    updated_at = float(group.get("updatedAt") or 0.0)
    group["updatedAtLabel"] = _format_timestamp_label(updated_at)
    group["counts"] = {
        "videoPackageCount": len(video_packages),
        "materialAssetCount": sum(
            int(((package.get("stats") or {}).get("materialAssetCount") or 0))
            for package in video_packages
            if isinstance(package, dict)
        ),
    }


def build_asset_library_payload(
    settings: ServiceSettings,
    *,
    package_preview_limit: int = 6,
    video_package_limit: int = 2000,
) -> dict[str, object]:
    base_dir = _resolve_reports_root(settings)
    report_entries = _discover_report_entries(base_dir)
    trace_entries = _discover_trace_entries(base_dir)
    video_entries = _discover_video_entries(
        settings,
        preview_limit=package_preview_limit,
        discovery_limit=video_package_limit,
    )

    groups: dict[str, dict[str, object]] = {}
    for report in report_entries:
        request_id = report.get("requestId") if isinstance(report.get("requestId"), str) else None
        key = _group_key(request_id, f"report:{report['bundleId']}")
        group = _ensure_group(groups, key=key, request_id=request_id)
        group["report"] = report
        group["updatedAt"] = max(float(group.get("updatedAt") or 0.0), float(report.get("updatedAt") or 0.0))
        _prefer_group_value(group, "ticker", report.get("ticker"))
        _prefer_group_value(group, "title", report.get("title"))
        _prefer_group_value(group, "analysisDate", report.get("analysisDate"))
        _prefer_group_value(group, "status", report.get("status"))
        _prefer_group_value(group, "finalAction", report.get("finalAction"))

    for trace in trace_entries:
        request_id = trace["requestId"]
        group = _ensure_group(groups, key=_group_key(request_id, f"trace:{request_id}"), request_id=request_id)
        group["trace"] = trace
        group["updatedAt"] = max(float(group.get("updatedAt") or 0.0), float(trace.get("updatedAt") or 0.0))

    for package in video_entries:
        request_id = package.get("requestId") if isinstance(package.get("requestId"), str) else None
        key = _group_key(request_id, f"package:{package['packageDir']}")
        group = _ensure_group(groups, key=key, request_id=request_id)
        group["videoPackages"].append(package)
        group["updatedAt"] = max(float(group.get("updatedAt") or 0.0), float(package.get("updatedAt") or 0.0))
        _prefer_group_value(group, "ticker", package.get("ticker"))
        _prefer_group_value(group, "title", package.get("reportTitle"))

    items = list(groups.values())
    for item in items:
        _finalize_group(item)
    items.sort(
        key=lambda item: (
            float(item.get("updatedAt") or 0.0),
            str(item.get("requestId") or item.get("id") or ""),
        ),
        reverse=True,
    )

    summary = {
        "itemsTotal": len(items),
        "reportsTotal": len(report_entries),
        "videoPackagesTotal": len(video_entries),
        "tracesTotal": len(trace_entries),
        "materialAssetsTotal": sum(
            int(((package.get("stats") or {}).get("materialAssetCount") or 0))
            for package in video_entries
            if isinstance(package, dict)
        ),
        "withVideoCount": sum(1 for item in items if int(((item.get("counts") or {}).get("videoPackageCount") or 0)) > 0),
        "reportOnlyCount": sum(1 for item in items if item.get("kind") == "report-only"),
        "traceOnlyCount": sum(1 for item in items if item.get("kind") == "trace-only"),
        "orphanCount": sum(1 for item in items if bool(item.get("isOrphan"))),
    }

    return {
        "generatedAt": _utc_now_iso(),
        "reportsRoot": str(base_dir),
        "summary": summary,
        "items": items,
    }


def render_asset_library_page(settings: ServiceSettings) -> str:
    initial_state = json.dumps(
        {
            "title": settings.title,
            "version": settings.version,
        },
        separators=(",", ":"),
    )
    page = """<!doctype html>
<html lang="zh-CN">
    <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>TradingAgents 资料库</title>
        <style>
            :root {
                color-scheme: light;
                --bg: #f3efe7;
                --bg-deep: #dfe6db;
                --panel: rgba(255, 251, 245, 0.9);
                --panel-strong: #fffaf2;
                --ink: #172533;
                --muted: #5b6974;
                --line: rgba(23, 37, 51, 0.12);
                --accent: #b4552d;
                --accent-deep: #8a3d1b;
                --accent-soft: rgba(180, 85, 45, 0.12);
                --ok: #2b7750;
                --warn: #b57819;
                --danger: #ae4037;
                --shadow: 0 24px 60px rgba(63, 52, 35, 0.14);
                --radius-xl: 30px;
                --radius-lg: 22px;
                --radius-md: 16px;
                --radius-sm: 12px;
            }
            * { box-sizing: border-box; }
            body {
                margin: 0;
                min-height: 100vh;
                color: var(--ink);
                font-family: "Avenir Next", "Trebuchet MS", "Segoe UI", sans-serif;
                background:
                    radial-gradient(circle at top left, rgba(180, 85, 45, 0.18), transparent 28%),
                    radial-gradient(circle at 85% 10%, rgba(43, 119, 80, 0.14), transparent 18%),
                    linear-gradient(160deg, #faf5ed 0%, var(--bg) 52%, var(--bg-deep) 100%);
            }
            body::before {
                content: "";
                position: fixed;
                inset: 0;
                pointer-events: none;
                opacity: 0.22;
                background-image:
                    linear-gradient(rgba(255, 255, 255, 0.12) 1px, transparent 1px),
                    linear-gradient(90deg, rgba(255, 255, 255, 0.12) 1px, transparent 1px);
                background-size: 34px 34px;
            }
            main {
                position: relative;
                z-index: 1;
                width: min(1500px, calc(100vw - 28px));
                margin: 0 auto;
                padding: 22px 0 40px;
            }
            .hero,
            .panel,
            .group-card,
            .stack-card,
            .package-card,
            .resource-card,
            .asset-chip {
                border: 1px solid var(--line);
                background: var(--panel);
                backdrop-filter: blur(12px);
                box-shadow: var(--shadow);
            }
            .hero,
            .panel,
            .group-card,
            .stack-card,
            .package-card,
            .resource-card {
                border-radius: var(--radius-lg);
            }
            .hero {
                display: grid;
                gap: 18px;
                padding: 26px;
            }
            .hero-top {
                display: flex;
                justify-content: space-between;
                gap: 18px;
                align-items: flex-start;
            }
            .hero-copy { display: grid; gap: 10px; max-width: 70rem; }
            .eyebrow {
                margin: 0;
                font: 700 12px/1.2 "Trebuchet MS", "Segoe UI", sans-serif;
                letter-spacing: 0.18em;
                text-transform: uppercase;
                color: var(--accent-deep);
            }
            h1 {
                margin: 0;
                font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
                font-size: clamp(2.2rem, 4.6vw, 4.4rem);
                line-height: 0.92;
            }
            .subtitle {
                margin: 0;
                color: var(--muted);
                line-height: 1.7;
                font-size: 1.04rem;
            }
            .hero-actions,
            .toolbar,
            .summary-grid,
            .meta-row,
            .resource-grid,
            .asset-list,
            .package-actions,
            .status-row {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }
            a,
            button,
            input,
            select {
                font: inherit;
            }
            a.button,
            button {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-height: 40px;
                padding: 10px 14px;
                border-radius: 999px;
                border: 0;
                text-decoration: none;
                cursor: pointer;
                transition: transform 120ms ease, background 120ms ease;
            }
            a.button:hover,
            button:hover {
                transform: translateY(-1px);
            }
            .button-primary {
                background: var(--accent);
                color: #fffaf5;
            }
            .button-primary:hover {
                background: var(--accent-deep);
            }
            .button-ghost {
                background: rgba(255, 255, 255, 0.78);
                color: var(--ink);
                border: 1px solid var(--line);
            }
            .button-soft {
                background: var(--accent-soft);
                color: var(--accent-deep);
                border: 1px solid rgba(180, 85, 45, 0.18);
            }
            .status-pill,
            .badge {
                display: inline-flex;
                align-items: center;
                min-height: 34px;
                padding: 7px 12px;
                border-radius: 999px;
                border: 1px solid transparent;
                background: rgba(255, 255, 255, 0.82);
                font: 700 12px/1.2 "Trebuchet MS", "Segoe UI", sans-serif;
            }
            .badge-neutral { color: var(--ink); border-color: var(--line); }
            .badge-ok { color: var(--ok); background: rgba(43, 119, 80, 0.12); border-color: rgba(43, 119, 80, 0.18); }
            .badge-warn { color: var(--warn); background: rgba(181, 120, 25, 0.12); border-color: rgba(181, 120, 25, 0.18); }
            .badge-danger { color: var(--danger); background: rgba(174, 64, 55, 0.12); border-color: rgba(174, 64, 55, 0.18); }
            .panel {
                margin-top: 18px;
                padding: 18px;
            }
            .panel-header {
                display: flex;
                justify-content: space-between;
                gap: 12px;
                align-items: flex-start;
                margin-bottom: 14px;
            }
            .panel-title {
                margin: 0;
                font-size: 1.05rem;
            }
            .panel-note {
                margin: 6px 0 0;
                color: var(--muted);
                line-height: 1.6;
            }
            .summary-grid {
                display: grid;
                grid-template-columns: repeat(6, minmax(0, 1fr));
                gap: 12px;
            }
            .stack-card {
                padding: 14px;
                display: grid;
                gap: 8px;
                background: var(--panel-strong);
            }
            .stack-label {
                color: var(--muted);
                font-size: 0.8rem;
                letter-spacing: 0.08em;
                text-transform: uppercase;
            }
            .stack-value {
                font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
                font-size: 1.7rem;
                line-height: 1;
            }
            .stack-note {
                color: var(--muted);
                font-size: 0.9rem;
            }
            .filter-grid {
                display: grid;
                grid-template-columns: minmax(0, 1.4fr) minmax(220px, 0.44fr) auto;
                gap: 12px;
            }
            label {
                display: grid;
                gap: 8px;
                color: var(--muted);
                font-size: 0.92rem;
            }
            input,
            select {
                width: 100%;
                border-radius: 16px;
                border: 1px solid var(--line);
                background: rgba(255, 255, 255, 0.88);
                padding: 12px 14px;
                color: var(--ink);
            }
            input:focus,
            select:focus {
                outline: 2px solid rgba(180, 85, 45, 0.18);
                outline-offset: 2px;
            }
            #group-list {
                display: grid;
                gap: 18px;
            }
            .group-card {
                padding: 20px;
                display: grid;
                gap: 18px;
            }
            .group-head {
                display: flex;
                justify-content: space-between;
                gap: 16px;
                align-items: flex-start;
            }
            .group-title-wrap {
                display: grid;
                gap: 10px;
            }
            .group-title {
                margin: 0;
                font-size: 1.36rem;
                font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
            }
            .group-subtitle {
                margin: 0;
                color: var(--muted);
                line-height: 1.6;
            }
            .stamp {
                color: var(--muted);
                font-size: 0.9rem;
                white-space: nowrap;
            }
            .group-sections {
                display: grid;
                grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr) minmax(280px, 0.72fr);
                gap: 14px;
            }
            .section-card {
                border: 1px solid var(--line);
                border-radius: var(--radius-md);
                background: var(--panel-strong);
                padding: 16px;
                display: grid;
                gap: 12px;
            }
            .section-title {
                margin: 0;
                font-size: 1rem;
            }
            .section-note,
            .empty-state,
            .resource-meta,
            .asset-meta,
            .package-meta {
                color: var(--muted);
                line-height: 1.55;
                font-size: 0.92rem;
            }
            .resource-grid,
            .packages-stack {
                display: grid;
                gap: 10px;
            }
            .resource-card,
            .package-card {
                padding: 12px;
                display: grid;
                gap: 8px;
                background: rgba(255, 255, 255, 0.72);
            }
            .resource-title,
            .package-title {
                font-weight: 700;
                color: var(--ink);
            }
            .package-actions {
                margin-top: 2px;
            }
            .asset-list {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
            }
            .asset-chip {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                border-radius: 999px;
                padding: 8px 10px;
                text-decoration: none;
                color: var(--ink);
                background: rgba(255, 255, 255, 0.84);
                box-shadow: none;
            }
            .asset-chip:hover {
                background: #ffffff;
            }
            .asset-type {
                color: var(--accent-deep);
                font-size: 0.8rem;
                text-transform: uppercase;
                letter-spacing: 0.06em;
            }
            .mono {
                font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
                font-size: 0.84rem;
            }
            .empty-state {
                font-style: italic;
            }
            @media (max-width: 1280px) {
                .summary-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
                .group-sections { grid-template-columns: 1fr; }
            }
            @media (max-width: 900px) {
                .hero-top,
                .panel-header,
                .group-head { flex-direction: column; }
                .filter-grid { grid-template-columns: 1fr; }
                .summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            }
            @media (max-width: 640px) {
                main {
                    width: min(100vw - 16px, 100%);
                    padding-top: 12px;
                }
                .hero,
                .panel,
                .group-card { padding: 16px; }
                .summary-grid { grid-template-columns: 1fr; }
            }
        </style>
    </head>
    <body>
        <main>
            <section class="hero">
                <div class="hero-top">
                    <div class="hero-copy">
                        <p class="eyebrow">TradingAgents Asset Library</p>
                        <h1>研报资料库</h1>
                        <p class="subtitle">
                            把每次分析产出的研报、trace、视频包和素材入口集中到一个页面里。生成结束后，直接来这里按请求、股票代码或资料类型检索即可。
                        </p>
                    </div>
                    <div class="hero-actions">
                        <a class="button button-primary" href="/admin">返回管理台</a>
                        <a class="button button-ghost" href="/studio/video">视频工作台</a>
                        <a class="button button-ghost" href="/docs">API 文档</a>
                        <button id="refresh-button" class="button-ghost" type="button">刷新索引</button>
                    </div>
                </div>
                <div class="status-row">
                    <span id="root-pill" class="status-pill badge-neutral">等待首次扫描</span>
                    <span id="refresh-pill" class="status-pill badge-neutral">尚未刷新</span>
                </div>
            </section>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">索引概览</h2>
                        <p class="panel-note">资料库会扫描当前配置的报告产物目录，并把关联的 trace 与视频包并列归档。</p>
                    </div>
                    <div class="mono" id="reports-root">__TITLE__</div>
                </div>
                <div id="summary-grid" class="summary-grid">
                    <div class="stack-card"><div class="stack-label">归档条目</div><div class="stack-value">0</div><div class="stack-note">等待扫描</div></div>
                    <div class="stack-card"><div class="stack-label">研报 Bundle</div><div class="stack-value">0</div><div class="stack-note">等待扫描</div></div>
                    <div class="stack-card"><div class="stack-label">视频包</div><div class="stack-value">0</div><div class="stack-note">等待扫描</div></div>
                    <div class="stack-card"><div class="stack-label">Trace</div><div class="stack-value">0</div><div class="stack-note">等待扫描</div></div>
                    <div class="stack-card"><div class="stack-label">素材文件</div><div class="stack-value">0</div><div class="stack-note">等待扫描</div></div>
                    <div class="stack-card"><div class="stack-label">缺 requestId</div><div class="stack-value">0</div><div class="stack-note">等待扫描</div></div>
                </div>
            </section>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">筛选与检索</h2>
                        <p class="panel-note">支持按 request id、ticker、标题和 bundle id 搜索，也可以只看含视频或只看 trace 的条目。</p>
                    </div>
                </div>
                <div class="filter-grid">
                    <label>
                        搜索
                        <input id="search-input" type="search" placeholder="例如 NVDA、req-live-smoke-1、job-library-1" />
                    </label>
                    <label>
                        分类过滤
                        <select id="kind-filter">
                            <option value="all">全部条目</option>
                            <option value="full">研报 + 视频</option>
                            <option value="report-only">只有研报</option>
                            <option value="video-only">只有视频</option>
                            <option value="trace-only">只有 trace</option>
                            <option value="orphans">缺 requestId</option>
                        </select>
                    </label>
                    <div class="hero-actions">
                        <button id="clear-filter-button" class="button-soft" type="button">清空筛选</button>
                    </div>
                </div>
            </section>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">归档条目</h2>
                        <p class="panel-note">每个条目按 request id 聚合研报、trace 和视频资源。遗留目录没有 manifest 时，会回退到扫描 report.md。</p>
                    </div>
                    <div id="result-count" class="mono">0 条</div>
                </div>
                <div id="group-list">
                    <div class="empty-state">正在加载资料库索引...</div>
                </div>
            </section>
        </main>
        <script>
            const initialState = __INITIAL_STATE__;
            const state = {
                items: [],
                filteredItems: [],
                generatedAt: "",
            };

            const elements = {
                refreshButton: document.getElementById("refresh-button"),
                rootPill: document.getElementById("root-pill"),
                refreshPill: document.getElementById("refresh-pill"),
                reportsRoot: document.getElementById("reports-root"),
                summaryGrid: document.getElementById("summary-grid"),
                searchInput: document.getElementById("search-input"),
                kindFilter: document.getElementById("kind-filter"),
                clearFilterButton: document.getElementById("clear-filter-button"),
                groupList: document.getElementById("group-list"),
                resultCount: document.getElementById("result-count"),
            };

            function escapeHtml(value) {
                return String(value ?? "")
                    .replace(/&/g, "&amp;")
                    .replace(/</g, "&lt;")
                    .replace(/>/g, "&gt;")
                    .replace(/\"/g, "&quot;")
                    .replace(/'/g, "&#39;");
            }

            async function requestJson(url) {
                const response = await fetch(url, { headers: { Accept: "application/json" } });
                const payload = await response.json().catch(() => ({}));
                if (!response.ok) {
                    const message = typeof payload?.message === "string" ? payload.message : `请求失败: ${response.status}`;
                    throw new Error(message);
                }
                return payload;
            }

            function toneForStatus(status) {
                const normalized = String(status || "").toLowerCase();
                if (["succeeded", "full"].includes(normalized)) return "badge-ok";
                if (["queued", "running", "report-only", "video-only", "trace-only"].includes(normalized)) return "badge-warn";
                if (["failed", "canceled", "orphans"].includes(normalized)) return "badge-danger";
                return "badge-neutral";
            }

            function renderSummary(summary) {
                const cards = [
                    ["归档条目", summary.itemsTotal, "按 request 或孤立目录聚合"],
                    ["研报 Bundle", summary.reportsTotal, "含新旧两种目录格式"],
                    ["视频包", summary.videoPackagesTotal, `含视频条目 ${summary.withVideoCount}`],
                    ["Trace", summary.tracesTotal, `trace-only ${summary.traceOnlyCount}`],
                    ["素材文件", summary.materialAssetsTotal, "视频包 materials 下已识别资源"],
                    ["缺 requestId", summary.orphanCount, "建议后续统一写入 request id"],
                ];
                elements.summaryGrid.innerHTML = cards.map(([label, value, note]) => `
                    <div class="stack-card">
                        <div class="stack-label">${escapeHtml(label)}</div>
                        <div class="stack-value">${escapeHtml(value)}</div>
                        <div class="stack-note">${escapeHtml(note)}</div>
                    </div>
                `).join("");
            }

            function renderReportSection(report) {
                if (!report) {
                    return '<div class="empty-state">这一组还没有归档研报。</div>';
                }
                const documentCards = (report.documents || []).map((item) => `
                    <a class="resource-card" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">
                        <div class="resource-title">${escapeHtml(item.label)}</div>
                        <div class="resource-meta mono">${escapeHtml(item.relativePath)}</div>
                    </a>
                `).join("");
                const artifactCards = (report.artifacts || []).map((item) => `
                    <a class="resource-card" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">
                        <div class="resource-title">${escapeHtml(item.label)}</div>
                        <div class="resource-meta mono">${escapeHtml(item.relativePath)}</div>
                    </a>
                `).join("");
                return `
                    <div class="resource-grid">
                        ${documentCards || '<div class="empty-state">没有可直接打开的报告文档。</div>'}
                    </div>
                    <div class="asset-list">
                        ${(report.traceUrl ? `<a class="button button-soft" href="${escapeHtml(report.traceUrl)}" target="_blank" rel="noreferrer">查看 Trace JSON</a>` : "")}
                        ${(report.reportUrl ? `<a class="button button-soft" href="${escapeHtml(report.reportUrl)}" target="_blank" rel="noreferrer">报告接口</a>` : "")}
                    </div>
                    ${artifactCards ? `<div class="resource-grid">${artifactCards}</div>` : ""}
                `;
            }

            function renderPackageCard(item) {
                const resources = (item.resources || []).map((resource) => `
                    <a class="button button-soft" href="${escapeHtml(resource.url)}" target="_blank" rel="noreferrer">${escapeHtml(resource.label)}</a>
                `).join("");
                const assetPreview = (item.assetsPreview || []).map((asset) => `
                    <a class="asset-chip" href="${escapeHtml(asset.url)}" target="_blank" rel="noreferrer">
                        <span class="asset-type">${escapeHtml(asset.materialType)}</span>
                        <span>${escapeHtml(asset.name)}</span>
                        <span class="asset-meta">${escapeHtml(asset.selectionCount)} 镜头</span>
                    </a>
                `).join("");
                const stats = item.stats || {};
                return `
                    <div class="package-card">
                        <div class="package-title">${escapeHtml(item.label)}</div>
                        <div class="package-meta mono">${escapeHtml(item.packageDir)}</div>
                        <div class="meta-row">
                            <span class="badge ${toneForStatus(stats.finalVideoExists ? "succeeded" : "running")}">${stats.finalVideoExists ? "视频已生成" : "等待渲染"}</span>
                            <span class="badge badge-neutral">${escapeHtml(stats.sceneCount || 0)} 场景</span>
                            <span class="badge badge-neutral">${escapeHtml(stats.shotCount || 0)} 镜头</span>
                            <span class="badge badge-neutral">${escapeHtml(stats.materialAssetCount || 0)} 素材</span>
                            <span class="badge badge-neutral">手选 ${escapeHtml(stats.manualSelectionCount || 0)}</span>
                            <span class="badge badge-neutral">远端下载 ${escapeHtml(stats.remoteDownloadedCount || 0)}</span>
                        </div>
                        <div class="package-actions">${resources || '<span class="empty-state">没有发现可直接打开的 package 文件。</span>'}</div>
                        ${assetPreview ? `<div class="asset-list">${assetPreview}</div>` : '<div class="empty-state">这个视频包当前还没有可识别素材。</div>'}
                        ${item.assetsPreviewMoreCount > 0 ? `<div class="asset-meta">还有 ${escapeHtml(item.assetsPreviewMoreCount)} 个素材未在这里展开，建议打开“素材索引”或进入视频工作台继续处理。</div>` : ""}
                    </div>
                `;
            }

            function renderTraceSection(trace) {
                if (!trace) {
                    return '<div class="empty-state">这一组还没有 trace 文件。</div>';
                }
                return `
                    <div class="resource-grid">
                        <a class="resource-card" href="${escapeHtml(trace.url)}" target="_blank" rel="noreferrer">
                            <div class="resource-title">执行 Trace JSON</div>
                            <div class="resource-meta">${escapeHtml(trace.sizeLabel)} · ${escapeHtml(trace.updatedAtLabel)}</div>
                        </a>
                    </div>
                `;
            }

            function renderGroupCard(item) {
                const report = item.report;
                const videoPackages = Array.isArray(item.videoPackages) ? item.videoPackages : [];
                const title = item.title || item.ticker || item.requestId || item.id;
                const subtitleParts = [
                    item.requestId ? `Request ID: ${item.requestId}` : "缺少 request id",
                    item.analysisDate ? `分析日期: ${item.analysisDate}` : "分析日期未知",
                ];
                return `
                    <article class="group-card">
                        <div class="group-head">
                            <div class="group-title-wrap">
                                <p class="eyebrow">${escapeHtml(item.ticker || item.kind || "archive")}</p>
                                <h2 class="group-title">${escapeHtml(title)}</h2>
                                <p class="group-subtitle">${escapeHtml(subtitleParts.join(" · "))}</p>
                                <div class="meta-row">
                                    <span class="badge ${toneForStatus(item.status || item.kind)}">${escapeHtml(item.status || item.kind)}</span>
                                    ${item.finalAction ? `<span class="badge badge-neutral">结论 ${escapeHtml(item.finalAction)}</span>` : ""}
                                    <span class="badge badge-neutral">视频包 ${escapeHtml(item.counts.videoPackageCount || 0)}</span>
                                    <span class="badge badge-neutral">素材 ${escapeHtml(item.counts.materialAssetCount || 0)}</span>
                                    ${item.isOrphan ? '<span class="badge badge-danger">缺 requestId</span>' : ""}
                                </div>
                            </div>
                            <div class="stamp">最近更新 ${escapeHtml(item.updatedAtLabel || "未知")}</div>
                        </div>
                        <div class="group-sections">
                            <section class="section-card">
                                <h3 class="section-title">研报文档</h3>
                                <div class="section-note">归档报告、翻译版本和 manifest。</div>
                                ${renderReportSection(report)}
                            </section>
                            <section class="section-card">
                                <h3 class="section-title">视频与素材</h3>
                                <div class="section-note">视频包文件、产出视频和素材预览入口。</div>
                                ${videoPackages.length ? `<div class="packages-stack">${videoPackages.map(renderPackageCard).join("")}</div>` : '<div class="empty-state">这一组还没有发现视频包。</div>'}
                            </section>
                            <section class="section-card">
                                <h3 class="section-title">执行轨迹</h3>
                                <div class="section-note">排查一次生成过程时，trace 会比日志更好用。</div>
                                ${renderTraceSection(item.trace)}
                            </section>
                        </div>
                    </article>
                `;
            }

            function applyFilters() {
                const searchTerm = (elements.searchInput.value || "").trim().toLowerCase();
                const kindFilter = elements.kindFilter.value || "all";
                state.filteredItems = state.items.filter((item) => {
                    const haystack = [
                        item.id,
                        item.requestId,
                        item.ticker,
                        item.title,
                        item.analysisDate,
                        item.status,
                        item.finalAction,
                        item.report?.bundleId,
                        ...(item.videoPackages || []).map((videoItem) => `${videoItem.packageDir} ${videoItem.label}`),
                    ].filter(Boolean).join(" ").toLowerCase();
                    if (searchTerm && !haystack.includes(searchTerm)) {
                        return false;
                    }
                    if (kindFilter === "orphans") {
                        return Boolean(item.isOrphan);
                    }
                    if (kindFilter !== "all" && item.kind !== kindFilter) {
                        return false;
                    }
                    return true;
                });
                renderGroupList();
            }

            function renderGroupList() {
                const items = state.filteredItems;
                elements.resultCount.textContent = `${items.length} 条`;
                if (!items.length) {
                    elements.groupList.innerHTML = '<div class="empty-state">当前筛选条件下没有匹配条目。</div>';
                    return;
                }
                elements.groupList.innerHTML = items.map(renderGroupCard).join("");
            }

            async function refreshIndex() {
                elements.rootPill.className = "status-pill badge-neutral";
                elements.rootPill.textContent = "正在刷新资料索引";
                try {
                    const payload = await requestJson("/library/api/collections");
                    state.items = Array.isArray(payload.items) ? payload.items : [];
                    state.generatedAt = String(payload.generatedAt || "");
                    elements.reportsRoot.textContent = String(payload.reportsRoot || initialState.title || "TradingAgents");
                    renderSummary(payload.summary || {});
                    elements.rootPill.className = "status-pill badge-ok";
                    elements.rootPill.textContent = `已加载 ${state.items.length} 条归档`;
                    elements.refreshPill.className = "status-pill badge-neutral";
                    elements.refreshPill.textContent = payload.generatedAt ? `索引时间 ${payload.generatedAt}` : "索引完成";
                    applyFilters();
                } catch (error) {
                    elements.rootPill.className = "status-pill badge-danger";
                    elements.rootPill.textContent = error instanceof Error ? error.message : "资料索引刷新失败";
                    elements.refreshPill.className = "status-pill badge-danger";
                    elements.refreshPill.textContent = "请检查服务日志或报告目录权限";
                    elements.groupList.innerHTML = '<div class="empty-state">资料库加载失败。</div>';
                }
            }

            elements.refreshButton.addEventListener("click", refreshIndex);
            elements.searchInput.addEventListener("input", applyFilters);
            elements.kindFilter.addEventListener("change", applyFilters);
            elements.clearFilterButton.addEventListener("click", () => {
                elements.searchInput.value = "";
                elements.kindFilter.value = "all";
                applyFilters();
            });

            refreshIndex();
        </script>
    </body>
</html>
"""
    return page.replace("__INITIAL_STATE__", initial_state).replace("__TITLE__", escape(settings.title))


def resolve_report_bundle_file_response(
    settings: ServiceSettings,
    *,
    bundle_id: str,
    relative_path: str,
) -> FileResponse:
    normalized_bundle_id = Path(str(bundle_id or "").strip()).name
    if not normalized_bundle_id:
        raise ServiceError(
            status_code=400,
            code="library_bundle_required",
            message="bundle_id is required",
            retryable=False,
        )

    normalized_relative_path = str(relative_path or "").strip().replace("\\", "/")
    if not normalized_relative_path:
        raise ServiceError(
            status_code=400,
            code="library_bundle_path_required",
            message="path is required",
            retryable=False,
        )

    jobs_dir = (_resolve_reports_root(settings) / "jobs").resolve()
    bundle_dir = (jobs_dir / normalized_bundle_id).resolve()
    if not bundle_dir.is_dir() or bundle_dir.parent != jobs_dir:
        raise ServiceError(
            status_code=404,
            code="library_bundle_not_found",
            message="report bundle not found",
            retryable=False,
        )

    candidate = (bundle_dir / normalized_relative_path).resolve()
    if not candidate.is_file() or not _is_within(candidate, bundle_dir):
        raise ServiceError(
            status_code=404,
            code="library_bundle_file_not_found",
            message="report bundle file not found",
            retryable=False,
        )

    media_type, _ = mimetypes.guess_type(candidate.name)
    suffix = candidate.suffix.lower()
    if suffix == ".md":
        media_type = media_type or "text/markdown; charset=utf-8"
    elif suffix == ".json":
        media_type = media_type or "application/json"
    elif suffix == ".jsonl":
        media_type = media_type or "application/x-ndjson; charset=utf-8"
    elif suffix == ".html":
        media_type = media_type or "text/html; charset=utf-8"
    return FileResponse(candidate, media_type=media_type)


__all__ = [
    "build_asset_library_payload",
    "render_asset_library_page",
    "resolve_report_bundle_file_response",
]