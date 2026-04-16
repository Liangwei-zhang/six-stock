from __future__ import annotations

from pathlib import Path

import typer

from .capture import capture_package_screenshots
from .generator import build_report_video_package, write_report_video_package
from .materials import count_material_assets
from .oneclick import DEFAULT_ONECLICK_WATERMARK, build_oneclick_video
from .package_io import resolve_package_paths
from .remote_materials import (
    DEFAULT_REMOTE_MATERIAL_PROVIDER,
    REMOTE_MATERIAL_PROVIDERS,
    fetch_remote_materials,
)
from .render import SUPPORTED_MOTION_STYLES, render_package_video
from .service_e2e import run_service_e2e
from .tts import (
    DEFAULT_EDGE_TTS_PITCH,
    DEFAULT_EDGE_TTS_RATE,
    DEFAULT_EDGE_TTS_VOICE,
    DEFAULT_EDGE_TTS_VOLUME,
    DEFAULT_GTTS_DOMAIN,
    DEFAULT_GTTS_LANGUAGE,
    DEFAULT_VIDEO_TTS_PROVIDER,
    SUPPORTED_TTS_PROVIDERS,
    normalize_tts_provider,
    synthesize_package_audio,
)
from .youtube import (
    DEFAULT_YOUTUBE_CATEGORY_ID,
    YOUTUBE_AUTH_FLOW_MODES,
    YOUTUBE_PRIVACY_STATUSES,
    authenticate_youtube,
    build_update_metadata,
    build_upload_metadata,
    normalize_youtube_auth_flow,
    resolve_client_secrets_path,
    resolve_token_path,
    update_youtube_video,
    upload_youtube_video,
)
from .workflow import resolve_default_background_music_path


app = typer.Typer(
    add_completion=True,
    no_args_is_help=True,
    help="Generate a YouTube-ready video preproduction package from a TradingAgents report markdown file.",
)


@app.callback()
def callback() -> None:
    """TradingAgents report video tooling."""


def _echo_youtube_device_prompt(url: str, user_code: str, expires_in: int) -> None:
    typer.echo("Authorize YouTube upload in your browser:")
    typer.echo(f"Verification URL: {url}")
    typer.echo(f"User code: {user_code}")
    typer.echo(f"Code expires in: {expires_in} seconds")


def _resolve_cli_background_music_path(background_music_path: Path | None) -> Path | None:
    if background_music_path is not None:
        return background_music_path.expanduser().resolve()
    return resolve_default_background_music_path()


def _resolve_cli_remote_material_providers(remote_material_provider: list[str] | None) -> list[str]:
    return list(remote_material_provider or [DEFAULT_REMOTE_MATERIAL_PROVIDER])


@app.command()
def generate(
    report: Path = typer.Argument(..., exists=True, dir_okay=False, readable=True, resolve_path=True, help="Path to a TradingAgents markdown report."),
    output_dir: Path | None = typer.Option(None, "--output-dir", "-o", file_okay=False, resolve_path=True, help="Directory where the video package files will be written."),
    service_base_url: str | None = typer.Option(None, "--service-base-url", help="Base URL of the local TradingAgents service for linking to the rendered HTML report."),
    target_minutes: float = typer.Option(7.25, "--target-minutes", min=6.0, max=8.0, help="Approximate target duration for the narration script."),
    shot_density: str = typer.Option("detailed", "--shot-density", help="Shot planning density: standard or detailed."),
    render_template: str = typer.Option("editorial_v1", "--render-template", help="Template label stored in the package manifest for downstream renderers."),
) -> None:
    package = build_report_video_package(
        report,
        service_base_url=service_base_url,
        target_duration_seconds=int(target_minutes * 60),
        shot_density=shot_density,
        render_template=render_template,
    )
    destination = output_dir or report.parent / "video_package"
    files = write_report_video_package(package, destination)

    typer.echo(f"Video package created at: {destination}")
    for label, path in files.items():
        typer.echo(f"- {label}: {path}")
    if package.html_report_url:
        typer.echo(f"- html_report_url: {package.html_report_url}")


@app.command()
def capture(
    package_dir: Path = typer.Argument(..., exists=True, file_okay=False, resolve_path=True, help="Directory containing a generated video package."),
    html_report_url: str | None = typer.Option(None, "--html-report-url", help="Override the HTML report URL used for screenshot capture."),
    width: int = typer.Option(1920, "--width", min=640),
    height: int = typer.Option(1080, "--height", min=360),
    top_padding: int = typer.Option(120, "--top-padding", min=0, help="Vertical anchor offset when scrolling the report before capture."),
    shot_padding: int = typer.Option(24, "--shot-padding", min=0, help="Extra padding around detected focus areas for shot crops."),
    overwrite: bool = typer.Option(False, "--overwrite", help="Recapture scene images even if they already exist."),
) -> None:
    paths = capture_package_screenshots(
        package_dir,
        html_report_url=html_report_url,
        width=width,
        height=height,
        top_padding=top_padding,
        shot_padding=shot_padding,
        overwrite=overwrite,
    )
    typer.echo(f"Captured {len(paths)} scene screenshots into: {package_dir / 'captures'}")


@app.command()
def tts(
    package_dir: Path = typer.Argument(..., exists=True, file_okay=False, resolve_path=True, help="Directory containing a generated video package."),
    provider: str = typer.Option(DEFAULT_VIDEO_TTS_PROVIDER, "--provider", help=f"TTS provider: {', '.join(SUPPORTED_TTS_PROVIDERS)}."),
    voice: str = typer.Option(DEFAULT_EDGE_TTS_VOICE, "--voice", help="Voice name when using edge-tts."),
    rate: str = typer.Option(DEFAULT_EDGE_TTS_RATE, "--rate", help="Speech rate for edge-tts."),
    volume: str = typer.Option(DEFAULT_EDGE_TTS_VOLUME, "--volume", help="Speech volume for edge-tts."),
    pitch: str = typer.Option(DEFAULT_EDGE_TTS_PITCH, "--pitch", help="Speech pitch for edge-tts."),
    model: str | None = typer.Option(None, "--model", help="Model name for the OpenAI TTS provider."),
    language: str = typer.Option(DEFAULT_GTTS_LANGUAGE, "--language", help="Language code for the gTTS provider."),
    domain: str = typer.Option(DEFAULT_GTTS_DOMAIN, "--domain", help="Top-level domain for the gTTS provider, for example com or com.hk."),
    api_base_url: str | None = typer.Option(None, "--api-base-url", help="Override the OpenAI-compatible base URL for the OpenAI TTS provider."),
    overwrite: bool = typer.Option(False, "--overwrite", help="Resynthesize scene audio even if WAV files already exist."),
) -> None:
    if normalize_tts_provider(provider) == "silent":
        typer.echo("Note: --provider silent generates silent audio with no audible narration.")
    timings = synthesize_package_audio(
        package_dir,
        provider=provider,
        voice=voice,
        rate=rate,
        volume=volume,
        pitch=pitch,
        model=model,
        language=language,
        domain=domain,
        api_base_url=api_base_url,
        overwrite=overwrite,
    )
    typer.echo(f"Synthesized audio for {len(timings)} scenes into: {package_dir / 'audio'}")


@app.command()
def render(
    package_dir: Path = typer.Argument(..., exists=True, file_okay=False, resolve_path=True, help="Directory containing a generated video package."),
    output_path: Path | None = typer.Option(None, "--output-path", "-o", resolve_path=True, help="Path of the final mp4. Defaults to render/final-video.mp4 inside the package."),
    materials_dir: Path | None = typer.Option(None, "--materials-dir", file_okay=False, exists=True, resolve_path=True, help="Optional directory of local mp4/png/jpg/webp materials. The renderer auto-matches scene and shot assets before falling back to screenshots."),
    fetch_remote_materials_enabled: bool = typer.Option(False, "--fetch-remote-materials/--no-fetch-remote-materials", help="Download remote stock footage into the materials directory before rendering. Requires provider API keys and is never enabled by default."),
    remote_material_provider: list[str] | None = typer.Option(None, "--remote-material-provider", help=f"Repeat to choose remote material providers: {', '.join(REMOTE_MATERIAL_PROVIDERS)}."),
    remote_materials_per_shot: int = typer.Option(1, "--remote-materials-per-shot", min=1, max=3, help="Maximum number of remote materials to download for each shot when remote fetching is enabled."),
    fps: int = typer.Option(30, "--fps", min=1),
    width: int = typer.Option(1920, "--width", min=640),
    height: int = typer.Option(1080, "--height", min=360),
    motion_style: str = typer.Option("editorial", "--motion-style", help=f"Motion style: {', '.join(SUPPORTED_MOTION_STYLES)}. Accepts remotion aliases."),
    embed_subtitles: bool = typer.Option(True, "--embed-subtitles/--no-embed-subtitles", help="Embed the generated SRT as a selectable subtitle track when possible."),
    burn_subtitles: bool = typer.Option(True, "--burn-subtitles/--no-burn-subtitles", help="Hard-burn subtitles into the video frames for players that ignore optional subtitle tracks."),
    subtitle_font_path: Path | None = typer.Option(None, "--subtitle-font-path", dir_okay=False, readable=True, resolve_path=True, help="Optional explicit font file used when burning subtitles into the video."),
    background_music_path: Path | None = typer.Option(None, "--background-music-path", dir_okay=False, readable=True, resolve_path=True, help="Optional background music file mixed under narration. When omitted, the CLI auto-detects common bgm.* files when available."),
    background_music_volume: float = typer.Option(0.14, "--background-music-volume", min=0.0, max=1.0, help="Relative background music mix level."),
    overwrite: bool = typer.Option(False, "--overwrite", help="Re-render scene segments and final output even if they already exist."),
) -> None:
    resolved_background_music_path = _resolve_cli_background_music_path(background_music_path)
    effective_materials_dir = materials_dir
    if fetch_remote_materials_enabled:
        remote_result = fetch_remote_materials(
            package_dir,
            providers=_resolve_cli_remote_material_providers(remote_material_provider),
            materials_dir=materials_dir,
            per_shot=remote_materials_per_shot,
        )
        effective_materials_dir = remote_result.materials_dir
        typer.echo(
            f"Downloaded {len(remote_result.downloaded_paths)} remote materials into: {remote_result.materials_dir}"
        )
    final_path = render_package_video(
        package_dir,
        output_path=output_path,
        materials_dir=effective_materials_dir,
        fps=fps,
        width=width,
        height=height,
        motion_style=motion_style,
        embed_subtitles=embed_subtitles,
        burn_subtitles=burn_subtitles,
        subtitle_font_path=subtitle_font_path,
        background_music_path=resolved_background_music_path,
        background_music_volume=background_music_volume,
        overwrite=overwrite,
    )
    typer.echo(f"Rendered final video: {final_path}")


@app.command()
def build(
    report: Path = typer.Argument(..., exists=True, dir_okay=False, readable=True, resolve_path=True, help="Path to a TradingAgents markdown report."),
    output_dir: Path | None = typer.Option(None, "--output-dir", "-o", file_okay=False, resolve_path=True, help="Directory where the full video build will be written."),
    service_base_url: str | None = typer.Option(None, "--service-base-url", help="Base URL of the TradingAgents service for HTML report capture."),
    html_report_url: str | None = typer.Option(None, "--html-report-url", help="Explicit HTML report URL. Overrides the inferred service URL and manifest URL."),
    materials_dir: Path | None = typer.Option(None, "--materials-dir", file_okay=False, exists=True, resolve_path=True, help="Optional directory of local mp4/png/jpg/webp materials. Matching materials are preferred over HTML screenshots during render."),
    fetch_remote_materials_enabled: bool = typer.Option(False, "--fetch-remote-materials/--no-fetch-remote-materials", help="Download remote stock footage into the materials directory before rendering. Requires provider API keys and is never enabled by default."),
    remote_material_provider: list[str] | None = typer.Option(None, "--remote-material-provider", help=f"Repeat to choose remote material providers: {', '.join(REMOTE_MATERIAL_PROVIDERS)}."),
    remote_materials_per_shot: int = typer.Option(1, "--remote-materials-per-shot", min=1, max=3, help="Maximum number of remote materials to download for each shot when remote fetching is enabled."),
    target_minutes: float = typer.Option(7.25, "--target-minutes", min=6.0, max=8.0),
    shot_density: str = typer.Option("detailed", "--shot-density", help="Shot planning density: standard or detailed."),
    render_template: str = typer.Option("editorial_v1", "--render-template", help="Template label stored in the package manifest."),
    capture_width: int = typer.Option(1920, "--capture-width", min=640, help="Viewport width used during Playwright capture."),
    capture_height: int = typer.Option(1080, "--capture-height", min=360, help="Viewport height used during Playwright capture."),
    top_padding: int = typer.Option(120, "--top-padding", min=0, help="Vertical anchor offset when scrolling before capture."),
    shot_padding: int = typer.Option(24, "--shot-padding", min=0, help="Extra padding around focus regions during shot capture."),
    tts_provider: str = typer.Option(DEFAULT_VIDEO_TTS_PROVIDER, "--tts-provider", help=f"TTS provider: {', '.join(SUPPORTED_TTS_PROVIDERS)}."),
    tts_voice: str = typer.Option(DEFAULT_EDGE_TTS_VOICE, "--tts-voice", help="Voice name for edge-tts."),
    tts_rate: str = typer.Option(DEFAULT_EDGE_TTS_RATE, "--tts-rate", help="Speech rate for edge-tts."),
    tts_volume: str = typer.Option(DEFAULT_EDGE_TTS_VOLUME, "--tts-volume", help="Speech volume for edge-tts."),
    tts_pitch: str = typer.Option(DEFAULT_EDGE_TTS_PITCH, "--tts-pitch", help="Speech pitch for edge-tts."),
    tts_model: str | None = typer.Option(None, "--tts-model", help="Model name for the OpenAI TTS provider."),
    tts_language: str = typer.Option(DEFAULT_GTTS_LANGUAGE, "--tts-language", help="Language code for the gTTS provider."),
    tts_domain: str = typer.Option(DEFAULT_GTTS_DOMAIN, "--tts-domain", help="Top-level domain for the gTTS provider."),
    tts_api_base_url: str | None = typer.Option(None, "--tts-api-base-url", help="Override the OpenAI-compatible base URL for the OpenAI TTS provider."),
    motion_style: str = typer.Option("editorial", "--motion-style", help=f"Motion style: {', '.join(SUPPORTED_MOTION_STYLES)}. Accepts remotion aliases."),
    embed_subtitles: bool = typer.Option(True, "--embed-subtitles/--no-embed-subtitles", help="Embed the generated SRT as a selectable subtitle track when possible."),
    burn_subtitles: bool = typer.Option(True, "--burn-subtitles/--no-burn-subtitles", help="Hard-burn subtitles into the final video for players that ignore optional subtitle tracks."),
    subtitle_font_path: Path | None = typer.Option(None, "--subtitle-font-path", dir_okay=False, readable=True, resolve_path=True, help="Optional explicit font file used when burning subtitles into the video."),
    background_music_path: Path | None = typer.Option(None, "--background-music-path", dir_okay=False, readable=True, resolve_path=True, help="Optional background music file mixed under narration. When omitted, the CLI auto-detects common bgm.* files when available."),
    background_music_volume: float = typer.Option(0.14, "--background-music-volume", min=0.0, max=1.0, help="Relative background music mix level."),
    render_width: int = typer.Option(1920, "--render-width", min=640, help="Output video width."),
    render_height: int = typer.Option(1080, "--render-height", min=360, help="Output video height."),
    render_fps: int = typer.Option(30, "--render-fps", min=1, help="Output video frame rate."),
    video_output: Path | None = typer.Option(None, "--video-output", resolve_path=True, help="Optional explicit output path for the final mp4."),
    overwrite: bool = typer.Option(False, "--overwrite", help="Regenerate package assets, screenshots, audio, and video even if they already exist."),
) -> None:
    if normalize_tts_provider(tts_provider) == "silent":
        typer.echo("Note: --tts-provider silent generates silent audio with no audible narration.")
    resolved_background_music_path = _resolve_cli_background_music_path(background_music_path)
    package = build_report_video_package(
        report,
        service_base_url=service_base_url,
        target_duration_seconds=int(target_minutes * 60),
        shot_density=shot_density,
        render_template=render_template,
    )
    destination = output_dir or report.parent / "video_package"
    write_report_video_package(package, destination)
    effective_materials_dir = materials_dir
    if fetch_remote_materials_enabled:
        remote_result = fetch_remote_materials(
            destination,
            providers=_resolve_cli_remote_material_providers(remote_material_provider),
            materials_dir=materials_dir,
            per_shot=remote_materials_per_shot,
        )
        effective_materials_dir = remote_result.materials_dir
        typer.echo(
            f"Downloaded {len(remote_result.downloaded_paths)} remote materials into: {remote_result.materials_dir}"
        )
    try:
        capture_package_screenshots(
            destination,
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
        typer.echo("Note: screenshot capture failed; continuing with local or remote materials only.")
    synthesize_package_audio(
        destination,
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
    final_path = render_package_video(
        destination,
        output_path=video_output,
        materials_dir=effective_materials_dir,
        fps=render_fps,
        width=render_width,
        height=render_height,
        motion_style=motion_style,
        embed_subtitles=embed_subtitles,
        burn_subtitles=burn_subtitles,
        subtitle_font_path=subtitle_font_path,
        background_music_path=resolved_background_music_path,
        background_music_volume=background_music_volume,
        overwrite=overwrite,
    )
    typer.echo(f"Full video build complete: {final_path}")


@app.command("oneclick")
def oneclick(
    report: Path = typer.Argument(..., exists=True, dir_okay=False, readable=True, resolve_path=True, help="Path to a TradingAgents markdown report."),
    background_image: Path = typer.Argument(..., exists=True, dir_okay=False, readable=True, resolve_path=True, help="Background image used for the glass-card typewriter render."),
    output_path: Path | None = typer.Option(None, "--output-path", "-o", resolve_path=True, help="Path for the rendered mp4. Defaults next to the report file."),
    target_minutes: float = typer.Option(7.25, "--target-minutes", min=6.0, max=8.0, help="Approximate target narration duration used when generating the package script."),
    tts_provider: str = typer.Option(DEFAULT_VIDEO_TTS_PROVIDER, "--tts-provider", help=f"TTS provider: {', '.join(SUPPORTED_TTS_PROVIDERS)}."),
    tts_voice: str = typer.Option(DEFAULT_EDGE_TTS_VOICE, "--tts-voice", help="Voice name for edge-tts."),
    tts_rate: str = typer.Option(DEFAULT_EDGE_TTS_RATE, "--tts-rate", help="Speech rate for edge-tts."),
    tts_volume: str = typer.Option(DEFAULT_EDGE_TTS_VOLUME, "--tts-volume", help="Speech volume for edge-tts."),
    tts_pitch: str = typer.Option(DEFAULT_EDGE_TTS_PITCH, "--tts-pitch", help="Speech pitch for edge-tts."),
    tts_model: str | None = typer.Option(None, "--tts-model", help="Model name for the OpenAI TTS provider."),
    tts_language: str = typer.Option(DEFAULT_GTTS_LANGUAGE, "--tts-language", help="Language code for the gTTS provider."),
    tts_domain: str = typer.Option(DEFAULT_GTTS_DOMAIN, "--tts-domain", help="Top-level domain for the gTTS provider."),
    tts_api_base_url: str | None = typer.Option(None, "--tts-api-base-url", help="Override the OpenAI-compatible base URL for the OpenAI TTS provider."),
    fps: int = typer.Option(30, "--fps", min=1, help="Output frame rate."),
    width: int = typer.Option(1920, "--width", min=640, help="Output video width."),
    height: int = typer.Option(1080, "--height", min=360, help="Output video height."),
    font_path: Path | None = typer.Option(None, "--font-path", dir_okay=False, readable=True, resolve_path=True, help="Optional explicit font file used for Chinese text rendering."),
    watermark_text: str = typer.Option(DEFAULT_ONECLICK_WATERMARK, "--watermark-text", help="Intro watermark shown in the first 3 seconds."),
    visible_line_count: int = typer.Option(10, "--visible-line-count", min=4, max=16, help="Maximum number of wrapped text lines shown inside the glass card."),
) -> None:
    if normalize_tts_provider(tts_provider) == "silent":
        typer.echo("Note: --tts-provider silent generates silent audio with no audible narration.")
    final_path = build_oneclick_video(
        report,
        background_image,
        output_path=output_path,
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
        font_path=font_path,
        watermark_text=watermark_text,
        visible_line_count=visible_line_count,
    )
    typer.echo(f"One-click typewriter video complete: {final_path}")


@app.command("service-e2e")
def service_e2e(
    ticker: str = typer.Argument(..., help="Ticker symbol to analyze through the service."),
    analysis_date: str = typer.Argument(..., help="Analysis date in YYYY-MM-DD format."),
    service_base_url: str = typer.Option("http://127.0.0.1:8020", "--service-base-url", help="Base URL of the TradingAgents service."),
    request_id: str | None = typer.Option(None, "--request-id", help="Optional explicit request ID. A unique one is generated when omitted."),
    output_dir: Path | None = typer.Option(None, "--output-dir", file_okay=False, resolve_path=True, help="Directory where downloaded reports, video, and summary files will be written."),
    materials_dir: Path | None = typer.Option(None, "--materials-dir", file_okay=False, exists=True, resolve_path=True, help="Optional directory of local mp4/png/jpg/webp materials. Matching assets are preferred over HTML screenshots during rich rendering."),
    fetch_remote_materials_enabled: bool = typer.Option(False, "--fetch-remote-materials/--no-fetch-remote-materials", help="Download remote stock footage into the materials directory before rendering. Requires provider API keys and is never enabled by default."),
    remote_material_provider: list[str] | None = typer.Option(None, "--remote-material-provider", help=f"Repeat to choose remote material providers: {', '.join(REMOTE_MATERIAL_PROVIDERS)}."),
    remote_materials_per_shot: int = typer.Option(1, "--remote-materials-per-shot", min=1, max=3, help="Maximum number of remote materials to download for each shot when remote fetching is enabled."),
    llm_provider: str | None = typer.Option(None, "--llm-provider", help="Optional provider override for the submitted analysis job."),
    deep_think_llm: str | None = typer.Option(None, "--deep-think-llm", help="Optional deep-think model override for the submitted analysis job."),
    quick_think_llm: str | None = typer.Option(None, "--quick-think-llm", help="Optional quick-think model override for the submitted analysis job."),
    output_language: str = typer.Option("English", "--output-language", help="Requested report output language for the analysis job. English keeps zh translation eligible."),
    timeout_seconds: int = typer.Option(900, "--timeout-seconds", min=30, help="How long to wait for the service job to reach a terminal state."),
    poll_interval: float = typer.Option(5.0, "--poll-interval", min=0.5, help="Polling interval in seconds while waiting for the job result."),
    background_image: Path | None = typer.Option(None, "--background-image", dir_okay=False, readable=True, resolve_path=True, help="Optional fallback background image used if the richer package render falls back to oneclick. Defaults to assets/video/bg.jpg."),
    video_output: Path | None = typer.Option(None, "--video-output", "-o", resolve_path=True, help="Optional explicit output path for the rendered mp4."),
    target_minutes: float = typer.Option(7.25, "--target-minutes", min=6.0, max=8.0, help="Approximate target narration duration for the generated video package."),
    tts_provider: str = typer.Option(DEFAULT_VIDEO_TTS_PROVIDER, "--tts-provider", help=f"TTS provider: {', '.join(SUPPORTED_TTS_PROVIDERS)}."),
    tts_voice: str = typer.Option(DEFAULT_EDGE_TTS_VOICE, "--tts-voice", help="Voice name for edge-tts."),
    tts_rate: str = typer.Option(DEFAULT_EDGE_TTS_RATE, "--tts-rate", help="Speech rate for edge-tts."),
    tts_volume: str = typer.Option(DEFAULT_EDGE_TTS_VOLUME, "--tts-volume", help="Speech volume for edge-tts."),
    tts_pitch: str = typer.Option(DEFAULT_EDGE_TTS_PITCH, "--tts-pitch", help="Speech pitch for edge-tts."),
    tts_model: str | None = typer.Option(None, "--tts-model", help="Model name for the OpenAI TTS provider."),
    tts_language: str = typer.Option(DEFAULT_GTTS_LANGUAGE, "--tts-language", help="Language code for the gTTS provider."),
    tts_domain: str = typer.Option(DEFAULT_GTTS_DOMAIN, "--tts-domain", help="Top-level domain for the gTTS provider."),
    tts_api_base_url: str | None = typer.Option(None, "--tts-api-base-url", help="Override the OpenAI-compatible base URL for the OpenAI TTS provider."),
    fps: int = typer.Option(30, "--fps", min=1, help="Output video frame rate."),
    width: int = typer.Option(1920, "--width", min=640, help="Output video width."),
    height: int = typer.Option(1080, "--height", min=360, help="Output video height."),
    font_path: Path | None = typer.Option(None, "--font-path", dir_okay=False, readable=True, resolve_path=True, help="Optional explicit font file used for Chinese text rendering and hard subtitle burn-in."),
    burn_subtitles: bool = typer.Option(True, "--burn-subtitles/--no-burn-subtitles", help="Hard-burn subtitles into the final video when the richer package render is used."),
    background_music_path: Path | None = typer.Option(None, "--background-music-path", dir_okay=False, readable=True, resolve_path=True, help="Optional background music file mixed under narration. When omitted, the workflow auto-detects common bgm.* files when available."),
    background_music_volume: float = typer.Option(0.14, "--background-music-volume", min=0.0, max=1.0, help="Relative background music mix level."),
    watermark_text: str = typer.Option(DEFAULT_ONECLICK_WATERMARK, "--watermark-text", help="Intro watermark shown in the first 3 seconds when the workflow falls back to oneclick."),
    visible_line_count: int = typer.Option(10, "--visible-line-count", min=4, max=16, help="Maximum number of wrapped text lines shown inside the glass card."),
    upload_youtube: bool = typer.Option(False, "--upload-youtube/--no-upload-youtube", help="Upload the final video to YouTube after rendering."),
    title: str | None = typer.Option(None, "--title", help="Explicit YouTube title. Overrides the generated default when uploading."),
    description: str | None = typer.Option(None, "--description", help="Explicit YouTube description. Overrides the generated default when uploading."),
    description_file: Path | None = typer.Option(None, "--description-file", dir_okay=False, readable=True, resolve_path=True, help="Load the YouTube description from a text file."),
    tag: list[str] | None = typer.Option(None, "--tag", help="Repeat --tag to override the default YouTube tags when uploading."),
    privacy_status: str = typer.Option("unlisted", "--privacy-status", help=f"Upload privacy: {', '.join(sorted(YOUTUBE_PRIVACY_STATUSES))}."),
    category_id: str = typer.Option(DEFAULT_YOUTUBE_CATEGORY_ID, "--category-id", help="YouTube category ID. Defaults to 27 (Education)."),
    client_secrets: Path | None = typer.Option(None, "--client-secrets", dir_okay=False, resolve_path=True, help="Google OAuth client secrets JSON downloaded from Google Cloud Console."),
    token_path: Path | None = typer.Option(None, "--token-path", dir_okay=False, resolve_path=True, help="OAuth token file path. Defaults to ~/.config/tradingagents/youtube/oauth-token.json."),
    open_browser: bool = typer.Option(True, "--open-browser/--no-open-browser", help="Launch a browser for OAuth if a fresh login is required."),
    auth_flow: str = typer.Option("auto", "--auth-flow", help=f"OAuth flow: {', '.join(sorted(YOUTUBE_AUTH_FLOW_MODES))}."),
) -> None:
    if description is not None and description_file is not None:
        raise typer.BadParameter("Provide only one of --description or --description-file.")
    if normalize_tts_provider(tts_provider) == "silent":
        typer.echo("Note: --tts-provider silent generates silent audio with no audible narration.")

    description_text = description
    if description_file is not None:
        description_text = description_file.read_text(encoding="utf-8")

    result = run_service_e2e(
        service_base_url=service_base_url,
        ticker=ticker,
        analysis_date=analysis_date,
        request_id=request_id,
        output_dir=output_dir,
        materials_dir=materials_dir,
        fetch_remote_materials=fetch_remote_materials_enabled,
        remote_material_providers=_resolve_cli_remote_material_providers(remote_material_provider),
        remote_materials_per_shot=remote_materials_per_shot,
        llm_provider=llm_provider,
        deep_think_llm=deep_think_llm,
        quick_think_llm=quick_think_llm,
        output_language=output_language,
        timeout_seconds=timeout_seconds,
        poll_interval_seconds=poll_interval,
        background_image=background_image,
        video_output_path=video_output,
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
        font_path=font_path,
        burn_subtitles=burn_subtitles,
        background_music_path=background_music_path,
        background_music_volume=background_music_volume,
        watermark_text=watermark_text,
        visible_line_count=visible_line_count,
        upload_youtube=upload_youtube,
        youtube_title=title,
        youtube_description=description_text,
        youtube_tags=tag,
        privacy_status=privacy_status,
        category_id=category_id,
        client_secrets_path=client_secrets,
        token_path=token_path,
        open_browser=open_browser,
        auth_flow=auth_flow,
    )

    typer.echo(f"Request ID: {result.request_id}")
    typer.echo(f"Job ID: {result.job_id}")
    if result.final_action is not None:
        typer.echo(f"Final action: {result.final_action}")
    typer.echo(f"Output directory: {result.output_dir}")
    typer.echo(f"Render mode: {result.render_mode}")
    typer.echo(f"English report: {result.english_report_path}")
    typer.echo(f"Chinese report: {result.chinese_report_path}")
    typer.echo(f"Final video: {result.video_path}")
    if result.video_package_dir is not None:
        typer.echo(f"Video package: {result.video_package_dir}")
    if result.background_music_path is not None:
        typer.echo(f"Background music: {result.background_music_path}")
    if result.materials_dir is not None:
        typer.echo(f"Materials directory: {result.materials_dir}")
    if result.remote_materials_manifest_path is not None:
        typer.echo(f"Remote materials manifest: {result.remote_materials_manifest_path}")
        typer.echo(f"Remote materials downloaded: {result.remote_materials_downloaded_count}")
    typer.echo(f"Result URL: {result.report_urls.result}")
    typer.echo(f"English HTML URL: {result.report_urls.english_html}")
    typer.echo(f"Chinese HTML URL: {result.report_urls.chinese_html}")
    typer.echo(f"Summary file: {result.summary_path}")
    if result.youtube_video_id is not None:
        typer.echo(f"Uploaded video id: {result.youtube_video_id}")
        typer.echo(f"Watch URL: {result.youtube_watch_url}")
        typer.echo(f"Studio URL: {result.youtube_studio_url}")


@app.command("youtube-auth")
def youtube_auth(
    client_secrets: Path | None = typer.Option(None, "--client-secrets", dir_okay=False, resolve_path=True, help="Google OAuth client secrets JSON downloaded from Google Cloud Console."),
    token_path: Path | None = typer.Option(None, "--token-path", dir_okay=False, resolve_path=True, help="Where to store the OAuth token JSON. Defaults to ~/.config/tradingagents/youtube/oauth-token.json."),
    open_browser: bool = typer.Option(True, "--open-browser/--no-open-browser", help="Launch a browser for the local OAuth consent flow."),
    auth_flow: str = typer.Option("auto", "--auth-flow", help=f"OAuth flow: {', '.join(sorted(YOUTUBE_AUTH_FLOW_MODES))}."),
) -> None:
    secrets_path = resolve_client_secrets_path(client_secrets)
    resolved_token_path = resolve_token_path(token_path)
    resolved_auth_flow = normalize_youtube_auth_flow(auth_flow)
    authenticate_youtube(
        secrets_path,
        resolved_token_path,
        open_browser=open_browser,
        auth_flow=resolved_auth_flow,
        device_prompt_callback=_echo_youtube_device_prompt,
    )
    typer.echo(f"Stored YouTube OAuth token at: {resolved_token_path}")


@app.command("youtube-upload")
def youtube_upload(
    video_path: Path | None = typer.Option(None, "--video-path", dir_okay=False, readable=True, resolve_path=True, help="Path to the mp4 to upload."),
    package_dir: Path | None = typer.Option(None, "--package-dir", file_okay=False, resolve_path=True, help="Video package directory. Uses render/final-video.mp4 and youtube-metadata.md by default."),
    metadata_file: Path | None = typer.Option(None, "--metadata-file", dir_okay=False, readable=True, resolve_path=True, help="Optional youtube-metadata.md file. If omitted with --package-dir, the command uses package_dir/youtube-metadata.md when present."),
    title: str | None = typer.Option(None, "--title", help="Explicit YouTube title. Overrides metadata file title."),
    description: str | None = typer.Option(None, "--description", help="Explicit YouTube description. Overrides metadata file description."),
    description_file: Path | None = typer.Option(None, "--description-file", dir_okay=False, readable=True, resolve_path=True, help="Load the YouTube description from a text file."),
    tag: list[str] | None = typer.Option(None, "--tag", help="Repeat --tag to set YouTube tags. Overrides metadata file tags when provided."),
    privacy_status: str = typer.Option("private", "--privacy-status", help=f"Upload privacy: {', '.join(sorted(YOUTUBE_PRIVACY_STATUSES))}."),
    category_id: str = typer.Option(DEFAULT_YOUTUBE_CATEGORY_ID, "--category-id", help="YouTube category ID. Defaults to 27 (Education)."),
    language: str = typer.Option("zh-CN", "--language", help="Default language for the uploaded video metadata."),
    made_for_kids: bool = typer.Option(False, "--made-for-kids/--not-made-for-kids", help="Set the YouTube made-for-kids flag."),
    notify_subscribers: bool = typer.Option(False, "--notify-subscribers/--no-notify-subscribers", help="Notify subscribers after upload."),
    publish_at: str | None = typer.Option(None, "--publish-at", help="RFC3339 timestamp for scheduled publishing, for example 2026-04-09T12:00:00Z."),
    thumbnail_path: Path | None = typer.Option(None, "--thumbnail-path", dir_okay=False, readable=True, resolve_path=True, help="Optional custom thumbnail image to upload after the video upload succeeds."),
    client_secrets: Path | None = typer.Option(None, "--client-secrets", dir_okay=False, resolve_path=True, help="Google OAuth client secrets JSON downloaded from Google Cloud Console."),
    token_path: Path | None = typer.Option(None, "--token-path", dir_okay=False, resolve_path=True, help="OAuth token file path. Defaults to ~/.config/tradingagents/youtube/oauth-token.json."),
    open_browser: bool = typer.Option(True, "--open-browser/--no-open-browser", help="Launch a browser for OAuth if a fresh login is required."),
    auth_flow: str = typer.Option("auto", "--auth-flow", help=f"OAuth flow: {', '.join(sorted(YOUTUBE_AUTH_FLOW_MODES))}."),
) -> None:
    if (video_path is None) == (package_dir is None):
        raise typer.BadParameter("Provide exactly one of --video-path or --package-dir.")

    resolved_video_path = video_path
    resolved_metadata_path = metadata_file
    if package_dir is not None:
        resolved_package_dir = package_dir.expanduser().resolve()
        paths = resolve_package_paths(resolved_package_dir)
        resolved_video_path = paths.output_video_path
        if not resolved_video_path.is_file():
            raise typer.BadParameter(f"Final package video not found: {resolved_video_path}")
        if resolved_metadata_path is None:
            candidate_metadata_path = resolved_package_dir / "youtube-metadata.md"
            if candidate_metadata_path.is_file():
                resolved_metadata_path = candidate_metadata_path

    assert resolved_video_path is not None
    resolved_video_path = resolved_video_path.expanduser().resolve()
    if not resolved_video_path.is_file():
        raise typer.BadParameter(f"Video file not found: {resolved_video_path}")

    description_text = description
    if description_file is not None:
        description_text = description_file.read_text(encoding="utf-8")

    metadata = build_upload_metadata(
        video_path=resolved_video_path,
        metadata_path=resolved_metadata_path,
        title=title,
        description=description_text,
        tags=tag,
    )
    secrets_path = resolve_client_secrets_path(client_secrets)
    resolved_token_path = resolve_token_path(token_path)
    resolved_auth_flow = normalize_youtube_auth_flow(auth_flow)

    typer.echo(f"Uploading video: {resolved_video_path}")
    typer.echo(f"Title: {metadata.title}")
    if resolved_metadata_path is not None:
        typer.echo(f"Metadata source: {resolved_metadata_path}")

    progress_state = {"last_percent": -1}

    def _on_progress(progress: float) -> None:
        percent = int(progress * 100)
        if percent != progress_state["last_percent"]:
            progress_state["last_percent"] = percent
            typer.echo(f"Upload progress: {percent}%")

    result = upload_youtube_video(
        video_path=resolved_video_path,
        metadata=metadata,
        client_secrets_path=secrets_path,
        token_path=resolved_token_path,
        privacy_status=privacy_status,
        category_id=category_id,
        language=language,
        made_for_kids=made_for_kids,
        notify_subscribers=notify_subscribers,
        publish_at=publish_at,
        thumbnail_path=thumbnail_path,
        open_browser=open_browser,
        auth_flow=resolved_auth_flow,
        device_prompt_callback=_echo_youtube_device_prompt,
        progress_callback=_on_progress,
    )
    typer.echo(f"Uploaded video id: {result.video_id}")
    typer.echo(f"Watch URL: {result.video_url}")
    typer.echo(f"Studio URL: {result.studio_url}")


@app.command("youtube-update")
def youtube_update(
    video_id: str = typer.Option(..., "--video-id", help="Existing YouTube video id to update."),
    metadata_file: Path | None = typer.Option(None, "--metadata-file", dir_okay=False, readable=True, resolve_path=True, help="Optional youtube-metadata.md file to use as the metadata source."),
    title: str | None = typer.Option(None, "--title", help="Explicit YouTube title. Overrides metadata file title."),
    description: str | None = typer.Option(None, "--description", help="Explicit YouTube description. Overrides metadata file description."),
    description_file: Path | None = typer.Option(None, "--description-file", dir_okay=False, readable=True, resolve_path=True, help="Load the YouTube description from a text file."),
    tag: list[str] | None = typer.Option(None, "--tag", help="Repeat --tag to set YouTube tags. Overrides metadata file tags when provided."),
    privacy_status: str | None = typer.Option(None, "--privacy-status", help=f"Optional privacy override: {', '.join(sorted(YOUTUBE_PRIVACY_STATUSES))}."),
    category_id: str | None = typer.Option(None, "--category-id", help="Optional category override. Preserves the current category when omitted."),
    language: str | None = typer.Option(None, "--language", help="Optional metadata language override. Preserves the current language when omitted."),
    thumbnail_path: Path | None = typer.Option(None, "--thumbnail-path", dir_okay=False, readable=True, resolve_path=True, help="Optional custom thumbnail image to upload after the metadata update succeeds."),
    client_secrets: Path | None = typer.Option(None, "--client-secrets", dir_okay=False, resolve_path=True, help="Google OAuth client secrets JSON downloaded from Google Cloud Console."),
    token_path: Path | None = typer.Option(None, "--token-path", dir_okay=False, resolve_path=True, help="OAuth token file path. Defaults to ~/.config/tradingagents/youtube/oauth-token.json."),
    open_browser: bool = typer.Option(True, "--open-browser/--no-open-browser", help="Launch a browser for OAuth if a fresh login is required."),
    auth_flow: str = typer.Option("auto", "--auth-flow", help=f"OAuth flow: {', '.join(sorted(YOUTUBE_AUTH_FLOW_MODES))}."),
) -> None:
    description_text = description
    if description_file is not None:
        description_text = description_file.read_text(encoding="utf-8")

    metadata = build_update_metadata(
        metadata_path=metadata_file,
        title=title,
        description=description_text,
        tags=tag,
    )
    secrets_path = resolve_client_secrets_path(client_secrets)
    resolved_token_path = resolve_token_path(token_path)
    resolved_auth_flow = normalize_youtube_auth_flow(auth_flow)

    typer.echo(f"Updating video: {video_id}")
    if metadata.title is not None:
        typer.echo(f"New title: {metadata.title}")
    if metadata_file is not None:
        typer.echo(f"Metadata source: {metadata_file}")

    result = update_youtube_video(
        video_id=video_id,
        metadata=metadata,
        client_secrets_path=secrets_path,
        token_path=resolved_token_path,
        privacy_status=privacy_status,
        category_id=category_id,
        language=language,
        thumbnail_path=thumbnail_path,
        open_browser=open_browser,
        auth_flow=resolved_auth_flow,
        device_prompt_callback=_echo_youtube_device_prompt,
    )
    typer.echo(f"Updated video id: {result.video_id}")
    typer.echo(f"Watch URL: {result.video_url}")
    typer.echo(f"Studio URL: {result.studio_url}")


def main() -> None:
    app()


if __name__ == "__main__":
    main()