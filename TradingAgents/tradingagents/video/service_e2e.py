from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import json
import re
import time
from typing import Any
from urllib.parse import quote
from uuid import uuid4

import requests
from requests import RequestException

from .generator import build_report_video_package
from .oneclick import DEFAULT_ONECLICK_WATERMARK, resolve_default_background_image_path
from .tts import (
    DEFAULT_EDGE_TTS_PITCH,
    DEFAULT_EDGE_TTS_RATE,
    DEFAULT_EDGE_TTS_VOICE,
    DEFAULT_EDGE_TTS_VOLUME,
    DEFAULT_GTTS_DOMAIN,
    DEFAULT_GTTS_LANGUAGE,
    DEFAULT_VIDEO_TTS_PROVIDER,
)
from .workflow import build_report_video
from .youtube import YouTubeUploadMetadata, upload_youtube_video


TERMINAL_JOB_STATUSES = {"succeeded", "failed", "canceled"}


@dataclass(frozen=True)
class ServiceReportUrls:
    result: str
    english_markdown: str
    english_html: str
    chinese_markdown: str
    chinese_html: str


@dataclass(frozen=True)
class ServiceE2EResult:
    request_id: str
    job_id: str
    final_action: str | None
    output_dir: Path
    request_payload_path: Path
    result_payload_path: Path
    english_report_path: Path
    english_html_path: Path
    chinese_report_path: Path
    chinese_html_path: Path
    youtube_description_path: Path
    summary_path: Path
    video_path: Path
    render_mode: str
    video_package_dir: Path | None
    background_music_path: Path | None
    materials_dir: Path | None
    remote_materials_manifest_path: Path | None
    remote_materials_downloaded_count: int
    report_urls: ServiceReportUrls
    youtube_video_id: str | None = None
    youtube_watch_url: str | None = None
    youtube_studio_url: str | None = None


def build_service_job_payload(
    *,
    ticker: str,
    analysis_date: str,
    request_id: str | None = None,
    llm_provider: str | None = None,
    deep_think_llm: str | None = None,
    quick_think_llm: str | None = None,
    output_language: str = "English",
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "ticker": ticker,
        "analysis_date": analysis_date,
    }
    if request_id:
        payload["request_id"] = request_id

    config_overrides = {
        key: value
        for key, value in {
            "llm_provider": llm_provider,
            "deep_think_llm": deep_think_llm,
            "quick_think_llm": quick_think_llm,
            "output_language": output_language,
        }.items()
        if value is not None
    }
    if config_overrides:
        payload["config_overrides"] = config_overrides
    return payload


def build_service_report_urls(service_base_url: str, request_id: str) -> ServiceReportUrls:
    normalized_base_url = service_base_url.rstrip("/")
    encoded_request_id = quote(request_id, safe="")
    report_base = f"{normalized_base_url}/jobs/by-request/{encoded_request_id}/report"
    return ServiceReportUrls(
        result=f"{normalized_base_url}/jobs/by-request/{encoded_request_id}/result",
        english_markdown=report_base,
        english_html=f"{report_base}?format=html",
        chinese_markdown=f"{report_base}?lang=zh",
        chinese_html=f"{report_base}?lang=zh&format=html",
    )


def build_default_e2e_output_dir(request_id: str, base_dir: str | Path | None = None) -> Path:
    root = Path(base_dir).expanduser().resolve() if base_dir is not None else (Path.cwd() / "runtime_reports" / "e2e").resolve()
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", request_id).strip("-") or "service-e2e"
    return root / slug


def run_service_e2e(
    *,
    service_base_url: str,
    ticker: str,
    analysis_date: str,
    request_id: str | None = None,
    output_dir: str | Path | None = None,
    llm_provider: str | None = None,
    deep_think_llm: str | None = None,
    quick_think_llm: str | None = None,
    output_language: str = "English",
    timeout_seconds: int = 900,
    poll_interval_seconds: float = 5.0,
    background_image: str | Path | None = None,
    video_output_path: str | Path | None = None,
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
    width: int = 1920,
    height: int = 1080,
    font_path: str | Path | None = None,
    burn_subtitles: bool = True,
    background_music_path: str | Path | None = None,
    background_music_volume: float = 0.14,
    materials_dir: str | Path | None = None,
    fetch_remote_materials: bool = False,
    remote_material_providers: str | list[str] | tuple[str, ...] | None = None,
    remote_materials_per_shot: int = 1,
    watermark_text: str | None = None,
    visible_line_count: int = 10,
    upload_youtube: bool = False,
    youtube_title: str | None = None,
    youtube_description: str | None = None,
    youtube_tags: list[str] | tuple[str, ...] | None = None,
    privacy_status: str = "unlisted",
    category_id: str = "27",
    client_secrets_path: str | Path | None = None,
    token_path: str | Path | None = None,
    open_browser: bool = True,
    auth_flow: str = "auto",
) -> ServiceE2EResult:
    normalized_ticker = ticker.strip().upper()
    resolved_request_id = request_id or f"service-e2e:{normalized_ticker.lower()}:{analysis_date}:{uuid4().hex[:8]}"
    request_payload = build_service_job_payload(
        ticker=normalized_ticker,
        analysis_date=analysis_date,
        request_id=resolved_request_id,
        llm_provider=llm_provider,
        deep_think_llm=deep_think_llm,
        quick_think_llm=quick_think_llm,
        output_language=output_language,
    )
    report_urls = build_service_report_urls(service_base_url, resolved_request_id)

    resolved_output_dir = (
        Path(output_dir).expanduser().resolve()
        if output_dir is not None
        else build_default_e2e_output_dir(resolved_request_id)
    )
    resolved_output_dir.mkdir(parents=True, exist_ok=True)
    request_payload_path = resolved_output_dir / "job-request.json"
    result_payload_path = resolved_output_dir / "job-result.json"
    english_report_path = resolved_output_dir / "report.md"
    english_html_path = resolved_output_dir / "report.html"
    chinese_report_path = resolved_output_dir / "report-zh.md"
    chinese_html_path = resolved_output_dir / "report-zh.html"
    youtube_description_path = resolved_output_dir / "youtube-description.txt"
    summary_path = resolved_output_dir / "summary.json"

    request_payload_path.write_text(
        json.dumps(request_payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    with requests.Session() as session:
        submitted = _post_json(
            session,
            f"{service_base_url.rstrip('/')}/jobs",
            request_payload,
        )
        job_id = str(submitted.get("job_id") or "").strip()
        if not job_id:
            raise RuntimeError("service did not return a job_id for the submitted request")

        result_payload = _poll_terminal_result(
            session,
            report_urls.result,
            timeout_seconds=timeout_seconds,
            poll_interval_seconds=poll_interval_seconds,
        )

        job_status = str((result_payload.get("job") or {}).get("status") or "").strip().lower()
        if job_status != "succeeded":
            error_payload = (result_payload.get("job") or {}).get("error") or {}
            error_message = str(error_payload.get("message") or "job did not succeed").strip()
            raise RuntimeError(f"service job ended in status '{job_status}': {error_message}")

        result_payload_path.write_text(
            json.dumps(result_payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

        english_report_path.write_text(_get_text(session, report_urls.english_markdown), encoding="utf-8")
        english_html_path.write_text(_get_text(session, report_urls.english_html), encoding="utf-8")
        chinese_report_path.write_text(_get_text(session, report_urls.chinese_markdown), encoding="utf-8")
        chinese_html_path.write_text(_get_text(session, report_urls.chinese_html), encoding="utf-8")

    resolved_background_image = (
        Path(background_image).expanduser().resolve()
        if background_image is not None
        else resolve_default_background_image_path()
    )
    resolved_video_output_path = (
        Path(video_output_path).expanduser().resolve()
        if video_output_path is not None
        else (resolved_output_dir / f"{normalized_ticker.lower()}-final.mp4")
    )
    resolved_font_path = Path(font_path).expanduser().resolve() if font_path is not None else None

    video_build = build_report_video(
        chinese_report_path,
        output_path=resolved_video_output_path,
        mode="auto",
        service_base_url=service_base_url,
        html_report_url=report_urls.chinese_html,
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
        burn_subtitles=burn_subtitles,
        subtitle_font_path=resolved_font_path,
        background_music_path=background_music_path,
        background_music_volume=background_music_volume,
        materials_dir=materials_dir,
        fetch_remote_materials_enabled=fetch_remote_materials,
        remote_material_providers=remote_material_providers,
        remote_materials_per_shot=remote_materials_per_shot,
        background_image=resolved_background_image,
        watermark_text=watermark_text or DEFAULT_ONECLICK_WATERMARK,
        visible_line_count=visible_line_count,
    )
    final_video_path = video_build.output_video_path

    package = build_report_video_package(
        chinese_report_path,
        service_base_url=service_base_url,
        target_duration_seconds=int(target_minutes * 60),
        shot_density="standard",
        render_template="service_e2e",
    )
    description_text = (youtube_description or package.youtube_description).strip()
    youtube_description_path.write_text(description_text + "\n", encoding="utf-8")

    upload_result = None
    if upload_youtube:
        tags = tuple(youtube_tags) if youtube_tags else (normalized_ticker, "TradingAgents", "AI分析")
        upload_result = upload_youtube_video(
            video_path=final_video_path,
            metadata=YouTubeUploadMetadata(
                title=(youtube_title or package.youtube_title).strip(),
                description=description_text,
                tags=tags,
            ),
            client_secrets_path=client_secrets_path,
            token_path=token_path,
            privacy_status=privacy_status,
            category_id=category_id,
            open_browser=open_browser,
            auth_flow=auth_flow,
        )

    final_action = ((result_payload.get("result") or {}).get("final_action") or "").strip() or None
    summary = {
        "requestId": resolved_request_id,
        "jobId": job_id,
        "finalAction": final_action,
        "serviceBaseUrl": service_base_url.rstrip("/"),
        "render": {
            "mode": video_build.mode,
            "videoPackageDir": str(video_build.package_dir) if video_build.package_dir is not None else None,
            "backgroundMusic": str(video_build.background_music_path) if video_build.background_music_path is not None else None,
            "materialsDir": str(video_build.materials_dir) if video_build.materials_dir is not None else None,
            "remoteMaterialsManifest": str(video_build.remote_materials_manifest_path) if video_build.remote_materials_manifest_path is not None else None,
            "remoteMaterialsDownloadedCount": video_build.remote_materials_downloaded_count,
        },
        "reportUrls": {
            "result": report_urls.result,
            "englishMarkdown": report_urls.english_markdown,
            "englishHtml": report_urls.english_html,
            "chineseMarkdown": report_urls.chinese_markdown,
            "chineseHtml": report_urls.chinese_html,
        },
        "artifacts": {
            "requestPayload": str(request_payload_path),
            "resultPayload": str(result_payload_path),
            "englishReport": str(english_report_path),
            "englishHtml": str(english_html_path),
            "chineseReport": str(chinese_report_path),
            "chineseHtml": str(chinese_html_path),
            "youtubeDescription": str(youtube_description_path),
            "video": str(final_video_path),
        },
        "youtube": (
            {
                "videoId": upload_result.video_id,
                "watchUrl": upload_result.video_url,
                "studioUrl": upload_result.studio_url,
            }
            if upload_result is not None
            else None
        ),
    }
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return ServiceE2EResult(
        request_id=resolved_request_id,
        job_id=job_id,
        final_action=final_action,
        output_dir=resolved_output_dir,
        request_payload_path=request_payload_path,
        result_payload_path=result_payload_path,
        english_report_path=english_report_path,
        english_html_path=english_html_path,
        chinese_report_path=chinese_report_path,
        chinese_html_path=chinese_html_path,
        youtube_description_path=youtube_description_path,
        summary_path=summary_path,
        video_path=final_video_path,
        render_mode=video_build.mode,
        video_package_dir=video_build.package_dir,
        background_music_path=video_build.background_music_path,
        materials_dir=video_build.materials_dir,
        remote_materials_manifest_path=video_build.remote_materials_manifest_path,
        remote_materials_downloaded_count=video_build.remote_materials_downloaded_count,
        report_urls=report_urls,
        youtube_video_id=upload_result.video_id if upload_result is not None else None,
        youtube_watch_url=upload_result.video_url if upload_result is not None else None,
        youtube_studio_url=upload_result.studio_url if upload_result is not None else None,
    )


def _post_json(session: requests.Session, url: str, payload: dict[str, Any]) -> dict[str, Any]:
    response = session.post(url, json=payload, timeout=30)
    return _decode_json_response(response)


def _poll_terminal_result(
    session: requests.Session,
    result_url: str,
    *,
    timeout_seconds: int,
    poll_interval_seconds: float,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_seconds
    last_payload: dict[str, Any] | None = None
    last_error: str | None = None
    while time.monotonic() < deadline:
        try:
            response = session.get(result_url, timeout=30)
            payload = _decode_json_response(response)
        except RequestException as exc:
            last_error = str(exc).strip() or exc.__class__.__name__
            time.sleep(min(poll_interval_seconds, 5.0))
            continue

        last_payload = payload
        job_status = str((payload.get("job") or {}).get("status") or "").strip().lower()
        if job_status in TERMINAL_JOB_STATUSES:
            return payload
        time.sleep(poll_interval_seconds)

    last_status = str((last_payload.get("job") or {}).get("status") or "unknown") if last_payload else "unknown"
    if last_error and last_payload is None:
        raise TimeoutError(
            "timed out waiting for service job to reach a terminal state; "
            f"last polling error was '{last_error}'"
        )
    raise TimeoutError(f"timed out waiting for service job to reach a terminal state; last status was '{last_status}'")


def _get_text(
    session: requests.Session,
    url: str,
    *,
    timeout_seconds: int = 300,
    retry_attempts: int = 3,
    retry_delay_seconds: float = 2.0,
) -> str:
    last_error: Exception | None = None
    for attempt in range(1, retry_attempts + 1):
        try:
            response = session.get(url, timeout=timeout_seconds)
        except RequestException as exc:
            last_error = exc
            if attempt >= retry_attempts:
                raise
            time.sleep(retry_delay_seconds)
            continue

        if response.status_code >= 400:
            response.raise_for_status()
        response.encoding = response.encoding or "utf-8"
        return response.text

    if last_error is not None:
        raise last_error
    raise RuntimeError(f"failed to fetch text response from {url}")


def _decode_json_response(response: requests.Response) -> dict[str, Any]:
    if response.status_code >= 400:
        response.raise_for_status()
    try:
        return response.json()
    except ValueError as exc:
        raise RuntimeError(f"service returned a non-JSON response from {response.url}: {response.text[:500]}") from exc