import tempfile
import unittest
from pathlib import Path

from tradingagents.video.youtube import (
    YouTubeMetadataPatch,
    _token_file_has_required_scopes,
    build_update_metadata,
    build_upload_metadata,
    default_youtube_token_path,
    normalize_youtube_auth_flow,
    normalize_publish_at,
    parse_youtube_metadata_markdown,
    sanitize_youtube_description,
    validate_update_metadata,
    validate_upload_metadata,
    YouTubeUploadMetadata,
)


SAMPLE_YOUTUBE_METADATA = """# ORCL YouTube 元数据建议

## 标题

ORCL 深度分析：为什么这份报告更接近卖出而不是抄底

## 缩略图文案

别急着抄底 ORCL

## 描述

这是一段描述。
00:00 开场
00:30 决策摘要

## 标签建议

- ORCL
- 美股
- AI 分析
"""


class VideoYouTubeTests(unittest.TestCase):
    def test_parse_youtube_metadata_markdown_extracts_title_description_and_tags(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            metadata_path = Path(temp_dir) / "youtube-metadata.md"
            metadata_path.write_text(SAMPLE_YOUTUBE_METADATA, encoding="utf-8")

            metadata = parse_youtube_metadata_markdown(metadata_path)

        self.assertEqual(metadata.title, "ORCL 深度分析：为什么这份报告更接近卖出而不是抄底")
        self.assertIn("这是一段描述", metadata.description)
        self.assertEqual(metadata.tags, ("ORCL", "美股", "AI 分析"))

    def test_build_upload_metadata_allows_cli_overrides(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            metadata_path = Path(temp_dir) / "youtube-metadata.md"
            video_path = Path(temp_dir) / "final-video.mp4"
            metadata_path.write_text(SAMPLE_YOUTUBE_METADATA, encoding="utf-8")
            video_path.write_bytes(b"mp4")

            metadata = build_upload_metadata(
                video_path=video_path,
                metadata_path=metadata_path,
                title="自定义标题",
                description="自定义描述",
                tags=["自定义标签", "ORCL"],
            )

        self.assertEqual(metadata.title, "自定义标题")
        self.assertEqual(metadata.description, "自定义描述")
        self.assertEqual(metadata.tags, ("自定义标签", "ORCL"))

    def test_build_update_metadata_uses_markdown_defaults_and_overrides(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            metadata_path = Path(temp_dir) / "youtube-metadata.md"
            metadata_path.write_text(SAMPLE_YOUTUBE_METADATA, encoding="utf-8")

            metadata = build_update_metadata(
                metadata_path=metadata_path,
                description="更新后的描述",
                tags=["ORCL", "甲骨文"],
            )

        self.assertEqual(metadata.title, "ORCL 深度分析：为什么这份报告更接近卖出而不是抄底")
        self.assertEqual(metadata.description, "更新后的描述")
        self.assertEqual(metadata.tags, ("ORCL", "甲骨文"))

    def test_validate_update_metadata_allows_partial_patch(self):
        metadata = validate_update_metadata(YouTubeMetadataPatch(description="只更新描述"))
        self.assertIsNone(metadata.title)
        self.assertEqual(metadata.description, "只更新描述")
        self.assertIsNone(metadata.tags)

    def test_sanitize_youtube_description_removes_zero_width_chars_and_arrows(self):
        sanitized = sanitize_youtube_description(
            "英文研报生成 -> 中文研报生成 -> YouTube 上传。\u200b\n\n\n用于联调。"
        )

        self.assertEqual(
            sanitized,
            "英文研报生成 - 中文研报生成 - YouTube 上传。\n\n用于联调。",
        )

    def test_validate_upload_metadata_sanitizes_description(self):
        metadata = validate_upload_metadata(
            YouTubeUploadMetadata(
                title="测试标题",
                description="链路验证 -> 上传。\u200b",
                tags=("IVN",),
            )
        )

        self.assertEqual(metadata.description, "链路验证 - 上传。")

    def test_token_scope_helper_requires_all_requested_scopes(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            token_path = Path(temp_dir) / "oauth-token.json"
            token_path.write_text(
                '{"scopes": ["https://www.googleapis.com/auth/youtube.upload"]}',
                encoding="utf-8",
            )

            self.assertFalse(
                _token_file_has_required_scopes(
                    token_path,
                    (
                        "https://www.googleapis.com/auth/youtube.upload",
                        "https://www.googleapis.com/auth/youtube.force-ssl",
                    ),
                )
            )

    def test_normalize_publish_at_converts_to_utc_z_suffix(self):
        self.assertEqual(normalize_publish_at("2026-04-08T20:30:00+08:00"), "2026-04-08T12:30:00Z")

    def test_default_youtube_token_path_uses_tradingagents_config_dir(self):
        token_path = default_youtube_token_path()
        self.assertEqual(token_path.name, "oauth-token.json")
        self.assertIn("tradingagents", str(token_path))

    def test_normalize_youtube_auth_flow_accepts_known_modes(self):
        self.assertEqual(normalize_youtube_auth_flow("device"), "device")
        self.assertEqual(normalize_youtube_auth_flow("LOCAL-SERVER"), "local-server")

    def test_normalize_youtube_auth_flow_rejects_unknown_mode(self):
        with self.assertRaises(ValueError):
            normalize_youtube_auth_flow("console")


if __name__ == "__main__":
    unittest.main()