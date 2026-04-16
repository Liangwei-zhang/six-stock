import logging
from pathlib import Path

from tradingagents.video.oneclick import DEFAULT_ONECLICK_WATERMARK, resolve_default_background_image_path
from tradingagents.video.workflow import build_report_video
from tradingagents.video.youtube import (
    YouTubeUploadMetadata,
    resolve_client_secrets_path,
    resolve_token_path,
    upload_youtube_video,
)

logger = logging.getLogger(__name__)


__all__ = ["generate_and_publish_stock_video"]


def generate_and_publish_stock_video(
    ticker: str,
    report_path: Path,
    output_mp4_path: Path,
    title: str,
    description: str,
    bg_image_path: Path | None = None,
    materials_dir: Path | None = None,
    fetch_remote_materials: bool = False,
    remote_material_providers: str | list[str] | tuple[str, ...] | None = None,
    remote_materials_per_shot: int = 1,
    language: str = "zh-CN",
    privacy_status: str = "unlisted",
    client_secrets_path: Path | None = None,
    token_path: Path | None = None,
    open_browser: bool = True,
    auth_flow: str = "auto",
) -> str:
    resolved_report_path = report_path.expanduser().resolve()
    resolved_output_path = output_mp4_path.expanduser().resolve()
    resolved_bg_image_path = (
        bg_image_path.expanduser().resolve()
        if bg_image_path is not None
        else resolve_default_background_image_path()
    )

    logger.info(f"[{ticker}] 开始生成股票分析视频: {report_path.name}")

    video_build = build_report_video(
        resolved_report_path,
        output_path=resolved_output_path,
        mode="auto",
        materials_dir=materials_dir,
        fetch_remote_materials_enabled=fetch_remote_materials,
        remote_material_providers=remote_material_providers,
        remote_materials_per_shot=remote_materials_per_shot,
        background_image=resolved_bg_image_path,
        watermark_text=DEFAULT_ONECLICK_WATERMARK,
    )
    final_video_path = video_build.output_video_path

    logger.info(
        f"[{ticker}] 视频生成完毕: {final_video_path}，渲染模式: {video_build.mode}，素材目录: {video_build.materials_dir or '无'}，远端素材下载: {video_build.remote_materials_downloaded_count}，准备上传至 YouTube..."
    )

    upload_result = upload_youtube_video(
        video_path=final_video_path,
        metadata=YouTubeUploadMetadata(
            title=title,
            description=description,
            tags=(ticker, "美股", "AI分析", "TradingAgents", "股票分析"),
        ),
        client_secrets_path=resolve_client_secrets_path(client_secrets_path),
        token_path=resolve_token_path(token_path),
        privacy_status=privacy_status,
        language=language,
        open_browser=open_browser,
        auth_flow=auth_flow,
    )

    logger.info(f"[{ticker}] YouTube 上传成功! Video ID: {upload_result.video_id}")
    return upload_result.video_id
