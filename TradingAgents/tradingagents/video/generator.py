from __future__ import annotations

from dataclasses import asdict, dataclass
from pathlib import Path
import json
import os
import re
from typing import Any
from urllib.parse import quote

from tradingagents.common.env import load_project_dotenv
from tradingagents.contracts.report_bundle import (
    REPORT_BUNDLE_MANIFEST_FILENAME,
    REPORT_MARKDOWN_FILENAME,
    REPORT_REFINED_MARKDOWN_FILENAME,
    REPORT_ZH_MARKDOWN_FILENAME,
    load_report_bundle_manifest,
)
from tradingagents.reports.artifacts import render_markdown_document_html


load_project_dotenv()


KNOWN_REPORT_SECTIONS = {
    "执行决策": "executive_decision",
    "Executive Decision": "executive_decision",
    "市场报告": "market_report",
    "Market Report": "market_report",
    "情绪报告": "sentiment_report",
    "Sentiment Report": "sentiment_report",
    "新闻报告": "news_report",
    "News Report": "news_report",
    "基本面报告": "fundamentals_report",
    "Fundamentals Report": "fundamentals_report",
    "投资计划": "investment_plan",
    "Investment Plan": "investment_plan",
    "交易员计划": "trader_plan",
    "Trader Plan": "trader_plan",
    "最终决策": "final_decision",
    "Final Decision": "final_decision",
    "投资辩论": "investment_debate",
    "Investment Debate": "investment_debate",
    "风险辩论": "risk_debate",
    "Risk Debate": "risk_debate",
    "投资计划与辩论整合": "integrated_plan",
}

SECTION_DISPLAY_NAMES = {
    "executive_decision": "执行决策",
    "market_report": "市场报告",
    "sentiment_report": "情绪报告",
    "news_report": "新闻报告",
    "fundamentals_report": "基本面报告",
    "investment_plan": "投资计划",
    "trader_plan": "交易员计划",
    "final_decision": "最终决策",
    "investment_debate": "投资辩论",
    "risk_debate": "风险辩论",
    "integrated_plan": "投资计划与辩论整合",
}

METADATA_KEY_MAP = {
    "request id": "request_id",
    "job id": "job_id",
    "status": "status",
    "状态": "status",
    "ticker": "ticker",
    "股票代码": "ticker",
    "analysis date": "analysis_date",
    "分析日期": "analysis_date",
    "finished at": "finished_at",
    "完成时间": "finished_at",
    "duration ms": "duration_ms",
    "耗时 ms": "duration_ms",
    "provider": "provider",
    "deep model": "deep_model",
    "深度模型": "deep_model",
    "quick model": "quick_model",
    "快速模型": "quick_model",
    "final action": "final_action",
    "最终动作": "final_action",
}

SCENE_DURATIONS = [35, 55, 70, 65, 60, 70, 50, 30]
YOUTUBE_DISCLAIMER_LINES = [
    "本视频仅用于教育、研究与信息分享，不构成任何投资建议、证券推介、收益承诺或交易邀约。",
    "本视频内容由 AI 辅助生成，可能存在延迟、遗漏或错误，请以公司公告、交易所披露和官方财报为准。",
    "市场有风险，投资需谨慎，任何投资决策请独立判断并自行承担风险。",
]
_TABLE_SEPARATOR_RE = re.compile(r"^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$")
_HR_RE = re.compile(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$")


@dataclass(frozen=True)
class SceneShot:
    shot_index: int
    label: str
    capture_anchor: str
    capture_mode: str
    camera_profile: str
    camera_move: str
    crop_bias: str
    motion_strength: float
    duration_weight: float
    focus_targets: list[str]
    overlay_lines: list[str]


@dataclass(frozen=True)
class VideoScene:
    index: int
    title: str
    duration_seconds: int
    objective: str
    source_sections: list[str]
    capture_anchor: str
    capture_mode: str
    camera_profile: str
    camera_move: str
    crop_bias: str
    motion_strength: float
    focus_targets: list[str]
    screen_items: list[str]
    visual_direction: list[str]
    narration: str
    shots: list[SceneShot]


@dataclass(frozen=True)
class ReportVideoPackage:
    report_title: str
    ticker: str
    language: str
    source_report_path: str
    request_id: str | None
    html_report_url: str | None
    target_duration_seconds: int
    shot_density: str
    render_template: str
    youtube_title: str
    youtube_description: str
    thumbnail_hook: str
    scenes: list[VideoScene]


@dataclass(frozen=True)
class ResolvedReportSource:
    input_path: Path
    report_path: Path
    bundle_dir: Path | None
    manifest: dict[str, Any] | None


def build_report_video_package(
    report_path: str | Path,
    *,
    service_base_url: str | None = None,
    target_duration_seconds: int = 435,
    shot_density: str = "detailed",
    render_template: str = "editorial_v1",
) -> ReportVideoPackage:
    resolved_source = _resolve_report_source(report_path)
    path = resolved_source.report_path
    markdown = path.read_text(encoding="utf-8")
    title = _extract_first_heading(markdown) or path.stem
    metadata = _parse_metadata(markdown)
    _apply_manifest_metadata_defaults(metadata, resolved_source.manifest)
    sections = _parse_known_sections(markdown)
    normalized_shot_density = shot_density.strip().lower()
    if normalized_shot_density not in {"standard", "detailed"}:
        raise ValueError("shot_density must be one of: standard, detailed")

    ticker = metadata.get("ticker") or _extract_ticker_from_title(title) or "REPORT"
    request_id = metadata.get("request_id")
    base_url = service_base_url or _infer_service_base_url()
    html_report_url = _build_html_report_url(request_id, base_url) if request_id and base_url else None

    facts = _extract_report_facts(markdown=markdown, sections=sections, metadata=metadata)
    if resolved_source.manifest is not None and not facts.get("final_action"):
        manifest_final_action = str(resolved_source.manifest.get("finalAction") or "").strip()
        if manifest_final_action:
            facts["final_action"] = manifest_final_action
    scenes = _build_scenes(
        title=title,
        ticker=ticker,
        sections=sections,
        metadata=metadata,
        facts=facts,
        shot_density=normalized_shot_density,
    )

    total_duration = sum(scene.duration_seconds for scene in scenes)
    youtube_title = _build_youtube_title(ticker=ticker, facts=facts)
    youtube_description = _build_youtube_description(
        ticker=ticker,
        title=title,
        html_report_url=html_report_url,
        scenes=scenes,
    )

    return ReportVideoPackage(
        report_title=title,
        ticker=ticker,
        language="zh-CN",
        source_report_path=str(path),
        request_id=request_id,
        html_report_url=html_report_url,
        target_duration_seconds=total_duration or target_duration_seconds,
        shot_density=normalized_shot_density,
        render_template=render_template,
        youtube_title=youtube_title,
        youtube_description=youtube_description,
        thumbnail_hook=_build_thumbnail_hook(facts),
        scenes=scenes,
    )


def _resolve_report_source(report_path: str | Path) -> ResolvedReportSource:
    input_path = Path(report_path).expanduser().resolve()
    bundle_manifest = None
    bundle_dir = None

    if input_path.is_dir():
        candidate_manifest_path = input_path / REPORT_BUNDLE_MANIFEST_FILENAME
        if candidate_manifest_path.is_file():
            bundle_manifest = load_report_bundle_manifest(candidate_manifest_path)
            bundle_dir = input_path
    elif input_path.is_file() and input_path.name == REPORT_BUNDLE_MANIFEST_FILENAME:
        bundle_manifest = load_report_bundle_manifest(input_path)
        bundle_dir = input_path.parent

    if bundle_manifest is None or bundle_dir is None:
        return ResolvedReportSource(
            input_path=input_path,
            report_path=input_path,
            bundle_dir=None,
            manifest=None,
        )

    report_file = _resolve_bundle_report_path(bundle_dir=bundle_dir, manifest=bundle_manifest)
    return ResolvedReportSource(
        input_path=input_path,
        report_path=report_file,
        bundle_dir=bundle_dir,
        manifest=bundle_manifest,
    )


def _resolve_bundle_report_path(*, bundle_dir: Path, manifest: dict[str, Any]) -> Path:
    documents = manifest.get("documents")
    if isinstance(documents, dict):
        for key in ("translatedMarkdown", "refinedReportMarkdown", "reportMarkdown"):
            entry = documents.get(key)
            if not isinstance(entry, dict):
                continue
            raw_path = str(entry.get("path") or "").strip()
            if not raw_path:
                continue
            candidate_path = Path(raw_path).expanduser()
            if not candidate_path.is_absolute():
                candidate_path = (bundle_dir / candidate_path).resolve()
            if candidate_path.is_file():
                return candidate_path

    for filename in (
        REPORT_ZH_MARKDOWN_FILENAME,
        REPORT_REFINED_MARKDOWN_FILENAME,
        REPORT_MARKDOWN_FILENAME,
    ):
        candidate_path = bundle_dir / filename
        if candidate_path.is_file():
            return candidate_path.resolve()

    raise FileNotFoundError(
        f"report bundle does not contain a readable markdown report: {bundle_dir}"
    )


def _apply_manifest_metadata_defaults(metadata: dict[str, str], manifest: dict[str, Any] | None) -> None:
    if manifest is None:
        return

    defaults = {
        "request_id": manifest.get("requestId"),
        "job_id": manifest.get("jobId"),
        "status": manifest.get("status"),
        "ticker": manifest.get("ticker"),
        "analysis_date": manifest.get("analysisDate"),
        "final_action": manifest.get("finalAction"),
    }
    for key, value in defaults.items():
        normalized_value = str(value or "").strip()
        if normalized_value and not metadata.get(key):
            metadata[key] = normalized_value


def write_report_video_package(
    package: ReportVideoPackage,
    output_dir: str | Path,
) -> dict[str, Path]:
    destination = Path(output_dir).expanduser().resolve()
    destination.mkdir(parents=True, exist_ok=True)

    files = {
        "storyboard": destination / "storyboard-zh.md",
        "narration": destination / "narration-zh.md",
        "manifest": destination / "scene-manifest.json",
        "captions": destination / "captions-zh.srt",
        "youtube": destination / "youtube-metadata.md",
        "production_plan": destination / "production-plan.md",
        "html_snapshot": destination / "report-view.html",
        "presenter_overlay": destination / "presenter-overlay.json",
    }

    (destination / "presenter").mkdir(parents=True, exist_ok=True)
    files["storyboard"].write_text(_render_storyboard_markdown(package), encoding="utf-8")
    files["narration"].write_text(_render_narration_markdown(package), encoding="utf-8")
    files["manifest"].write_text(_render_scene_manifest_json(package), encoding="utf-8")
    files["captions"].write_text(_render_srt(package), encoding="utf-8")
    files["youtube"].write_text(_render_youtube_metadata(package), encoding="utf-8")
    files["production_plan"].write_text(_render_production_plan(package), encoding="utf-8")
    files["html_snapshot"].write_text(_render_local_html_snapshot(package), encoding="utf-8")
    files["presenter_overlay"].write_text(_render_presenter_overlay_template_json(), encoding="utf-8")
    return files


def _extract_first_heading(markdown: str) -> str | None:
    match = re.search(r"^#\s+(.+)$", markdown, re.MULTILINE)
    return match.group(1).strip() if match else None


def _extract_ticker_from_title(title: str) -> str | None:
    match = re.search(r"\b([A-Z]{1,6})\b", title)
    return match.group(1) if match else None


def _parse_metadata(markdown: str) -> dict[str, str]:
    metadata: dict[str, str] = {}
    lines = markdown.splitlines()
    for line in lines[1:40]:
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("## ") and stripped[3:].strip() in KNOWN_REPORT_SECTIONS:
            break
        match = re.match(r"^-\s+([^:：]+)[:：]\s*(.+)$", stripped)
        if not match:
            continue
        raw_key = match.group(1).strip().lower()
        value = match.group(2).strip()
        normalized_key = METADATA_KEY_MAP.get(raw_key, raw_key.replace(" ", "_"))
        metadata[normalized_key] = value
    return metadata


def _parse_known_sections(markdown: str) -> dict[str, str]:
    sections: dict[str, list[str]] = {}
    current_key: str | None = None

    for line in markdown.splitlines():
        heading_match = re.match(r"^##\s+(.+)$", line)
        if heading_match:
            heading = heading_match.group(1).strip()
            section_key = KNOWN_REPORT_SECTIONS.get(heading)
            if section_key is not None:
                current_key = section_key
                sections[current_key] = []
                continue

        if current_key is not None:
            sections[current_key].append(line)

    return {key: "\n".join(value).strip() for key, value in sections.items()}


def _infer_service_base_url() -> str | None:
    host = os.getenv("TRADINGAGENTS_SERVICE_HOST", "127.0.0.1").strip() or "127.0.0.1"
    port = os.getenv("TRADINGAGENTS_SERVICE_PORT", "8020").strip() or "8020"
    if host in {"0.0.0.0", "::"}:
        host = "127.0.0.1"
    if not port.isdigit():
        return None
    return f"http://{host}:{port}"


def _build_html_report_url(request_id: str, base_url: str) -> str:
    encoded_request_id = quote(request_id, safe="")
    return f"{base_url}/jobs/by-request/{encoded_request_id}/report?lang=zh&format=html"


def _extract_report_facts(
    *,
    markdown: str,
    sections: dict[str, str],
    metadata: dict[str, str],
) -> dict[str, str]:
    executive = sections.get("executive_decision", "")
    market = sections.get("market_report", "")
    sentiment = sections.get("sentiment_report", "")
    news = sections.get("news_report", "")
    fundamentals = sections.get("fundamentals_report", "")
    investment_plan = sections.get("investment_plan", "")
    integrated = sections.get("integrated_plan", "")
    current_price = _ensure_dollar_prefix(
        _pick_first_nonempty(
            _extract_regex(market, [r"当前价格[:：]\**\$?([0-9.]+)", r"Current Price[:：]\**\$?([0-9.]+)"]),
            _extract_table_value(market, "价格"),
            _extract_table_value(market, "当前价格"),
        )
    ) or "当前价位"
    fifty_sma = _pick_first_nonempty(
        _extract_table_price_value(market, "50 SMA"),
        _extract_table_value(market, "50 SMA"),
        _extract_regex(market, [r"50 SMA\s*\((\$?[0-9.]+)", r"50 SMA[:：]\s*(\$?[0-9.]+)"]),
    ) or "关键中期均线"
    two_hundred_sma = _pick_first_nonempty(
        _extract_table_price_value(market, "200 SMA"),
        _extract_table_value(market, "200 SMA"),
        _extract_regex(market, [r"200 SMA\s*\((\$?[0-9.]+)", r"200 SMA[:：]\s*(\$?[0-9.]+)"]),
    ) or "关键长期均线"
    macd = _pick_first_nonempty(
        _extract_table_value(market, "MACD"),
        _extract_regex(market, [r"MACD[^\n]*[:：]\s*([-0-9.]+)"]),
    ) or "未明确"
    rsi = _pick_first_nonempty(
        _extract_table_value(market, "RSI"),
        _extract_table_value(market, "RSI (14)"),
        _extract_regex(market, [r"RSI[^\n]*[:：]\s*([0-9.]+)"]),
    ) or "未明确"
    support_1 = _pick_first_nonempty(
        _extract_table_price_value(market, "即时支撑"),
        _extract_table_price_value(market, "支撑 1"),
        _extract_table_price_value(market, "Support 1"),
        _extract_table_value(market, "即时支撑"),
        _extract_table_value(market, "支撑 1"),
        _extract_table_value(market, "Support 1"),
    ) or "关键支撑"
    support_2 = _pick_first_nonempty(
        _extract_table_price_value(market, "强支撑"),
        _extract_table_price_value(market, "支撑 2"),
        _extract_table_price_value(market, "Support 2"),
        _extract_table_value(market, "强支撑"),
        _extract_table_value(market, "支撑 2"),
        _extract_table_value(market, "Support 2"),
    ) or support_1
    support_3 = _pick_first_nonempty(
        _extract_table_price_value(market, "主要支撑"),
        _extract_table_price_value(market, "支撑 3"),
        _extract_table_price_value(market, "Support 3"),
        _extract_table_value(market, "主要支撑"),
        _extract_table_value(market, "支撑 3"),
        _extract_table_value(market, "Support 3"),
    ) or support_2
    resistance_1 = _pick_first_nonempty(
        _extract_table_price_value(market, "即时阻力"),
        _extract_table_price_value(market, "阻力 1"),
        _extract_table_price_value(market, "Resistance 1"),
        _extract_table_value(market, "即时阻力"),
        _extract_table_value(market, "阻力 1"),
        _extract_table_value(market, "Resistance 1"),
    ) or "关键阻力"
    resistance_2 = _pick_first_nonempty(
        _extract_table_price_value(market, "中级阻力"),
        _extract_table_price_value(market, "阻力 2"),
        _extract_table_price_value(market, "Resistance 2"),
        _extract_table_value(market, "中级阻力"),
        _extract_table_value(market, "阻力 2"),
        _extract_table_value(market, "Resistance 2"),
    ) or resistance_1
    resistance_3 = _pick_first_nonempty(
        _extract_table_price_value(market, "强阻力"),
        _extract_table_price_value(market, "阻力 3"),
        _extract_table_price_value(market, "Resistance 3"),
        _extract_table_value(market, "强阻力"),
        _extract_table_value(market, "阻力 3"),
        _extract_table_value(market, "Resistance 3"),
    ) or resistance_2
    manager_rating = _pick_first_nonempty(
        _extract_action_label_from_text(executive),
        _extract_action_label_from_text(investment_plan),
        _extract_action_label_from_text(sections.get("final_decision", "")),
    ) or "HOLD（持有）"
    technical_action = _pick_first_nonempty(
        _extract_action_label_from_text(
            _extract_regex(market, [r"最终交易建议[:：]\**([^*\n]+)\**", r"交易建议[:：]\s*([^\n]+)"]) or ""
        ),
        "SELL（卖出）" if re.search(r"看跌|bearish|下行趋势|熊市", market, re.IGNORECASE) else None,
    ) or "HOLD（持有）"
    position_strategy = _pick_first_nonempty(
        _extract_regex(executive, [r"(?:仓位策略|Position strategy|Position sizing)[:：]\**\s*([^\n]+)"]),
        _extract_regex(executive, [r"do not add new capital[^.\n]*", r"hold what you have[^.\n]*"]),
        _extract_regex(investment_plan, [r"减少仓位规模[^。\n]*", r"避免在当前水平激进买入[^。\n]*"]),
    ) or "先保持现有仓位，等待更多确认"
    entry_plan = _pick_first_nonempty(
        _extract_regex(executive, [r"(?:建仓方式|Conditional entry)[:：]\**\s*([^\n]+)"]),
        _extract_regex(executive + "\n" + investment_plan, [r"re-enter at [^.\n]+", r"wait for[^.\n]+confirmation[^.\n]*"]),
        _extract_regex(investment_plan, [r"考虑在显著回调至[^。\n]*", r"等待确认[^。\n]*"]),
    ) or "等待更清晰的价格或趋势确认后再行动"
    stop_loss = _pick_first_nonempty(
        _extract_regex(executive + "\n" + market, [r"(?:止损|Stop-loss level|止损水平)[:：]\**\s*([^\n]+)"]),
        _extract_regex(market, [r"激进[:：]\s*([^\n]+)", r"中等[:：]\s*([^\n]+)", r"保守[:：]\s*([^\n]+)"]),
        support_2,
        support_3,
    ) or "关键支撑下方"
    upside_target = _pick_first_nonempty(
        _extract_regex(executive + "\n" + sentiment, [r"(?:目标上行|目标价|Consensus target price|共识目标价)[:：]\**\s*([^\n]+)"]),
        _build_price_band(resistance_1, resistance_2, resistance_3),
    ) or "主要阻力区"
    catalyst_lines = _extract_highlight_points(
        _extract_subsection(market, ["需关注的关键催化剂", "Key Catalysts"])
        or _extract_subsection(sentiment, ["关键进展", "Key Developments"]),
        limit=3,
    )

    facts = {
        "final_action": metadata.get("final_action", "BUY"),
        "manager_rating": manager_rating,
        "stop_loss": stop_loss,
        "upside_target": upside_target,
        "entry_plan": entry_plan,
        "position_strategy": position_strategy,
        "technical_action": technical_action,
        "current_price": current_price,
        "fifty_sma": fifty_sma,
        "two_hundred_sma": two_hundred_sma,
        "macd": macd,
        "rsi": rsi,
        "support_1": support_1,
        "support_2": support_2,
        "support_3": support_3,
        "resistance_1": resistance_1,
        "resistance_2": resistance_2,
        "resistance_3": resistance_3,
        "pe_ratio": _pick_first_nonempty(_extract_table_value(fundamentals, "PE Ratio（TTM）"), _extract_table_value(fundamentals, "PE Ratio")) or "未明确",
        "forward_pe": _pick_first_nonempty(_extract_table_value(fundamentals, "Forward PE"), _extract_table_value(fundamentals, "远期市盈率")) or "未明确",
        "cash_position": _pick_first_nonempty(_extract_table_value(fundamentals, "Cash Position"), _extract_table_value(fundamentals, "Cash & ST Investments"), _extract_table_value(fundamentals, "现金")) or "未明确",
        "free_cash_flow": _pick_first_nonempty(_extract_table_value(fundamentals, "Free Cash Flow"), _extract_table_value(fundamentals, "自由现金流")) or "未明确",
        "market_cap": _pick_first_nonempty(_extract_table_value(fundamentals, "市值"), _extract_table_value(fundamentals, "Market Cap")) or "未明确",
        "debt_to_equity": _pick_first_nonempty(_extract_table_value(fundamentals, "Debt/Equity"), _extract_table_value(fundamentals, "债务权益比")) or "未明确",
        "gross_margin": _extract_regex(fundamentals + "\n" + executive, [r"([0-9]+(?:\.[0-9]+)?%)\s*毛利率", r"毛利率[^\n]*?([0-9]+(?:\.[0-9]+)?%)"]) or "未明确",
        "sentiment_summary": _extract_primary_point(sentiment, "情绪面显示市场预期仍然存在明显分歧。"),
        "news_summary": _extract_primary_point(news, "新闻面仍在围绕公司执行、行业节奏和估值预期展开。"),
        "fundamentals_summary": _extract_primary_point(fundamentals, "基本面同时给出了估值压力与资产质量信号。"),
        "integrated_summary": _extract_primary_point(integrated or investment_plan or executive, "最终策略更偏向等待证据，而不是立即放大仓位。"),
        "catalysts": "；".join(catalyst_lines) if catalyst_lines else "财报、行业情绪和关键业务进展",
    }
    facts["support_band"] = _build_price_band(facts["support_1"], facts["support_2"], facts["support_3"])
    facts["resistance_band"] = _build_price_band(facts["resistance_1"], facts["resistance_2"], facts["resistance_3"])
    return facts


def _extract_regex(text: str, patterns: list[str]) -> str | None:
    for pattern in patterns:
        match = re.search(pattern, text, re.IGNORECASE | re.MULTILINE)
        if match:
            return match.group(1).strip() if match.groups() else match.group(0).strip()
    return None


def _extract_table_value(text: str, label: str) -> str | None:
    normalized_label = label.strip().lower()
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped.startswith("|") or _TABLE_SEPARATOR_RE.match(stripped):
            continue
        cells = [cell.replace("**", "").strip() for cell in stripped.strip("|").split("|")]
        for index, cell in enumerate(cells[:-1]):
            if cell.lower() == normalized_label:
                return cells[index + 1].strip() or None
    return None


def _extract_table_price_value(text: str, label: str) -> str | None:
    normalized_label = label.strip().lower()
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped.startswith("|") or _TABLE_SEPARATOR_RE.match(stripped):
            continue
        cells = [cell.replace("**", "").strip() for cell in stripped.strip("|").split("|")]
        for index, cell in enumerate(cells):
            if cell.lower() != normalized_label:
                continue
            for next_cell in cells[index + 1:]:
                price_match = re.search(r"(\$[0-9][0-9.,]*(?:\s*\([^)]+\))?)", next_cell)
                if price_match:
                    return price_match.group(1).strip()
                numeric_match = re.search(r"([0-9]+(?:\.[0-9]+)?)", next_cell)
                if numeric_match:
                    return _ensure_dollar_prefix(numeric_match.group(1))
    return None


def _ensure_dollar_prefix(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    if stripped.startswith("$"):
        return stripped
    if re.match(r"^[0-9]+(?:\.[0-9]+)?$", stripped):
        return f"${stripped}"
    return stripped


def _pick_first_nonempty(*values: str | None) -> str | None:
    for value in values:
        if value is None:
            continue
        stripped = value.strip()
        if stripped:
            return stripped
    return None


def _build_price_band(*values: str | None) -> str:
    unique_values: list[str] = []
    for value in values:
        if value is None:
            continue
        stripped = value.strip()
        if stripped and stripped not in unique_values:
            unique_values.append(stripped)
    return "、".join(unique_values)


def _normalize_action_label(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    if not stripped:
        return None
    upper = stripped.upper()
    if "OVERWEIGHT" in upper or "增持" in stripped:
        return "OVERWEIGHT（增持）"
    if "UNDERWEIGHT" in upper or "减持" in stripped:
        return "UNDERWEIGHT（减持）"
    if "HOLD" in upper or "持有" in stripped:
        return "HOLD（持有）"
    if "BUY" in upper or "买入" in stripped:
        return "BUY（买入）"
    if "SELL" in upper or "卖出" in stripped:
        return "SELL（卖出）"
    return stripped


def _extract_action_label_from_text(text: str) -> str | None:
    if not text:
        return None

    patterns = [
        r"(?:评级|Rating)[:：]?\s*[*_`]*(BUY|HOLD|SELL|OVERWEIGHT|UNDERWEIGHT)",
        r"(?:评级|Rating)[:：]?\s*[*_`]*(持有|买入|卖出|增持|减持)",
        r"(?:建议|推荐|最终结论|最终决定|官方答案|立场)[^。\n]{0,40}(BUY|HOLD|SELL|OVERWEIGHT|UNDERWEIGHT)",
        r"(?:建议|推荐|最终结论|最终决定|官方答案|立场)[^。\n]{0,40}(持有|买入|卖出|增持|减持)",
    ]
    for pattern in patterns:
        match = re.search(pattern, text, re.IGNORECASE)
        if match:
            return _normalize_action_label(match.group(1))

    for token in ("HOLD", "BUY", "SELL", "OVERWEIGHT", "UNDERWEIGHT"):
        if token in text.upper():
            return _normalize_action_label(token)
    for token in ("持有", "买入", "卖出", "增持", "减持"):
        if token in text:
            return _normalize_action_label(token)
    return None


def _extract_subsection(text: str, headings: list[str]) -> str:
    if not text:
        return ""
    lines = text.splitlines()
    collecting = False
    collected: list[str] = []
    for line in lines:
        stripped = line.strip()
        heading_text = stripped.lstrip("#").strip().lower()
        if any(candidate.lower() in heading_text for candidate in headings):
            collecting = True
            continue
        if collecting and stripped.startswith("## "):
            break
        if collecting:
            collected.append(line)
    return "\n".join(collected).strip()


def _extract_highlight_points(text: str, limit: int = 3) -> list[str]:
    if not text:
        return []

    points: list[str] = []
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#") or stripped.startswith("|"):
            continue
        if _TABLE_SEPARATOR_RE.match(stripped) or _HR_RE.match(stripped):
            continue

        candidate = re.sub(r"^[-*]\s+", "", stripped)
        candidate = re.sub(r"^\d+\.\s+", "", candidate)
        candidate = candidate.replace("**", "").replace("`", "")
        candidate = re.sub(r"\s+", " ", candidate).strip()
        if not candidate:
            continue

        for part in re.split(r"(?<=[。！？.!?])", candidate):
            cleaned = part.strip().rstrip(":：")
            if len(cleaned) < 8 or cleaned in points:
                continue
            points.append(cleaned)
            if len(points) >= limit:
                return points
    return points


def _extract_primary_point(text: str, fallback: str) -> str:
    points = _extract_highlight_points(text, limit=1)
    return points[0] if points else fallback


def _section_label(section_key: str) -> str:
    return SECTION_DISPLAY_NAMES.get(section_key, section_key)


def _section_labels_for_existing_sections(sections: dict[str, str], *section_keys: str) -> list[str]:
    labels = [_section_label(section_key) for section_key in section_keys if sections.get(section_key)]
    return labels or [_section_label(section_keys[0])]


def _normalize_anchor_text(value: str) -> str:
    normalized = re.sub(r"[`*_>#-]", " ", value)
    normalized = re.sub(r"\s+", " ", normalized).strip().lower()
    return normalized


def _capture_anchor_for_sections(
    sections: dict[str, str],
    *section_keys: str,
    preferred_markers: list[str] | None = None,
) -> str:
    if preferred_markers:
        normalized_markers = [marker.strip() for marker in preferred_markers if marker.strip()]
        for section_key in section_keys:
            section_text = sections.get(section_key, "")
            if not section_text:
                continue
            normalized_section_text = _normalize_anchor_text(section_text)
            for marker in normalized_markers:
                if _normalize_anchor_text(marker) in normalized_section_text:
                    return marker
    return _section_labels_for_existing_sections(sections, *section_keys)[0]


def _scene(
    index: int,
    *,
    title: str,
    duration_seconds: int,
    objective: str,
    source_sections: list[str],
    capture_anchor: str,
    capture_mode: str,
    camera_profile: str,
    camera_move: str,
    crop_bias: str,
    motion_strength: float,
    focus_targets: list[str],
    screen_items: list[str],
    visual_direction: list[str],
    narration: str,
    shot_density: str = "detailed",
    shots: list[SceneShot] | None = None,
) -> VideoScene:
    return VideoScene(
        index=index,
        title=title,
        duration_seconds=duration_seconds,
        objective=objective,
        source_sections=source_sections,
        capture_anchor=capture_anchor,
        capture_mode=capture_mode,
        camera_profile=camera_profile,
        camera_move=camera_move,
        crop_bias=crop_bias,
        motion_strength=motion_strength,
        focus_targets=focus_targets,
        screen_items=screen_items,
        visual_direction=visual_direction,
        narration=narration.strip(),
        shots=shots
        or _build_scene_shots(
            title=title,
            capture_anchor=capture_anchor,
            capture_mode=capture_mode,
            camera_profile=camera_profile,
            camera_move=camera_move,
            crop_bias=crop_bias,
            motion_strength=motion_strength,
            focus_targets=focus_targets,
            screen_items=screen_items,
            shot_density=shot_density,
        ),
    )


def _shot(
    shot_index: int,
    *,
    label: str,
    capture_anchor: str,
    capture_mode: str,
    camera_profile: str,
    camera_move: str,
    crop_bias: str,
    motion_strength: float,
    duration_weight: float,
    focus_targets: list[str],
    overlay_lines: list[str],
) -> SceneShot:
    return SceneShot(
        shot_index=shot_index,
        label=label,
        capture_anchor=capture_anchor,
        capture_mode=capture_mode,
        camera_profile=camera_profile,
        camera_move=camera_move,
        crop_bias=crop_bias,
        motion_strength=motion_strength,
        duration_weight=duration_weight,
        focus_targets=focus_targets,
        overlay_lines=overlay_lines,
    )


def _build_scene_shots(
    *,
    title: str,
    capture_anchor: str,
    capture_mode: str,
    camera_profile: str,
    camera_move: str,
    crop_bias: str,
    motion_strength: float,
    focus_targets: list[str],
    screen_items: list[str],
    shot_density: str,
) -> list[SceneShot]:
    detailed_shots: list[SceneShot]

    if camera_profile == "title_reveal":
        detailed_shots = [
            _shot(1, label="封面开场", capture_anchor="TOP", capture_mode="top", camera_profile=camera_profile, camera_move="zoom_out", crop_bias="top", motion_strength=motion_strength * 0.9, duration_weight=0.42, focus_targets=focus_targets[:2], overlay_lines=screen_items[:2]),
            _shot(2, label="冲突信号", capture_anchor=capture_anchor, capture_mode="focus", camera_profile=camera_profile, camera_move="focus_push", crop_bias="upper", motion_strength=motion_strength, duration_weight=0.34, focus_targets=focus_targets, overlay_lines=screen_items[:3]),
            _shot(3, label="标题锁定", capture_anchor="TOP", capture_mode="top", camera_profile=camera_profile, camera_move="drift_down", crop_bias="top", motion_strength=motion_strength * 0.7, duration_weight=0.24, focus_targets=focus_targets[:1], overlay_lines=screen_items[:1]),
        ]
    elif camera_profile in {"executive_card", "headline_stack"}:
        detailed_shots = [
            _shot(1, label="主结论", capture_anchor=capture_anchor, capture_mode="focus", camera_profile=camera_profile, camera_move="focus_push", crop_bias="upper", motion_strength=motion_strength, duration_weight=0.38, focus_targets=focus_targets[:2], overlay_lines=screen_items[:2]),
            _shot(2, label="细节展开", capture_anchor=capture_anchor, capture_mode="focus", camera_profile=camera_profile, camera_move="drift_down", crop_bias="center", motion_strength=motion_strength * 0.85, duration_weight=0.34, focus_targets=focus_targets[1:4] or focus_targets, overlay_lines=screen_items[1:4]),
            _shot(3, label="风险与催化剂", capture_anchor=capture_anchor, capture_mode="focus", camera_profile=camera_profile, camera_move="pan_rl", crop_bias="center", motion_strength=motion_strength * 0.8, duration_weight=0.28, focus_targets=focus_targets[-2:] or focus_targets, overlay_lines=screen_items[-2:]),
        ]
    elif camera_profile in {"market_table", "fundamentals_grid"}:
        detailed_shots = [
            _shot(1, label="表格全景", capture_anchor=capture_anchor, capture_mode="table", camera_profile=camera_profile, camera_move="pan_lr", crop_bias="center", motion_strength=motion_strength * 0.9, duration_weight=0.32, focus_targets=focus_targets[:2], overlay_lines=screen_items[:2]),
            _shot(2, label="核心指标", capture_anchor=capture_anchor, capture_mode="table", camera_profile=camera_profile, camera_move="focus_push", crop_bias="center", motion_strength=motion_strength, duration_weight=0.38, focus_targets=focus_targets[:4] or focus_targets, overlay_lines=screen_items[1:4]),
            _shot(3, label="结论区间", capture_anchor=capture_anchor, capture_mode="table", camera_profile=camera_profile, camera_move="pan_rl", crop_bias="bottom" if camera_profile == "market_table" else "center", motion_strength=motion_strength * 0.85, duration_weight=0.3, focus_targets=focus_targets[-2:] or focus_targets, overlay_lines=screen_items[-2:]),
        ]
    elif camera_profile in {"split_compare", "price_map"}:
        detailed_shots = [
            _shot(1, label="框架总览", capture_anchor=capture_anchor, capture_mode=capture_mode, camera_profile=camera_profile, camera_move="compare_sweep", crop_bias="center", motion_strength=motion_strength * 0.9, duration_weight=0.34, focus_targets=focus_targets[:2], overlay_lines=screen_items[:2]),
            _shot(2, label="证据推进", capture_anchor=capture_anchor, capture_mode=capture_mode, camera_profile=camera_profile, camera_move="path_sweep", crop_bias="center", motion_strength=motion_strength, duration_weight=0.38, focus_targets=focus_targets[:4] or focus_targets, overlay_lines=screen_items[1:4]),
            _shot(3, label="动作结论", capture_anchor=capture_anchor, capture_mode=capture_mode, camera_profile=camera_profile, camera_move="focus_push", crop_bias=crop_bias, motion_strength=motion_strength * 0.8, duration_weight=0.28, focus_targets=focus_targets[-2:] or focus_targets, overlay_lines=screen_items[-2:]),
        ]
    else:
        detailed_shots = [
            _shot(1, label="总览", capture_anchor=capture_anchor, capture_mode=capture_mode, camera_profile=camera_profile, camera_move=camera_move, crop_bias=crop_bias, motion_strength=motion_strength, duration_weight=0.55, focus_targets=focus_targets[:2] or focus_targets, overlay_lines=screen_items[:2]),
            _shot(2, label="补充", capture_anchor=capture_anchor, capture_mode=capture_mode, camera_profile=camera_profile, camera_move="drift_down", crop_bias=crop_bias, motion_strength=motion_strength * 0.8, duration_weight=0.45, focus_targets=focus_targets[-2:] or focus_targets, overlay_lines=screen_items[-2:]),
        ]

    if shot_density == "standard" and len(detailed_shots) > 2:
        selected = [detailed_shots[0], detailed_shots[-1]]
    else:
        selected = detailed_shots

    normalized: list[SceneShot] = []
    for new_index, shot in enumerate(selected, start=1):
        normalized.append(
            _shot(
                new_index,
                label=shot.label,
                capture_anchor=shot.capture_anchor,
                capture_mode=shot.capture_mode,
                camera_profile=shot.camera_profile,
                camera_move=shot.camera_move,
                crop_bias=shot.crop_bias,
                motion_strength=shot.motion_strength,
                duration_weight=shot.duration_weight,
                focus_targets=shot.focus_targets,
                overlay_lines=shot.overlay_lines,
            )
        )
    return normalized


def _build_scenes(
    *,
    title: str,
    ticker: str,
    sections: dict[str, str],
    metadata: dict[str, str],
    facts: dict[str, str],
    shot_density: str,
) -> list[VideoScene]:
    make_scene = lambda index, **kwargs: _scene(index, shot_density=shot_density, **kwargs)
    executive_sections = _section_labels_for_existing_sections(sections, "executive_decision", "final_decision")
    market_sections = _section_labels_for_existing_sections(sections, "market_report")
    sentiment_sections = _section_labels_for_existing_sections(sections, "sentiment_report", "news_report")
    fundamentals_sections = _section_labels_for_existing_sections(sections, "fundamentals_report")
    plan_sections = _section_labels_for_existing_sections(
        sections,
        "integrated_plan",
        "investment_plan",
        "final_decision",
        "executive_decision",
    )

    executive_summary_anchor = _capture_anchor_for_sections(
        sections,
        "executive_decision",
        "final_decision",
        preferred_markers=["执行摘要", "评级", "仓位规模", "仓位策略", "建议"],
    )
    executive_risk_anchor = _capture_anchor_for_sections(
        sections,
        "executive_decision",
        "final_decision",
        preferred_markers=["入场策略", "建仓方式", "风险水平", "关键风险位", "止损", "止盈目标", "目标上行"],
    )
    executive_logic_anchor = _capture_anchor_for_sections(
        sections,
        "executive_decision",
        "final_decision",
        preferred_markers=["投资逻辑", "综合判断", "时间视野"],
    )
    market_overview_anchor = _capture_anchor_for_sections(
        sections,
        "market_report",
        preferred_markers=["详细技术分析", "价格走势与趋势分析", "当前价格", "价格走势", "趋势分析"],
    )
    market_indicator_anchor = _capture_anchor_for_sections(
        sections,
        "market_report",
        preferred_markers=["均线分析", "RSI分析", "MACD分析", "50日均线", "200日均线", "MACD", "RSI"],
    )
    market_levels_anchor = _capture_anchor_for_sections(
        sections,
        "market_report",
        preferred_markers=["关键发现摘要", "可操作洞察", "摘要表", "结论", "支撑", "阻力"],
    )
    sentiment_anchor = _capture_anchor_for_sections(
        sections,
        "sentiment_report",
        "news_report",
        preferred_markers=["情绪变化", "情绪面", "根据我的研究", "市场情绪", "情绪报告"],
    )
    news_anchor = _capture_anchor_for_sections(
        sections,
        "news_report",
        "sentiment_report",
        preferred_markers=["关键事件", "新闻面", "未来关注", "催化剂", "市场重点", "新闻报告"],
    )
    fundamentals_overview_anchor = _capture_anchor_for_sections(
        sections,
        "fundamentals_report",
        preferred_markers=["估值", "市值", "PE Ratio", "Forward PE", "基本面报告"],
    )
    fundamentals_balance_anchor = _capture_anchor_for_sections(
        sections,
        "fundamentals_report",
        preferred_markers=["Cash Position", "Free Cash Flow", "Debt/Equity", "现金", "自由现金流", "债务"],
    )
    plan_compare_anchor = _capture_anchor_for_sections(
        sections,
        "integrated_plan",
        "investment_plan",
        "final_decision",
        "executive_decision",
        preferred_markers=["综合判断", "投资计划", "最终决策", "执行决策", "辩论整合"],
    )
    plan_action_anchor = _capture_anchor_for_sections(
        sections,
        "integrated_plan",
        "investment_plan",
        "executive_decision",
        "market_report",
        preferred_markers=["可操作洞察", "结论", "风险管理", "止损位设置", "风险水平", "入场策略", "建仓方式"],
    )

    scenes = [
        make_scene(
            1,
            title="开场钩子：同一份报告出现 BUY、HOLD、SELL",
            duration_seconds=SCENE_DURATIONS[0],
            objective="先用信号冲突建立观看兴趣，并明确视频会解决什么问题。",
            source_sections=executive_sections + market_sections,
            capture_anchor="TOP",
            capture_mode="top",
            camera_profile="title_reveal",
            camera_move="zoom_out",
            crop_bias="top",
            motion_strength=0.18,
            focus_targets=["最终动作", "评级", "最终交易建议"],
            screen_items=[
                f"顶部元数据里的最终动作：{facts['final_action']}",
                f"投资组合经理评级：{facts['manager_rating']}",
                f"技术面结论：{facts['technical_action']}",
            ],
            visual_direction=[
                "从完整 HTML 报告页缓慢推近到报告头部。",
                "依次高亮 BUY、HOLD、SELL 三个动作标签，形成冲突感。",
                f"停留在 {ticker} 标题与报告日期上，作为视频封面过渡。",
            ],
            narration=(
                f"这份 {ticker} 报告最值得做成视频的地方，在于同一份研究里同时出现了三个不同动作信号。"
                f"顶部系统最终动作写的是 {facts['final_action']}，投资组合经理给出的正式评级却是 {facts['manager_rating']}，"
                f"而纯技术面结论又偏向 {facts['technical_action']}。这条视频不会机械复读整篇报告，"
                "而是用七分钟左右，带你快速拆出真正影响判断的几层逻辑。"
            ),
        ),
        make_scene(
            2,
            title="正式执行决策：最终执行层到底怎么做",
            duration_seconds=SCENE_DURATIONS[1],
            objective="把最终可执行结论讲清楚，让观众先拿到操作框架。",
            source_sections=executive_sections,
            capture_anchor=executive_summary_anchor,
            capture_mode="focus",
            camera_profile="executive_card",
            camera_move="focus_push",
            crop_bias="upper",
            motion_strength=0.22,
            focus_targets=["评级", "仓位策略", "止损", "目标上行"],
            screen_items=[
                f"评级：{facts['manager_rating']}",
                f"仓位策略：{facts['position_strategy']}",
                f"建仓方式：{facts['entry_plan']}",
                f"止损：{facts['stop_loss']}",
                f"目标上行：{facts['upside_target']}",
            ],
            visual_direction=[
                "展示执行决策区块，放大评级和仓位策略。",
                "切到止损与目标上行两条关键风险位。",
                "最后停在催化剂列表，为后续章节埋钩子。",
            ],
            narration=(
                f"如果只看最终执行层，这份报告给出的核心动作并不是追高，而是 {facts['manager_rating']}。"
                f"更直白一点说，当前策略强调的是 {facts['position_strategy']}。"
                f"进场思路也不是一步到位，而是 {facts['entry_plan']}。"
                f"风控上优先盯住 {facts['stop_loss']} 一线，上行观察区则放在 {facts['upside_target']} 附近，"
                "本质上是在告诉你：先等证据，再决定是否扩大仓位。"
            ),
            shots=[
                _shot(1, label="主结论", capture_anchor=executive_summary_anchor, capture_mode="focus", camera_profile="executive_card", camera_move="focus_push", crop_bias="upper", motion_strength=0.22, duration_weight=0.38, focus_targets=["评级", "仓位策略"], overlay_lines=[f"评级：{facts['manager_rating']}", f"仓位策略：{facts['position_strategy']}"]),
                _shot(2, label="建仓与风控", capture_anchor=executive_risk_anchor, capture_mode="focus", camera_profile="executive_card", camera_move="drift_down", crop_bias="center", motion_strength=0.19, duration_weight=0.34, focus_targets=["入场策略", "止损", "目标上行"], overlay_lines=[f"建仓方式：{facts['entry_plan']}", f"止损：{facts['stop_loss']}", f"目标上行：{facts['upside_target']}"]),
                _shot(3, label="逻辑收束", capture_anchor=executive_logic_anchor, capture_mode="focus", camera_profile="executive_card", camera_move="pan_rl", crop_bias="center", motion_strength=0.17, duration_weight=0.28, focus_targets=["综合判断", "执行逻辑"], overlay_lines=[f"进场原则：{facts['entry_plan']}", f"一句话：{facts['integrated_summary']}"]),
            ],
        ),
        make_scene(
            3,
            title="技术面：趋势、均线和动量给出了什么信号",
            duration_seconds=SCENE_DURATIONS[2],
            objective="把技术面偏空的核心证据讲完整，解释 SELL 从何而来。",
            source_sections=market_sections,
            capture_anchor=market_overview_anchor,
            capture_mode="table",
            camera_profile="market_table",
            camera_move="pan_lr",
            crop_bias="center",
            motion_strength=0.16,
            focus_targets=["50 SMA", "200 SMA", "MACD", "RSI"],
            screen_items=[
                f"当前价格：{facts['current_price']}",
                f"50 SMA：{facts['fifty_sma']} / 200 SMA：{facts['two_hundred_sma']}",
                f"MACD：{facts['macd']} / RSI：{facts['rsi']}",
                f"支撑：{facts['support_1']}、{facts['support_2']}、{facts['support_3']}",
                f"阻力：{facts['resistance_1']}、{facts['resistance_2']}、{facts['resistance_3']}",
            ],
            visual_direction=[
                "显示技术摘要表，再切到均线与 MACD 段落。",
                "把 50 SMA、200 SMA、MACD、RSI 用框线高亮。",
                "最后用一页整理支撑阻力位，给观众明确价格地图。",
            ],
            narration=(
                f"技术报告之所以偏向 {facts['technical_action']}，原因也很直接。当前价格大约在 {facts['current_price']}，"
                f"明显压在 50 日均线 {facts['fifty_sma']} 和 200 日均线 {facts['two_hundred_sma']} 下方，"
                "均线排列还是典型的空头死亡级联。动能指标也没有帮多头说话，MACD 大约是 "
                f"{facts['macd']}，依旧深处负值区，RSI 只有 {facts['rsi']}，虽然接近超卖，但还远远谈不上趋势扭转。"
                f"所以技术面给出的价格地图很清楚，下方先看 {facts['support_1']}、{facts['support_2']}、{facts['support_3']}，"
                f"上方要先穿过 {facts['resistance_1']}、{facts['resistance_2']}、再到 {facts['resistance_3']} 一带。"
                "也就是说，短线可以反弹，但在没有趋势确认前，技术层面仍然是弱势主导。"
            ),
            shots=[
                _shot(1, label="趋势与价格", capture_anchor=market_overview_anchor, capture_mode="table", camera_profile="market_table", camera_move="pan_lr", crop_bias="center", motion_strength=0.15, duration_weight=0.32, focus_targets=["当前价格", "价格走势", "趋势分析"], overlay_lines=[f"当前价格：{facts['current_price']}", f"50 SMA：{facts['fifty_sma']} / 200 SMA：{facts['two_hundred_sma']}"]),
                _shot(2, label="均线与动量", capture_anchor=market_indicator_anchor, capture_mode="table", camera_profile="market_table", camera_move="focus_push", crop_bias="center", motion_strength=0.16, duration_weight=0.38, focus_targets=["50日均线", "200日均线", "MACD", "RSI"], overlay_lines=[f"MACD：{facts['macd']} / RSI：{facts['rsi']}", f"技术结论：{facts['technical_action']}"]),
                _shot(3, label="支撑阻力与结论", capture_anchor=market_levels_anchor, capture_mode="table", camera_profile="market_table", camera_move="pan_rl", crop_bias="bottom", motion_strength=0.14, duration_weight=0.3, focus_targets=["支撑", "阻力", "结论"], overlay_lines=[f"支撑：{facts['support_band']}", f"阻力：{facts['resistance_band']}"]),
            ],
        ),
        make_scene(
            4,
            title="情绪和新闻面：外部叙事在定价什么",
            duration_seconds=SCENE_DURATIONS[3],
            objective="压缩新闻和情绪章节，把最影响估值的外部信息交代清楚。",
            source_sections=sentiment_sections,
            capture_anchor=sentiment_anchor,
            capture_mode="focus",
            camera_profile="headline_stack",
            camera_move="focus_push",
            crop_bias="center",
            motion_strength=0.2,
            focus_targets=["情绪变化", "新闻催化", "关键事件"],
            screen_items=[
                f"情绪面：{facts['sentiment_summary']}",
                f"新闻面：{facts['news_summary']}",
                f"关注催化剂：{facts['catalysts']}",
            ],
            visual_direction=[
                "先展示情绪和新闻章节的标题与首段。",
                "随后逐条高亮真正影响定价的机构观点、公司事件或行业线索。",
                "最后把未来需要继续跟踪的催化剂单独收束成一屏。",
            ],
            narration=(
                f"把情绪面和新闻面合在一起看，最近影响 {ticker} 定价的主线并不复杂。"
                f"情绪层面最值得注意的是：{facts['sentiment_summary']}"
                f"新闻层面的核心线索则是：{facts['news_summary']}"
                f"所以这部分给出的结论不是简单看多或看空，而是提醒你继续盯住 {facts['catalysts']}，"
                "因为真正能改变估值斜率的，往往就是这些正在发酵但还没有完全兑现的事件。"
            ),
            shots=[
                _shot(1, label="情绪面起点", capture_anchor=sentiment_anchor, capture_mode="focus", camera_profile="headline_stack", camera_move="focus_push", crop_bias="center", motion_strength=0.2, duration_weight=0.36, focus_targets=["情绪", "分析师"], overlay_lines=[f"情绪面：{facts['sentiment_summary']}"]),
                _shot(2, label="新闻面主线", capture_anchor=news_anchor, capture_mode="focus", camera_profile="headline_stack", camera_move="drift_down", crop_bias="center", motion_strength=0.18, duration_weight=0.34, focus_targets=["新闻", "关键事件", "市场重点"], overlay_lines=[f"新闻面：{facts['news_summary']}"]),
                _shot(3, label="催化剂收束", capture_anchor=news_anchor, capture_mode="focus", camera_profile="headline_stack", camera_move="pan_rl", crop_bias="center", motion_strength=0.16, duration_weight=0.3, focus_targets=["催化剂", "未来关注"], overlay_lines=[f"关注催化剂：{facts['catalysts']}"]),
            ],
        ),
        make_scene(
            5,
            title="基本面：估值、现金流和资产质量怎么一起看",
            duration_seconds=SCENE_DURATIONS[4],
            objective="讲明白为什么这不是单纯做空标的，也不是轻松抄底标的。",
            source_sections=fundamentals_sections,
            capture_anchor=fundamentals_overview_anchor,
            capture_mode="table",
            camera_profile="fundamentals_grid",
            camera_move="pan_rl",
            crop_bias="center",
            motion_strength=0.14,
            focus_targets=["市值", "PE Ratio", "Cash Position", "Free Cash Flow"],
            screen_items=[
                f"市值：{facts['market_cap']}",
                f"PE：{facts['pe_ratio']} / Forward PE：{facts['forward_pe']}",
                f"现金：{facts['cash_position']}",
                f"自由现金流：{facts['free_cash_flow']}",
                f"Debt/Equity：{facts['debt_to_equity']}",
            ],
            visual_direction=[
                "用表格卡片展示估值、现金和自由现金流。",
                "高亮最能解释分歧的两到三个核心数字。",
                "最后切到风险与积极因素两列对照。",
            ],
            narration=(
                f"基本面通常是这类报告最容易出现分歧的部分。对 {ticker} 来说，最值得盯住的数字包括估值、现金、自由现金流和债务结构。"
                f"比如静态估值大约是 {facts['pe_ratio']}，远期估值大约是 {facts['forward_pe']}，"
                f"账上现金约 {facts['cash_position']}，自由现金流约 {facts['free_cash_flow']}，债务权益比约 {facts['debt_to_equity']}。"
                f"把这些放在一起看，你会发现这不是一个单纯靠想象力支撑的故事，也不是一个可以忽略估值压力的安全资产。"
                f"更重要的是，{facts['fundamentals_summary']}"
            ),
            shots=[
                _shot(1, label="估值框架", capture_anchor=fundamentals_overview_anchor, capture_mode="table", camera_profile="fundamentals_grid", camera_move="pan_lr", crop_bias="center", motion_strength=0.13, duration_weight=0.32, focus_targets=["市值", "PE Ratio", "Forward PE"], overlay_lines=[f"市值：{facts['market_cap']}", f"PE：{facts['pe_ratio']} / Forward PE：{facts['forward_pe']}"]),
                _shot(2, label="现金与现金流", capture_anchor=fundamentals_balance_anchor, capture_mode="table", camera_profile="fundamentals_grid", camera_move="focus_push", crop_bias="center", motion_strength=0.14, duration_weight=0.38, focus_targets=["Cash Position", "Free Cash Flow", "Debt/Equity"], overlay_lines=[f"现金：{facts['cash_position']}", f"自由现金流：{facts['free_cash_flow']}", f"Debt/Equity：{facts['debt_to_equity']}"]),
                _shot(3, label="风险与积极因素", capture_anchor=fundamentals_balance_anchor, capture_mode="table", camera_profile="fundamentals_grid", camera_move="pan_rl", crop_bias="center", motion_strength=0.12, duration_weight=0.3, focus_targets=["现金", "自由现金流", "债务"], overlay_lines=[facts['fundamentals_summary']]),
            ],
        ),
        make_scene(
            6,
            title="投资辩论整合：为什么最终走向谨慎执行",
            duration_seconds=SCENE_DURATIONS[5],
            objective="把分歧真正讲透，解释预制包里为什么保留 BUY 与 HOLD 的对照。",
            source_sections=plan_sections,
            capture_anchor=plan_compare_anchor,
            capture_mode="compare",
            camera_profile="split_compare",
            camera_move="compare_sweep",
            crop_bias="center",
            motion_strength=0.24,
            focus_targets=["最终动作", "经理评级", "仓位策略", "执行逻辑"],
            screen_items=[
                f"系统最终动作：{facts['final_action']}",
                f"经理评级：{facts['manager_rating']}",
                f"仓位策略：{facts['position_strategy']}",
                facts['integrated_summary'],
            ],
            visual_direction=[
                "先展示最终决策与投资计划相关章节。",
                "左侧放系统动作，右侧放经理评级，做对照动画。",
                "随后高亮让结论从进攻转向谨慎的那几条核心证据。",
            ],
            narration=(
                f"这份报告真正有价值的地方，在于它没有把所有信号粗暴压成一个方向。顶部系统动作给的是 {facts['final_action']}，"
                f"但执行层最后落到的是 {facts['manager_rating']}。这说明分析链并不是简单地追随单一指标，"
                f"而是在综合技术、基本面和风险控制后，把动作收束成更谨慎的执行方案。"
                f"如果只保留一句话来概括这段辩论整合，那就是：{facts['integrated_summary']}"
            ),
            shots=[
                _shot(1, label="分歧总览", capture_anchor=plan_compare_anchor, capture_mode="compare", camera_profile="split_compare", camera_move="compare_sweep", crop_bias="center", motion_strength=0.22, duration_weight=0.34, focus_targets=["最终动作", "经理评级"], overlay_lines=[f"系统最终动作：{facts['final_action']}", f"经理评级：{facts['manager_rating']}"]),
                _shot(2, label="证据推进", capture_anchor=executive_logic_anchor, capture_mode="compare", camera_profile="split_compare", camera_move="path_sweep", crop_bias="center", motion_strength=0.24, duration_weight=0.38, focus_targets=["综合判断", "执行逻辑", "仓位策略"], overlay_lines=[f"仓位策略：{facts['position_strategy']}", facts['integrated_summary']]),
                _shot(3, label="动作结论", capture_anchor=plan_action_anchor, capture_mode="compare", camera_profile="split_compare", camera_move="focus_push", crop_bias="center", motion_strength=0.18, duration_weight=0.28, focus_targets=["风险水平", "入场策略", "结论"], overlay_lines=[f"进场原则：{facts['entry_plan']}", f"风控位：{facts['stop_loss']}"]),
            ],
        ),
        make_scene(
            7,
            title="风险、催化剂与实际操作路线",
            duration_seconds=SCENE_DURATIONS[6],
            objective="把观众最关心的下一步动作讲清楚。",
            source_sections=_section_labels_for_existing_sections(sections, "executive_decision", "sentiment_report", "investment_plan", "integrated_plan"),
            capture_anchor=plan_action_anchor,
            capture_mode="path",
            camera_profile="price_map",
            camera_move="path_sweep",
            crop_bias="bottom",
            motion_strength=0.2,
            focus_targets=["关键支撑", "关键阻力", "催化剂"],
            screen_items=[
                f"风控位：{facts['stop_loss']}",
                f"关键支撑：{facts['support_band']}",
                f"关键阻力：{facts['resistance_band']}",
                f"进场原则：{facts['entry_plan']}",
                f"观察催化剂：{facts['catalysts']}",
            ],
            visual_direction=[
                "制作一张价格路径图：突破阻力、回踩支撑、跌破风控位。",
                "右侧列出催化剂清单。",
                "最后给出保守、中性、激进三类参与者的动作建议。",
            ],
            narration=(
                f"如果你想把这份报告真正转成动作，路径其实已经很清楚。保守型持仓者，先守住 {facts['stop_loss']} 这条风险线；"
                "不追高，不恐慌卖。中性的新资金，不要在中间地带模糊进场，而是等更清晰的价格与趋势确认。"
                f"更具体地说，可以把 {facts['entry_plan']} 视为一个更实用的执行框架，"
                f"同时把关键支撑放在 {facts['support_band']} 一带，把主要阻力放在 {facts['resistance_band']} 一带。"
                f"未来真正会改变这份报告结论的，不是情绪本身，而是 {facts['catalysts']} 这些催化剂有没有兑现。"
                "如果你是更激进的交易者，也应该先等关键价位和催化剂出现，再考虑做战术动作，而不是提前押方向。"
            ),
            shots=[
                _shot(1, label="执行框架", capture_anchor=plan_action_anchor, capture_mode="path", camera_profile="price_map", camera_move="path_sweep", crop_bias="bottom", motion_strength=0.2, duration_weight=0.36, focus_targets=["进场策略", "风险水平", "止损"], overlay_lines=[f"进场原则：{facts['entry_plan']}", f"风控位：{facts['stop_loss']}"]),
                _shot(2, label="价格路径", capture_anchor=market_levels_anchor, capture_mode="path", camera_profile="price_map", camera_move="compare_sweep", crop_bias="bottom", motion_strength=0.18, duration_weight=0.34, focus_targets=["支撑", "阻力"], overlay_lines=[f"关键支撑：{facts['support_band']}", f"关键阻力：{facts['resistance_band']}"]),
                _shot(3, label="催化剂清单", capture_anchor=news_anchor, capture_mode="path", camera_profile="price_map", camera_move="focus_push", crop_bias="center", motion_strength=0.16, duration_weight=0.3, focus_targets=["催化剂", "关键事件"], overlay_lines=[f"观察催化剂：{facts['catalysts']}"]),
            ],
        ),
        make_scene(
            8,
            title="结尾与上传版收束",
            duration_seconds=SCENE_DURATIONS[7],
            objective="收束全片并留下互动问题，适合 YouTube 视频结尾。",
            source_sections=["执行决策", "市场报告", "基本面报告"],
            capture_anchor="TOP",
            capture_mode="focus",
            camera_profile="summary_closer",
            camera_move="focus_push",
            crop_bias="center",
            motion_strength=0.12,
            focus_targets=["BUY", "HOLD", "SELL"],
            screen_items=[
                f"一句话总结：高估值 + 强现金 + 弱趋势 = {facts['manager_rating']}",
                "结尾互动：你站 BUY、HOLD 还是 SELL？",
            ],
            visual_direction=[
                "把整页报告缩回封面视角。",
                "中央显示一句话总结。",
                "最后切到互动提问，留出订阅和评论空间。",
            ],
            narration=(
                f"如果把整份 {ticker} 报告压缩成一句话，那就是：风险和机会同时存在，但执行上仍要把仓位、风控和催化剂放在一起看，所以最终更合理的动作仍然是 {facts['manager_rating']}。"
                f"它不是可以轻松重仓抄底的标的，也不是一个可以无脑做空的简单故事。"
                "更适合的做法，是把仓位、风控和催化剂绑在一起，等下一轮关键数据出来后再更新判断。"
                "如果你来做决定，你会站在 BUY、HOLD 还是 SELL 这一边？"
            ),
        ),
    ]
    return scenes


def _build_youtube_title(*, ticker: str, facts: dict[str, str]) -> str:
    final_action = facts.get("final_action", "BUY")
    manager_rating = facts.get("manager_rating", "HOLD")
    technical_action = facts.get("technical_action", "SELL")
    return f"{ticker} 报告分歧：{final_action}、{manager_rating}、{technical_action} 同时出现，这次该怎么看？"


def _build_thumbnail_hook(facts: dict[str, str]) -> str:
    return f"{facts.get('final_action', 'BUY')} / {facts.get('manager_rating', 'HOLD')} / {facts.get('technical_action', 'SELL')} 同时出现？"


def _build_youtube_description(
    *,
    ticker: str,
    title: str,
    html_report_url: str | None,
    scenes: list[VideoScene],
) -> str:
    chapter_lines = []
    elapsed = 0
    for scene in scenes:
        chapter_lines.append(f"{_format_timestamp(elapsed)} {scene.title}")
        elapsed += scene.duration_seconds

    parts = [
        f"这支视频基于 TradingAgents 生成的《{title}》整理而成，重点拆解执行决策、技术面、情绪新闻、基本面和投资辩论。",
        "视频目标不是复读整篇报告，而是把最值得上传到 YouTube 的证据链压缩成 6 到 8 分钟的可看内容。",
    ]
    if html_report_url:
        parts.append(f"原始中文报告 HTML 视图：{html_report_url}")
    parts.append("\n建议章节：")
    parts.extend(chapter_lines)
    parts.append("\n合规提示与免责声明：")
    parts.extend(f"- {line}" for line in YOUTUBE_DISCLAIMER_LINES)
    return "\n".join(parts)


def _render_storyboard_markdown(package: ReportVideoPackage) -> str:
    lines = [
        f"# {package.ticker} YouTube 视频分镜",
        "",
        f"- 源报告: {package.source_report_path}",
        f"- 目标时长: {_format_duration(package.target_duration_seconds)}",
        f"- 语言: {package.language}",
        f"- 镜头密度: {package.shot_density}",
        f"- 动态模板: {package.render_template}",
    ]
    if package.request_id:
        lines.append(f"- Request ID: {package.request_id}")
    if package.html_report_url:
        lines.append(f"- HTML 报告页: {package.html_report_url}")
    lines.extend(["", "## 章节设计", ""])

    for scene in package.scenes:
        lines.extend(
            [
                f"### Scene {scene.index}: {scene.title}",
                "",
                f"- 时长: {_format_duration(scene.duration_seconds)}",
                f"- 目标: {scene.objective}",
                f"- 来源章节: {', '.join(scene.source_sections)}",
                f"- 镜头模板: {scene.camera_profile} / {scene.camera_move}",
                f"- 取景偏置: {scene.crop_bias} / 强度 {scene.motion_strength:.2f}",
                f"- Shot 数量: {len(scene.shots)}",
                f"- 焦点文本: {', '.join(scene.focus_targets) if scene.focus_targets else '无'}",
                "- 动态镜头拆分:",
            ]
        )
        lines.extend(
            f"  - Shot {shot.shot_index}: {shot.label} | {shot.camera_move} | 权重 {shot.duration_weight:.2f} | 焦点 {', '.join(shot.focus_targets) if shot.focus_targets else '无'}"
            for shot in scene.shots
        )
        lines.append("- 屏幕展示:")
        lines.extend(f"  - {item}" for item in scene.screen_items)
        lines.append("- 画面调度:")
        lines.extend(f"  - {item}" for item in scene.visual_direction)
        lines.extend(["- 旁白重点:", f"  - {scene.narration}", ""])

    return "\n".join(lines) + "\n"


def _render_narration_markdown(package: ReportVideoPackage) -> str:
    lines = [
        f"# {package.ticker} 视频旁白稿（中文）",
        "",
        f"- 目标时长: {_format_duration(package.target_duration_seconds)}",
        f"- 建议发布标题: {package.youtube_title}",
        "",
    ]
    for scene in package.scenes:
        lines.extend(
            [
                f"## Scene {scene.index}: {scene.title}",
                "",
                f"预计时长：{_format_duration(scene.duration_seconds)}",
                "",
                scene.narration,
                "",
            ]
        )
    return "\n".join(lines)


def _render_scene_manifest_json(package: ReportVideoPackage) -> str:
    payload: dict[str, Any] = {
        "reportTitle": package.report_title,
        "ticker": package.ticker,
        "language": package.language,
        "sourceReportPath": package.source_report_path,
        "requestId": package.request_id,
        "htmlReportUrl": package.html_report_url,
        "targetDurationSeconds": package.target_duration_seconds,
        "shotDensity": package.shot_density,
        "renderTemplate": package.render_template,
        "youtubeTitle": package.youtube_title,
        "thumbnailHook": package.thumbnail_hook,
        "scenes": [asdict(scene) for scene in package.scenes],
    }
    return json.dumps(payload, ensure_ascii=False, indent=2) + "\n"


def _render_youtube_metadata(package: ReportVideoPackage) -> str:
    chapter_lines = []
    elapsed = 0
    for scene in package.scenes:
        chapter_lines.append(f"- {_format_timestamp(elapsed)} {scene.title}")
        elapsed += scene.duration_seconds

    lines = [
        f"# {package.ticker} YouTube 元数据建议",
        "",
        f"## 标题\n\n{package.youtube_title}",
        "",
        f"## 缩略图文案\n\n{package.thumbnail_hook}",
        "",
        "## 描述",
        "",
        package.youtube_description,
        "",
        "## 章节时间轴",
        "",
        *chapter_lines,
        "",
        "## 标签建议",
        "",
        f"- {package.ticker}",
        f"- {package.ticker} stock",
        "- TradingAgents",
        "- 美股",
        "- 财报解读",
        "- 股票分析",
        "- AI投研",
        "- 投资研究",
        "",
        "## 备注",
        "",
        "- 上传前确认片头前 3 秒保留免责提示。",
        "- 视频简介请保留完整免责声明，不要删除。",
        "- 视频内容应避免收益保证、喊单、代客决策或夸大承诺式表述。",
        "- 上传时保持“非为儿童制作”，并继续使用教育类目。",
        *[f"- 免责声明：{line}" for line in YOUTUBE_DISCLAIMER_LINES],
        "",
        "## 置顶评论建议",
        "",
        "免责声明：本视频仅用于教育、研究与信息分享，不构成投资建议或收益承诺。"
        " 视频内容由 AI 辅助生成，请以公司公告、交易所披露和官方财报为准，投资有风险，决策需谨慎。",
        "",
    ]
    return "\n".join(lines)


def _render_production_plan(package: ReportVideoPackage) -> str:
    html_source = package.html_report_url or "使用本地 report-zh.md 渲染 HTML 后再截图"
    lines = [
        f"# {package.ticker} 报告自动转视频实施方案",
        "",
        "## 当前集成结果",
        "",
        "当前项目已经集成完整的报告转视频流水线：输入 TradingAgents 生成的 Markdown 报告，输出分镜、旁白稿、场景清单、字幕、shot 级截图计划、TTS 音频以及最终 mp4。",
        f"当前包配置为 {package.shot_density} shot 密度，模板标签为 {package.render_template}。默认合成后端仍是 FFmpeg，但已经支持更接近 Remotion 风格的动态运镜模板。",
        "",
        "## 这份报告的建议生产链路",
        "",
        f"1. 打开 HTML 报告页：{html_source}，或直接使用包内 `report-view.html` 快照。",
        "2. 运行截图器，按 `scene-manifest.json` 中的锚点和 shot 计划自动输出主图与多镜头 PNG，并记录 capture-index.json。",
        "3. 运行 TTS，按场景生成 WAV 音频，并据实际音频时长刷新字幕文件。当前支持 Edge、gTTS、OpenAI 与 silent provider。",
        "4. 运行动态 FFmpeg 合成器，将截图、音频与字幕轨打包成最终 mp4。",
        "5. 如需精修，再把生成出的 PNG、WAV、SRT 和 mp4 导入剪映、CapCut 或 Premiere 做二次调整。",
        "6. 使用 `youtube-metadata.md` 中的标题、描述、章节时间轴和标签完成 YouTube 上传。",
        "",
        "## 推荐自动化架构",
        "",
        "### 1. 预制包生成层",
        "- 已实现：Markdown 解析、关键事实抽取、shot-aware 分镜生成、旁白稿生成、SRT 导出、YouTube 元数据导出、本地 HTML 快照导出。",
        "- 入口命令：`tradingagents-video-package generate <report.md>`。",
        "",
        "### 2. HTML 取景层",
        "- 已实现：Playwright 打开报告 HTML 页面或本地 HTML 快照，根据场景清单自动滚动到对应章节。",
        "- 已实现：每个场景可以按 shot 计划抓取多张主图，生成焦点区域和裁剪参数，兼容场景级预览图。",
        "- 入口命令：`tradingagents-video-package capture <video_package_dir>`。",
        "",
        "### 3. 音频层",
        "- 已实现：Edge、gTTS、OpenAI 和 silent 四种 provider。Edge 和 OpenAI 适合正式旁白，silent 用于无网络或测试环境。",
        "- 成品要求：48kHz、单声道或立体声 WAV，便于后期统一混音。",
        "- 当前实现输出单声道 24kHz WAV，已经足够用于视频合成和后期导入。",
        "- 入口命令：`tradingagents-video-package tts <video_package_dir>`。",
        "",
        "### 4. 合成层",
        "- 已实现：FFmpeg 动态场景合成器，把多 shot PNG + WAV + SRT 直接输出为 H.264 mp4，并尽量内嵌字幕轨。",
        "- 当前支持 editorial、presentation、minimal 三种动效风格，并兼容 remotion / remotion-like 风格别名。",
        "- 入口命令：`tradingagents-video-package render <video_package_dir>`。",
        "- 一键命令：`tradingagents-video-package build <report.md>`。",
        "- 输出建议：1920x1080, 30fps, H.264, AAC, 12-16 Mbps。",
        "",
        "## 下一阶段若要在项目里继续补全",
        "",
        "1. 增加更细的 HTML 焦点启发式，让图表、表格和 callout 卡片能更稳定地自动取景。",
        "2. 增加 Azure Speech、ElevenLabs 等更高质量的 TTS Provider Adapter。",
        "3. 增加真正的 Remotion Composer，把当前动态 FFmpeg 合成继续升级为更强的可编程模板。",
        "4. 增加服务端任务接口，例如 `/jobs/by-request/{request_id}/video-package` 和 `/video/render`。",
        "5. 增加模板主题系统，区分深色财经风、新闻播报风、讲义风等不同视频样式。",
        "",
        f"## 适合这份 {package.ticker} 报告的视觉风格",
        "",
        "- 主题：财经研究室 / 棕金中性色，不要做成直播录屏感。",
        "- 画面：标题大字、关键数字放大、表格分屏、结论对比卡片。",
        "- 节奏：开场冲突 30 秒内给出，随后按执行决策、技术、新闻、基本面、辩论、风险、结尾推进。",
        "- 重点数字：最终动作、经理评级、关键均线、支撑阻力、核心催化剂。",
        "",
        "## 项目内落地建议",
        "",
        "现在最重要的设计原则仍然是保留预制包作为稳定中间层。这样无论后端最终选择当前动态 FFmpeg、未来 Remotion，还是人工剪辑，输入协议都不需要再改。",
        "",
    ]
    return "\n".join(lines)


def _render_local_html_snapshot(package: ReportVideoPackage) -> str:
    markdown = Path(package.source_report_path).read_text(encoding="utf-8")
    return render_markdown_document_html(
        title=package.report_title,
        markdown=markdown,
        raw_markdown_uri=package.source_report_path,
        lead="Local HTML snapshot generated for screenshot automation and offline video production.",
        meta_items=[
            ("Language", package.language),
            ("Ticker", package.ticker),
            ("Request ID", package.request_id or "N/A"),
            ("Source", Path(package.source_report_path).name),
        ],
    )


def _render_presenter_overlay_template_json() -> str:
    payload = {
        "enabled": None,
        "relativePath": "presenter/presenter.png",
        "mode": "auto",
        "anchor": "bottom-right",
        "widthRatio": 0.28,
        "maxHeightRatio": 0.82,
        "marginX": 36,
        "marginY": 28,
        "opacity": 1.0,
        "chromaKeyColor": "0x00FF00",
        "chromaSimilarity": 0.16,
        "chromaBlend": 0.04,
        "notes": [
            "Drop a transparent presenter PNG/WebM/MOV or a green-screen MP4 into presenter/ and rerender.",
            "Set enabled=true to require the presenter asset, or enabled=false to disable the overlay explicitly.",
            "For green-screen footage, switch mode to chroma and tune chromaSimilarity/chromaBlend when needed.",
        ],
    }
    return json.dumps(payload, ensure_ascii=False, indent=2) + "\n"


def _render_srt(package: ReportVideoPackage) -> str:
    entries: list[str] = []
    cursor = 0.0
    index = 1

    for scene in package.scenes:
        chunks = _split_subtitle_chunks(scene.narration)
        total_chars = sum(len(chunk) for chunk in chunks) or 1
        for chunk in chunks:
            chunk_duration = scene.duration_seconds * (len(chunk) / total_chars)
            start = cursor
            end = cursor + chunk_duration
            entries.append(
                "\n".join(
                    [
                        str(index),
                        f"{_format_srt_timestamp(start)} --> {_format_srt_timestamp(end)}",
                        chunk,
                    ]
                )
            )
            cursor = end
            index += 1

    return "\n\n".join(entries) + "\n"


def _split_subtitle_chunks(text: str) -> list[str]:
    raw_chunks = [chunk.strip() for chunk in re.split(r"(?<=[。！？；])", text) if chunk.strip()]
    chunks: list[str] = []
    buffer = ""

    for chunk in raw_chunks:
        if len(buffer) + len(chunk) <= 34:
            buffer += chunk
        else:
            if buffer:
                chunks.append(buffer)
            buffer = chunk
    if buffer:
        chunks.append(buffer)
    return chunks or [text.strip()]


def _format_duration(seconds: int) -> str:
    minutes, remainder = divmod(seconds, 60)
    return f"{minutes}分{remainder:02d}秒"


def _format_timestamp(seconds: int) -> str:
    minutes, remainder = divmod(seconds, 60)
    return f"{minutes:02d}:{remainder:02d}"


def _format_srt_timestamp(seconds: float) -> str:
    total_milliseconds = int(round(seconds * 1000))
    hours, remainder = divmod(total_milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    secs, milliseconds = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{milliseconds:03d}"