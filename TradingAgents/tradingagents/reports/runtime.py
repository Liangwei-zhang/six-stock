from __future__ import annotations

import concurrent.futures
from dataclasses import dataclass
from html import escape
import json
import logging
from pathlib import Path
import re
import threading
from typing import Any, Callable, Mapping
from urllib.parse import quote

from tradingagents.contracts.report_bundle import (
    ANALYSIS_RESULT_FILENAME,
    BundleArtifactRef,
    REPORT_BUNDLE_MANIFEST_FILENAME,
    REPORT_HTML_FILENAME,
    REPORT_MARKDOWN_FILENAME,
    REPORT_REFINED_HTML_FILENAME,
    REPORT_REFINED_MARKDOWN_FILENAME,
    REPORT_ZH_HTML_FILENAME,
    REPORT_ZH_MARKDOWN_FILENAME,
    build_report_bundle_manifest,
    load_report_bundle_manifest,
    write_report_bundle_manifest,
)
from tradingagents.service.execution_trace import build_job_trace_uri
from tradingagents.service.schemas import AnalyzeResponse, AnalysisJob, StockAnalysisProjection
from tradingagents.service.serializers import serialize_stock_analysis_projection


logger = logging.getLogger(__name__)

TERMINAL_JOB_STATUSES = frozenset({"succeeded", "failed", "canceled"})
REPORT_MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8"
REPORT_HTML_CONTENT_TYPE = "text/html; charset=utf-8"
REPORT_JSON_CONTENT_TYPE = "application/json"
_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>\s*", re.DOTALL | re.IGNORECASE)
_MARKDOWN_FENCE_RE = re.compile(r"^\s*```(?:markdown|md)?\s*\n(?P<body>.*)\n```\s*$", re.DOTALL)

_HEADING_RE = re.compile(r"^\s*(#{1,6})\s+(.*)$")
_UNORDERED_LIST_RE = re.compile(r"^\s*[-*]\s+(.*)$")
_ORDERED_LIST_RE = re.compile(r"^\s*\d+\.\s+(.*)$")
_BLOCKQUOTE_RE = re.compile(r"^\s*>\s?(.*)$")
_TABLE_SEPARATOR_RE = re.compile(r"^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$")
_HR_RE = re.compile(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$")
_REQUEST_ID_LINE_PREFIX = "- Request ID: "
_SENTENCE_BOUNDARY_RE = re.compile(r"(?<=[.!?。！？；;])\s+")
_MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_CODE_SPAN_RE = re.compile(r"`([^`]+)`")
_REFINED_REPORT_MARKER = "[//]: # (refined-report:v2)"
_REFINED_REPORT_MARKER_V3 = "[//]: # (refined-report:v3)"
_CJK_TEXT_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
_GOOGLE_CJK_FONT_STYLESHEET = (
    "https://fonts.googleapis.com/css2?"
    "family=Noto+Sans+SC:wght@400;500;600;700&"
    "family=Noto+Serif+SC:wght@500;600;700&display=swap"
)
_SANS_FONT_STACK = (
    '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", '
    '"WenQuanYi Micro Hei", "Source Han Sans SC", "Segoe UI", "Avenir Next", sans-serif'
)
_SERIF_FONT_STACK = (
    '"Noto Serif SC", "Songti SC", "STSong", "SimSun", '
    '"Source Han Serif SC", Georgia, "Times New Roman", serif'
)
_LOW_SIGNAL_SENTENCE_PATTERNS = (
    re.compile(r"^(alright|okay)\b", re.IGNORECASE),
    re.compile(r"^let me\b", re.IGNORECASE),
    re.compile(r"^now i have\b", re.IGNORECASE),
    re.compile(r"^this is my job\b", re.IGNORECASE),
    re.compile(r"^i need to\b", re.IGNORECASE),
    re.compile(r"^i'?ve heard\b", re.IGNORECASE),
    re.compile(r"^first,? let me\b", re.IGNORECASE),
    re.compile(r"^this is how you build returns\b", re.IGNORECASE),
)


_REFINEMENT_SYSTEM_PROMPT = """\
You are a principal equity research analyst at a major institutional investment bank.
Your task: take a raw stock analysis report assembled from multiple independent agent sections and produce a single authoritative, doctoral-level investment research note.

The raw report was assembled from independent analytical agents (market, sentiment, news, fundamentals, debate moderators). Each agent wrote a complete analysis without knowing what others wrote, so there is significant redundancy. Your job is to produce a superior unified document.

STRICT CONTENT RULES — NONE MAY BE VIOLATED:
1. QUANTITY PRESERVATION: Every numerical value in the input must appear in the output — all price levels (current price, moving averages, support/resistance levels, entry/exit targets, stop-losses), all financial metrics (P/E, forward P/E, EPS, revenue, margins, ROE, debt/equity, free cash flow, market cap, beta, dividend yield), all technical indicator readings (RSI, MACD, MACD signal, histogram, Bollinger values, volume thresholds).
2. TABLE PRESERVATION: Keep all tables. You may merge two tables on the same subject into one richer table. Never remove data rows.
3. CATALYST PRESERVATION: Every company event, product launch, partnership, regulatory development, management decision, analyst rating, and institutional position mentioned in the input must appear in the output.
4. ARGUMENT PRESERVATION: The bull case and bear case must each enumerate ALL supporting arguments with their underlying evidence. Never substitute a vague summary for specific named arguments.
5. EXECUTION PLAN PRESERVATION: Investment decision parameters (entry, scaling, stop-loss, profit targets, time horizon, position sizing) must all appear explicitly.
6. DEDUPLICATION OBLIGATION: When the same fact appears in multiple sections, include it exactly once in the most appropriate section.
7. SYNTHESIS OBLIGATION: Do not merely rearrange bullet points. Write integrated analytical paragraphs for the Investment Thesis and Verdict subsections.
8. PROHIBITION: No filler language ("It is worth noting", "As we can see", "In conclusion"). No vague risk language without specific evidence. Replace every undefined time horizon ("medium term") with specific weeks or months.

REQUIRED OUTPUT STRUCTURE — use exactly these headings:

## Executive Summary
(Single focused paragraph: ticker, action, current price, and the primary investment rationale with conviction level)

## Investment Decision
(Table: Entry, Scaling, Stop-Loss, Profit Targets, Time Horizon, Position Sizing, Trigger to Reassess)

## Technical Analysis
(Trend narrative — then tables: moving averages with readings, technical indicators with readings and interpretation, support/resistance levels with significance notes, technical scenario analysis with specific price triggers)

## Fundamental Analysis
(Business overview paragraph, financial metrics table with all values, cash flow and balance sheet highlights, valuation assessment)

## Investment Thesis
### Bull Case
(Paragraph + enumerated evidence points with data backing for every bull argument from the input)
### Bear Case
(Paragraph + enumerated evidence points with data backing for every bear argument from the input)
### Verdict
(How the evidence was weighed; why the decision favors one side; what would change the thesis)

## Market Sentiment
(Recent stock performance data, analyst commentary, institutional positioning)

## News & Catalysts
(Company-specific developments with dates, strategic partnerships, macro context relevant to this position)

## Risk Management
(Named risk factors with severity; specific monitoring triggers that would invalidate the thesis)

METADATA: Preserve the exact metadata header from the input (# TICKER Analysis Report, - Request ID, - Job ID, etc.). Insert exactly the following line immediately after the metadata block and before the first section heading:
[//]: # (refined-report:v3)

OUTPUT RULES:
- Return only clean Markdown. No code fences. No preamble. No postamble.
- Use ## for section headers, ### for subsections, | for tables.
- Professional, precise, institutional tone.
"""


def _detect_document_lang(*chunks: str | None) -> str:
    for chunk in chunks:
        if chunk and _CJK_TEXT_RE.search(chunk):
            return "zh-CN"
    return "en"


def build_job_result_uri(request_id: str) -> str:
    encoded_request_id = quote(request_id, safe="")
    return f"/jobs/by-request/{encoded_request_id}/result"


def build_job_report_uri(request_id: str) -> str:
    encoded_request_id = quote(request_id, safe="")
    return f"/jobs/by-request/{encoded_request_id}/report"


@dataclass(frozen=True)
class JobReportArtifact:
    bundle_dir: Path
    manifest_path: Path
    markdown_path: Path
    html_path: Path
    raw_markdown_path: Path
    raw_html_path: Path
    translated_markdown_path: Path | None
    translated_html_path: Path | None
    analysis_result_path: Path | None
    report_uri: str
    result_uri: str


@dataclass(frozen=True)
class ReportTranslationContext:
    provider: str
    model: str
    base_url: str | None = None
    reasoning_effort: str | None = None
    thinking_level: str | None = None
    anthropic_effort: str | None = None
    target_language: str = "Simplified Chinese"


def build_report_translation_context_from_result(
    result: AnalyzeResponse,
) -> ReportTranslationContext | None:
    provider = str(result.llm_provider or "").strip()
    model = str(result.quick_model or result.deep_model or "").strip()
    if not provider or not model:
        return None

    output_language = str(result.output_language or "").strip().lower()
    if output_language and ("chinese" in output_language or "中文" in output_language):
        return None

    return ReportTranslationContext(
        provider=provider,
        model=model,
    )


def _build_saved_bundle_job(
    *,
    bundle_dir: Path,
    manifest: Mapping[str, object] | None,
    result: AnalyzeResponse,
) -> AnalysisJob:
    generated_at = str((manifest or {}).get("generatedAt") or "").strip() or f"{result.analysis_date}T00:00:00+00:00"
    return AnalysisJob(
        job_id=str((manifest or {}).get("jobId") or "").strip() or bundle_dir.name,
        request_id=str((manifest or {}).get("requestId") or "").strip() or result.request_id,
        status=str((manifest or {}).get("status") or "").strip() or result.status,
        ticker=str((manifest or {}).get("ticker") or "").strip() or result.ticker,
        analysis_date=str((manifest or {}).get("analysisDate") or "").strip() or result.analysis_date,
        selected_analysts=list(result.selected_analysts),
        attempt_count=1,
        created_at=generated_at,
        started_at=None,
        finished_at=generated_at,
        duration_ms=result.duration_ms,
        error=None,
    )


class JobReportArtifactManager:
    def __init__(
        self,
        base_dir: str,
        *,
        markdown_translator: Callable[[str, ReportTranslationContext], str] | None = None,
        markdown_refiner: Callable[[str, ReportTranslationContext], str] | None = None,
    ) -> None:
        resolved_dir = Path(base_dir).expanduser()
        if not resolved_dir.is_absolute():
            resolved_dir = (Path.cwd() / resolved_dir).resolve()
        self._base_dir = resolved_dir
        self._lock = threading.Lock()
        self._markdown_translator = markdown_translator or translate_report_markdown
        self._markdown_refiner = markdown_refiner or refine_report_markdown_with_llm

    def ensure_markdown_report(
        self,
        *,
        job: AnalysisJob,
        result: AnalyzeResponse | None,
        translation_context: ReportTranslationContext | None = None,
        refinement_context: ReportTranslationContext | None = None,
        translation_context_override: ReportTranslationContext | None = None,
    ) -> JobReportArtifact:
        if job.status not in TERMINAL_JOB_STATUSES:
            raise ValueError("reports are only available for terminal jobs")

        bundle_dir = self._base_dir / "jobs" / job.job_id
        manifest_path = bundle_dir / REPORT_BUNDLE_MANIFEST_FILENAME
        raw_markdown_path = bundle_dir / REPORT_MARKDOWN_FILENAME
        raw_html_path = bundle_dir / REPORT_HTML_FILENAME
        markdown_path = bundle_dir / REPORT_REFINED_MARKDOWN_FILENAME
        html_path = bundle_dir / REPORT_REFINED_HTML_FILENAME
        analysis_result_path = bundle_dir / ANALYSIS_RESULT_FILENAME
        zh_markdown_path = bundle_dir / REPORT_ZH_MARKDOWN_FILENAME
        zh_html_path = bundle_dir / REPORT_ZH_HTML_FILENAME
        raw_markdown = render_job_raw_report_markdown(job=job, result=result)
        raw_html = _render_saved_report_html(
            job=job,
            result=result,
            markdown=raw_markdown,
            raw_markdown_uri=REPORT_MARKDOWN_FILENAME,
            language_label="English (Raw)",
            result_uri=ANALYSIS_RESULT_FILENAME if result is not None else None,
        )
        markdown = render_job_report_markdown(job=job, result=result)
        if result is not None:
            _llm_ctx = refinement_context or build_report_llm_context_from_result(result)
            if _llm_ctx is not None:
                try:
                    markdown = self._markdown_refiner(raw_markdown=raw_markdown, context=_llm_ctx)
                except Exception as _refine_exc:
                    logger.warning(
                        "LLM report refinement failed (%s: %s), using rule-based fallback",
                        type(_refine_exc).__name__,
                        str(_refine_exc)[:500],
                        extra={
                            "job_id": job.job_id,
                            "request_id": job.request_id,
                            "ticker": job.ticker,
                            "provider": _llm_ctx.provider,
                            "model": _llm_ctx.model,
                            "error_message": str(_refine_exc),
                        },
                    )
        html = _render_saved_report_html(
            job=job,
            result=result,
            markdown=markdown,
            raw_markdown_uri=REPORT_REFINED_MARKDOWN_FILENAME,
            language_label="English",
            result_uri=ANALYSIS_RESULT_FILENAME if result is not None else None,
        )
        previous_markdown = None
        if markdown_path.is_file():
            try:
                previous_markdown = markdown_path.read_text(encoding="utf-8")
            except OSError:
                previous_markdown = None

        with self._lock:
            bundle_dir.mkdir(parents=True, exist_ok=True)
            raw_markdown_path.write_text(raw_markdown, encoding="utf-8")
            raw_html_path.write_text(raw_html, encoding="utf-8")
            markdown_path.write_text(markdown, encoding="utf-8")
            html_path.write_text(html, encoding="utf-8")
            if result is not None:
                analysis_result_path.write_text(
                    json.dumps(result.model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n",
                    encoding="utf-8",
                )

        eff_translation_context = translation_context_override or translation_context
        translated_markdown = None
        if eff_translation_context is not None and result is not None:
            if previous_markdown != markdown or not zh_markdown_path.is_file():
                try:
                    translated_markdown = self._markdown_translator(markdown, eff_translation_context)
                except Exception as exc:
                    logger.warning(
                        "failed to translate report markdown",
                        extra={
                            "job_id": job.job_id,
                            "request_id": job.request_id,
                            "ticker": job.ticker,
                            "provider": eff_translation_context.provider,
                            "model": eff_translation_context.model,
                            "target_language": eff_translation_context.target_language,
                            "error_message": str(exc),
                        },
                    )
                else:
                    with self._lock:
                        zh_markdown_path.write_text(translated_markdown, encoding="utf-8")

        if translated_markdown is None and zh_markdown_path.is_file():
            try:
                translated_markdown = zh_markdown_path.read_text(encoding="utf-8")
            except OSError:
                translated_markdown = None

        if translated_markdown is not None:
            translated_html = _render_saved_report_html(
                job=job,
                result=result,
                markdown=translated_markdown,
                raw_markdown_uri=REPORT_ZH_MARKDOWN_FILENAME,
                language_label="Simplified Chinese",
                result_uri=ANALYSIS_RESULT_FILENAME if result is not None else None,
            )
            with self._lock:
                zh_html_path.write_text(translated_html, encoding="utf-8")

        documents = {
            "reportMarkdown": BundleArtifactRef(
                path=REPORT_MARKDOWN_FILENAME,
                media_type=REPORT_MARKDOWN_CONTENT_TYPE,
                language="en",
            ),
            "reportHtml": BundleArtifactRef(
                path=REPORT_HTML_FILENAME,
                media_type=REPORT_HTML_CONTENT_TYPE,
                language="en",
            ),
            "refinedReportMarkdown": BundleArtifactRef(
                path=REPORT_REFINED_MARKDOWN_FILENAME,
                media_type=REPORT_MARKDOWN_CONTENT_TYPE,
                language="en",
            ),
            "refinedReportHtml": BundleArtifactRef(
                path=REPORT_REFINED_HTML_FILENAME,
                media_type=REPORT_HTML_CONTENT_TYPE,
                language="en",
            ),
        }
        if zh_markdown_path.is_file():
            documents["translatedMarkdown"] = BundleArtifactRef(
                path=REPORT_ZH_MARKDOWN_FILENAME,
                media_type=REPORT_MARKDOWN_CONTENT_TYPE,
                language="zh-CN",
            )
        if zh_html_path.is_file():
            documents["translatedHtml"] = BundleArtifactRef(
                path=REPORT_ZH_HTML_FILENAME,
                media_type=REPORT_HTML_CONTENT_TYPE,
                language="zh-CN",
            )

        artifacts: dict[str, BundleArtifactRef] = {}
        if result is not None:
            artifacts["analysisResult"] = BundleArtifactRef(
                path=ANALYSIS_RESULT_FILENAME,
                media_type=REPORT_JSON_CONTENT_TYPE,
            )

        manifest_payload = build_report_bundle_manifest(
            request_id=job.request_id,
            job_id=job.job_id,
            status=job.status,
            ticker=job.ticker,
            analysis_date=job.analysis_date,
            generated_at=job.finished_at,
            final_action=result.final_action if result is not None else None,
            output_language=result.output_language if result is not None else None,
            report_uri=build_job_report_uri(job.request_id),
            result_uri=build_job_result_uri(job.request_id),
            trace_uri=build_job_trace_uri(job.request_id),
            documents=documents,
            artifacts=artifacts,
        )
        with self._lock:
            write_report_bundle_manifest(bundle_dir, manifest_payload)

        return JobReportArtifact(
            bundle_dir=bundle_dir,
            manifest_path=manifest_path,
            markdown_path=markdown_path,
            html_path=html_path,
            raw_markdown_path=raw_markdown_path,
            raw_html_path=raw_html_path,
            translated_markdown_path=zh_markdown_path if zh_markdown_path.is_file() else None,
            translated_html_path=zh_html_path if zh_html_path.is_file() else None,
            analysis_result_path=analysis_result_path if result is not None else None,
            report_uri=build_job_report_uri(job.request_id),
            result_uri=build_job_result_uri(job.request_id),
        )

    def find_report_by_request_id(self, request_id: str) -> JobReportArtifact | None:
        jobs_dir = self._base_dir / "jobs"
        if not jobs_dir.is_dir():
            return None

        for markdown_path in jobs_dir.glob(f"*/{REPORT_MARKDOWN_FILENAME}"):
            try:
                with markdown_path.open("r", encoding="utf-8") as handle:
                    for _ in range(12):
                        line = handle.readline()
                        if not line:
                            break
                        if line.startswith(_REQUEST_ID_LINE_PREFIX):
                            candidate_request_id = line.removeprefix(_REQUEST_ID_LINE_PREFIX).strip()
                            if candidate_request_id == request_id:
                                bundle_dir = markdown_path.parent
                                manifest_path = bundle_dir / REPORT_BUNDLE_MANIFEST_FILENAME
                                html_path = bundle_dir / REPORT_REFINED_HTML_FILENAME
                                preferred_markdown_path = bundle_dir / REPORT_REFINED_MARKDOWN_FILENAME
                                analysis_result_path = bundle_dir / ANALYSIS_RESULT_FILENAME
                                should_refresh_preferred = not preferred_markdown_path.is_file()
                                if not should_refresh_preferred and preferred_markdown_path.is_file():
                                    try:
                                        preferred_content = preferred_markdown_path.read_text(encoding="utf-8")
                                        should_refresh_preferred = (
                                            "<think>" in preferred_content
                                            or _REFINED_REPORT_MARKER_V3 not in preferred_content
                                        )
                                    except OSError:
                                        should_refresh_preferred = False
                                if should_refresh_preferred and analysis_result_path.is_file():
                                    manifest_payload: dict[str, object] | None = None
                                    if manifest_path.is_file():
                                        try:
                                            loaded_manifest = load_report_bundle_manifest(bundle_dir)
                                        except (FileNotFoundError, OSError, ValueError, json.JSONDecodeError):
                                            loaded_manifest = None
                                        if isinstance(loaded_manifest, dict):
                                            manifest_payload = loaded_manifest
                                    try:
                                        saved_result = AnalyzeResponse.model_validate(
                                            json.loads(analysis_result_path.read_text(encoding="utf-8"))
                                        )
                                        saved_job = _build_saved_bundle_job(
                                            bundle_dir=bundle_dir,
                                            manifest=manifest_payload,
                                            result=saved_result,
                                        )
                                        return self.ensure_markdown_report(
                                            job=saved_job,
                                            result=saved_result,
                                            translation_context=build_report_translation_context_from_result(saved_result),
                                        )
                                    except Exception:
                                        pass
                                if not preferred_markdown_path.is_file():
                                    preferred_markdown_path = markdown_path
                                if not html_path.is_file():
                                    html_path = bundle_dir / REPORT_HTML_FILENAME
                                translated_markdown_path = bundle_dir / REPORT_ZH_MARKDOWN_FILENAME
                                translated_html_path = bundle_dir / REPORT_ZH_HTML_FILENAME
                                return JobReportArtifact(
                                    bundle_dir=bundle_dir,
                                    manifest_path=manifest_path,
                                    markdown_path=preferred_markdown_path,
                                    html_path=html_path,
                                    raw_markdown_path=markdown_path,
                                    raw_html_path=bundle_dir / REPORT_HTML_FILENAME,
                                    translated_markdown_path=(
                                        translated_markdown_path if translated_markdown_path.is_file() else None
                                    ),
                                    translated_html_path=(
                                        translated_html_path if translated_html_path.is_file() else None
                                    ),
                                    analysis_result_path=(
                                        analysis_result_path if analysis_result_path.is_file() else None
                                    ),
                                    report_uri=build_job_report_uri(request_id),
                                    result_uri=build_job_result_uri(request_id),
                                )
                            break
            except OSError:
                continue

        return None

    def upgrade_all_bundles(
        self,
        *,
        concurrency: int = 2,
        on_progress: Callable[[str, bool, str | None], None] | None = None,
        refinement_context: ReportTranslationContext | None = None,
        translation_context_override: ReportTranslationContext | None = None,
        retranslate: bool = False,
    ) -> dict[str, int]:
        """Upgrade every stored bundle that lacks a v3 LLM-refined report.

        Scans all job directories, skips bundles that already carry the v3 marker,
        and calls ensure_markdown_report (LLM refinement + translation) for the rest.

        Args:
            concurrency: Maximum parallel LLM calls (keep ≤3 to stay within rate limits).
            on_progress: Optional callback invoked after each bundle.  Receives
                (bundle_id, success, error_message_or_None).
            refinement_context: When provided, overrides the per-bundle LLM provider/model
                for refinement (useful to force a specific provider such as MiniMax).
            translation_context_override: When provided, overrides the translation provider/model
                for all bundles (useful when original analysis provider is unavailable).
            retranslate: When True, also processes bundles that are already v3 but are
                missing a Chinese translation file. Use with translation_context_override
                to back-fill translations using a different provider.

        Returns:
            Dict with keys ``total``, ``upgraded``, ``skipped``, ``failed``.
        """
        jobs_dir = self._base_dir / "jobs"
        stats: dict[str, int] = {"total": 0, "upgraded": 0, "skipped": 0, "failed": 0}
        if not jobs_dir.is_dir():
            return stats

        candidates: list[Path] = []
        for bundle_dir in sorted(jobs_dir.iterdir()):
            if not bundle_dir.is_dir():
                continue
            if not (bundle_dir / ANALYSIS_RESULT_FILENAME).is_file():
                continue
            preferred = bundle_dir / REPORT_REFINED_MARKDOWN_FILENAME
            if preferred.is_file():
                try:
                    content = preferred.read_text(encoding="utf-8")
                    if _REFINED_REPORT_MARKER_V3 in content:
                        # In retranslate mode, include bundles missing a zh file
                        if retranslate and not (bundle_dir / REPORT_ZH_MARKDOWN_FILENAME).is_file():
                            candidates.append(bundle_dir)
                        else:
                            stats["skipped"] += 1
                        continue
                except OSError:
                    pass
            candidates.append(bundle_dir)

        stats["total"] = len(candidates) + stats["skipped"]
        _stats_lock = threading.Lock()

        def _upgrade_one(bundle_dir: Path) -> None:
            try:
                saved_result = AnalyzeResponse.model_validate(
                    json.loads((bundle_dir / ANALYSIS_RESULT_FILENAME).read_text(encoding="utf-8"))
                )
                manifest_payload: dict[str, object] | None = None
                manifest_path = bundle_dir / REPORT_BUNDLE_MANIFEST_FILENAME
                if manifest_path.is_file():
                    try:
                        loaded = load_report_bundle_manifest(bundle_dir)
                        if isinstance(loaded, dict):
                            manifest_payload = loaded
                    except Exception:
                        pass
                saved_job = _build_saved_bundle_job(
                    bundle_dir=bundle_dir,
                    manifest=manifest_payload,
                    result=saved_result,
                )
                self.ensure_markdown_report(
                    job=saved_job,
                    result=saved_result,
                    translation_context=build_report_translation_context_from_result(saved_result),
                    refinement_context=refinement_context,
                    translation_context_override=translation_context_override,
                )
                with _stats_lock:
                    stats["upgraded"] += 1
                if on_progress is not None:
                    on_progress(bundle_dir.name, True, None)
            except Exception as exc:
                with _stats_lock:
                    stats["failed"] += 1
                logger.warning(
                    "upgrade_all_bundles: failed on %s (%s: %s)",
                    bundle_dir.name,
                    type(exc).__name__,
                    str(exc)[:300],
                )
                if on_progress is not None:
                    on_progress(bundle_dir.name, False, f"{type(exc).__name__}: {exc}")

        with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as executor:
            futures = [executor.submit(_upgrade_one, d) for d in candidates]
            for f in concurrent.futures.as_completed(futures):
                f.result()  # exceptions handled inside _upgrade_one

        return stats


def build_report_translation_context(
    *,
    runtime_config: Mapping[str, Any],
    enabled: bool,
) -> ReportTranslationContext | None:
    if not enabled:
        return None

    provider = str(runtime_config.get("llm_provider") or "").strip()
    model = str(
        runtime_config.get("quick_think_llm")
        or runtime_config.get("deep_think_llm")
        or ""
    ).strip()
    if not provider or not model:
        return None

    output_language = str(runtime_config.get("output_language") or "").strip().lower()
    if output_language and ("chinese" in output_language or "中文" in output_language):
        return None

    return ReportTranslationContext(
        provider=provider,
        model=model,
        base_url=str(runtime_config.get("backend_url") or "").strip() or None,
        reasoning_effort=str(runtime_config.get("openai_reasoning_effort") or "").strip() or None,
        thinking_level=str(runtime_config.get("google_thinking_level") or "").strip() or None,
        anthropic_effort=str(runtime_config.get("anthropic_effort") or "").strip() or None,
    )


def translate_report_markdown(markdown: str, context: ReportTranslationContext) -> str:
    from tradingagents.llm_clients import create_llm_client

    client_kwargs: dict[str, Any] = {}
    if context.reasoning_effort:
        client_kwargs["reasoning_effort"] = context.reasoning_effort
    if context.thinking_level:
        client_kwargs["thinking_level"] = context.thinking_level
    if context.anthropic_effort:
        client_kwargs["effort"] = context.anthropic_effort

    llm = create_llm_client(
        provider=context.provider,
        model=context.model,
        base_url=context.base_url,
        **client_kwargs,
    ).get_llm()

    response = llm.invoke(
        [
            (
                "system",
                "You translate English investment research reports into Simplified Chinese. "
                "Preserve the Markdown structure exactly, including headings, tables, bullet lists, blockquotes, and code fences. "
                "Keep ticker symbols, Request ID, Job ID, provider names, model names, URLs, file names, and numeric values unchanged. "
                "Keep uppercase action labels such as BUY, HOLD, and SELL unchanged when they appear as ratings. "
                "Return only the translated Markdown document with no preamble or code fences.",
            ),
            (
                "human",
                "Translate the following Markdown report into Simplified Chinese.\n\n"
                "BEGIN MARKDOWN\n"
                f"{markdown}\n"
                "END MARKDOWN",
            ),
        ]
    )
    translated = _unwrap_markdown_fences(strip_think_blocks(str(response.content)) or "")
    translated = translated.strip()
    if not translated:
        raise ValueError("translated report markdown was empty")
    return translated + "\n"


def build_report_llm_context_from_result(
    result: AnalyzeResponse,
) -> ReportTranslationContext | None:
    """Build an LLM context for report refinement from a completed analysis result.
    Unlike build_report_translation_context_from_result, this succeeds for any output language.
    """
    provider = str(result.llm_provider or "").strip()
    model = str(result.deep_model or result.quick_model or "").strip()
    if not provider or not model:
        return None
    return ReportTranslationContext(
        provider=provider,
        model=model,
    )


def refine_report_markdown_with_llm(
    *,
    raw_markdown: str,
    context: ReportTranslationContext,
) -> str:
    """Use LLM to produce a high-fidelity, evidence-preserving, de-duplicated research report."""
    from tradingagents.llm_clients import create_llm_client

    client_kwargs: dict[str, Any] = {}
    if context.reasoning_effort:
        client_kwargs["reasoning_effort"] = context.reasoning_effort
    if context.thinking_level:
        client_kwargs["thinking_level"] = context.thinking_level
    if context.anthropic_effort:
        client_kwargs["effort"] = context.anthropic_effort

    llm = create_llm_client(
        provider=context.provider,
        model=context.model,
        base_url=context.base_url,
        **client_kwargs,
    ).get_llm()

    response = llm.invoke(
        [
            ("system", _REFINEMENT_SYSTEM_PROMPT),
            (
                "human",
                "Refine the following raw stock analysis report according to the system instructions.\n\n"
                "BEGIN RAW REPORT\n"
                f"{raw_markdown}\n"
                "END RAW REPORT",
            ),
        ]
    )

    refined = _unwrap_markdown_fences(strip_think_blocks(str(response.content)) or "")
    refined = refined.strip()
    if not refined:
        raise ValueError("LLM report refinement produced empty output")

    # Ensure the v3 marker is present even if the LLM omitted it
    if _REFINED_REPORT_MARKER_V3 not in refined:
        lines = refined.splitlines(keepends=True)
        inserted = False
        for i, line in enumerate(lines):
            if line.strip().startswith("## "):
                lines.insert(i, _REFINED_REPORT_MARKER_V3 + "\n\n")
                inserted = True
                break
        if not inserted:
            lines.insert(0, _REFINED_REPORT_MARKER_V3 + "\n\n")
        refined = "".join(lines)

    return refined + "\n"


def _extract_document_title(markdown: str, fallback: str) -> str:
    for line in markdown.splitlines():
        stripped = line.strip()
        if stripped.startswith("# "):
            title = stripped[2:].strip()
            if title:
                return title
    return fallback


def _render_saved_report_html(
    *,
    job: AnalysisJob,
    result: AnalyzeResponse | None,
    markdown: str,
    raw_markdown_uri: str,
    language_label: str,
    result_uri: str | None,
) -> str:
    lead = (
        f"{language_label} | Status {job.status.upper()} | "
        f"Final action {result.final_action if result is not None else 'N/A'} | "
        f"Provider {result.llm_provider if result is not None else 'N/A'}"
    )
    meta_items = [
        ("Language", language_label),
        ("Status", job.status.upper()),
        ("Request ID", job.request_id),
        ("Ticker", job.ticker),
        ("Analysis Date", job.analysis_date),
        ("Finished At", job.finished_at or "In progress"),
        ("Final Action", result.final_action if result is not None else "N/A"),
        ("Provider", result.llm_provider if result is not None else "N/A"),
    ]
    return render_markdown_document_html(
        title=_extract_document_title(markdown, f"{job.ticker} Research Report"),
        markdown=markdown,
        raw_markdown_uri=raw_markdown_uri,
        lead=lead,
        result_uri=result_uri,
        meta_items=meta_items,
    )


def _build_report_header_lines(
    *,
    job: AnalysisJob,
    result: AnalyzeResponse | None,
) -> list[str]:
    lines = [
        f"# {job.ticker} Analysis Report",
        "",
        f"- Request ID: {job.request_id}",
        f"- Job ID: {job.job_id}",
        f"- Status: {job.status}",
        f"- Ticker: {job.ticker}",
        f"- Analysis date: {job.analysis_date}",
    ]

    if job.finished_at:
        lines.append(f"- Finished at: {job.finished_at}")
    if job.duration_ms is not None:
        lines.append(f"- Duration ms: {job.duration_ms}")

    if result is not None:
        lines.extend(
            [
                f"- Provider: {result.llm_provider}",
                f"- Deep model: {result.deep_model}",
                f"- Quick model: {result.quick_model}",
                f"- Final action: {result.final_action}",
                "",
            ]
        )

    return lines


def _append_terminal_status_section(lines: list[str], job: AnalysisJob) -> str:
    lines.extend(
        [
            "",
            "## Terminal Status",
            "",
            job.status.upper(),
            "",
            "## Error",
            "",
            (job.error.message if job.error is not None else "No result payload is available."),
            "",
        ]
    )
    if job.error is not None and job.error.code:
        lines.extend(["## Error Code", "", job.error.code, ""])
    return "\n".join(lines)


def render_job_raw_report_markdown(
    *,
    job: AnalysisJob,
    result: AnalyzeResponse | None,
) -> str:
    lines = _build_report_header_lines(job=job, result=result)

    if result is None:
        return _append_terminal_status_section(lines, job)

    sections = [
        ("Executive Decision", strip_think_blocks(result.final_decision_text)),
        ("Market Report", strip_think_blocks(result.reports.market)),
        ("Sentiment Report", strip_think_blocks(result.reports.sentiment)),
        ("News Report", strip_think_blocks(result.reports.news)),
        ("Fundamentals Report", strip_think_blocks(result.reports.fundamentals)),
        ("Investment Plan", strip_think_blocks(result.reports.investment_plan)),
        ("Trader Plan", strip_think_blocks(result.reports.trader_plan)),
        ("Final Decision", strip_think_blocks(result.reports.final_decision)),
        (
            "Investment Debate",
            strip_think_blocks(
                result.investment_debate.judge_decision
                or result.investment_debate.current_response
                or result.investment_debate.history
            ),
        ),
        (
            "Risk Debate",
            strip_think_blocks(result.risk_debate.judge_decision or result.risk_debate.history),
        ),
    ]

    for title, value in sections:
        lines.extend([f"## {title}", "", value or "(empty)", ""])

    return "\n".join(lines)


def _clean_digest_text(text: str) -> str:
    normalized = _MARKDOWN_LINK_RE.sub(r"\1", text)
    normalized = _CODE_SPAN_RE.sub(r"\1", normalized)
    normalized = normalized.replace("**", "").replace("__", "")
    normalized = re.sub(r"\s+", " ", normalized)
    return normalized.strip(" -*_`\t")


def _normalize_digest_key(text: str) -> str:
    normalized = _clean_digest_text(text).lower()
    normalized = re.sub(r"[^a-z0-9\u3400-\u4dbf\u4e00-\u9fff%$ ]+", "", normalized)
    normalized = re.sub(r"\s+", " ", normalized)
    return normalized.strip()


def _is_low_signal_sentence(text: str) -> bool:
    normalized = _clean_digest_text(text)
    if not normalized:
        return True
    return any(pattern.search(normalized) for pattern in _LOW_SIGNAL_SENTENCE_PATTERNS)


def _extract_digest_sentences(text: str | None) -> list[str]:
    cleaned = strip_think_blocks(text or "") or ""
    cleaned = _unwrap_markdown_fences(cleaned)
    if not cleaned:
        return []

    fragments: list[str] = []
    inside_think_block = False
    for raw_line in cleaned.splitlines():
        stripped = raw_line.strip()
        lowered = stripped.lower()
        if "<think>" in lowered:
            inside_think_block = "</think>" not in lowered
            continue
        if inside_think_block:
            if not stripped or "</think>" in lowered:
                inside_think_block = False
            continue
        if (
            not stripped
            or stripped.startswith("#")
            or stripped == "(empty)"
            or _TABLE_SEPARATOR_RE.match(stripped)
            or _HR_RE.match(stripped)
            or stripped.startswith("|")
        ):
            continue
        stripped = re.sub(r"^[-*]\s+", "", stripped)
        stripped = re.sub(r"^\d+\.\s+", "", stripped)
        stripped = re.sub(r"^>\s?", "", stripped)
        stripped = _clean_digest_text(stripped)
        if not stripped:
            continue
        for sentence in _SENTENCE_BOUNDARY_RE.split(stripped):
            normalized = _clean_digest_text(sentence)
            if len(normalized) < 8:
                continue
            if normalized.upper() in {"BUY", "HOLD", "SELL", "OVERWEIGHT", "UNDERWEIGHT"}:
                continue
            if _is_low_signal_sentence(normalized):
                continue
            fragments.append(normalized)
    return fragments


def _collect_unique_digest_points(
    *texts: str | None,
    limit: int,
    seen_points: list[str] | None = None,
) -> list[str]:
    points: list[str] = []
    seen = {
        normalized
        for normalized in (_normalize_digest_key(point) for point in (seen_points or []))
        if normalized
    }
    for text in texts:
        for sentence in _extract_digest_sentences(text):
            key = _normalize_digest_key(sentence)
            if not key or key in seen:
                continue
            seen.add(key)
            points.append(sentence)
            if len(points) >= limit:
                return points
    return points


def _append_compact_section(
    lines: list[str],
    *,
    title: str,
    points: list[str],
    fallback: str,
    table_rows: list[tuple[str, str]] | None = None,
    markdown_tables: list[str] | None = None,
    excerpts: list[tuple[str, str]] | None = None,
) -> None:
    lines.extend([f"## {title}", ""])
    if points:
        for point in points:
            lines.append(f"- {point}")
    else:
        lines.append(fallback)
    if table_rows:
        lines.extend(["", "| Metric | Value |", "| --- | --- |"])
        for label, value in table_rows:
            lines.append(f"| {label} | {value} |")
    for table in markdown_tables or []:
        lines.extend(["", table.strip(), ""])
    for excerpt_title, excerpt_body in excerpts or []:
        lines.extend(["", f"### {excerpt_title}", "", excerpt_body.strip(), ""])
    lines.append("")


def _extract_markdown_heading_blocks(text: str) -> list[tuple[int, str, str]]:
    blocks: list[tuple[int, str, str]] = []
    current_level: int | None = None
    current_title: str | None = None
    current_lines: list[str] = []

    for line in text.splitlines():
        match = _HEADING_RE.match(line)
        if match:
            if current_title is not None:
                blocks.append((current_level or 0, current_title, "\n".join(current_lines).strip()))
            current_level = len(match.group(1))
            current_title = match.group(2).strip()
            current_lines = []
            continue
        if current_title is not None:
            current_lines.append(line)

    if current_title is not None:
        blocks.append((current_level or 0, current_title, "\n".join(current_lines).strip()))
    return blocks


def _extract_markdown_tables(
    text: str,
    *,
    limit: int = 1,
    max_lines_per_table: int = 10,
) -> list[str]:
    tables: list[str] = []
    current_table: list[str] = []
    seen: set[str] = set()

    for line in text.splitlines() + [""]:
        stripped = line.strip()
        if stripped.startswith("|"):
            current_table.append(line.rstrip())
            continue
        if current_table:
            table_text = "\n".join(current_table[:max_lines_per_table]).strip()
            if table_text and table_text not in seen and len(current_table) >= 2:
                tables.append(table_text)
                seen.add(table_text)
                if len(tables) >= limit:
                    return tables
            current_table = []

    return tables


def _compact_markdown_block(
    body: str,
    *,
    max_text_items: int = 5,
    max_tables: int = 1,
    max_lines_per_table: int = 10,
) -> str:
    if not body:
        return ""

    excerpt_lines: list[str] = []
    seen_points: set[str] = set()
    seen_tables: set[str] = set()
    text_items = 0
    tables_used = 0
    raw_lines = body.splitlines()
    index = 0

    while index < len(raw_lines):
        stripped = raw_lines[index].strip()
        if not stripped or stripped.startswith("#") or _HR_RE.match(stripped):
            index += 1
            continue

        if stripped.startswith("|"):
            table_block: list[str] = []
            while index < len(raw_lines) and raw_lines[index].strip().startswith("|"):
                table_block.append(raw_lines[index].rstrip())
                index += 1
            table_text = "\n".join(table_block[:max_lines_per_table]).strip()
            if table_text and table_text not in seen_tables and tables_used < max_tables and len(table_block) >= 2:
                if excerpt_lines and excerpt_lines[-1] != "":
                    excerpt_lines.append("")
                excerpt_lines.extend(table_block[:max_lines_per_table])
                excerpt_lines.append("")
                seen_tables.add(table_text)
                tables_used += 1
            continue

        if text_items < max_text_items:
            candidate = stripped
            candidate = re.sub(r"^[-*]\s+", "", candidate)
            candidate = re.sub(r"^\d+\.\s+", "", candidate)
            candidate = re.sub(r"^>\s?", "", candidate)
            extracted_sentences = _extract_digest_sentences(candidate) or [_clean_digest_text(candidate)]
            for sentence in extracted_sentences:
                normalized_key = _normalize_digest_key(sentence)
                if not normalized_key or normalized_key in seen_points or _is_low_signal_sentence(sentence):
                    continue
                excerpt_lines.append(f"- {sentence}")
                seen_points.add(normalized_key)
                text_items += 1
                if text_items >= max_text_items:
                    break

        index += 1

    while excerpt_lines and not excerpt_lines[-1].strip():
        excerpt_lines.pop()
    return "\n".join(excerpt_lines).strip()


def _select_heading_block_excerpts(
    text: str,
    *,
    keywords: list[str],
    limit: int = 2,
    max_text_items: int = 5,
    max_tables: int = 1,
) -> list[tuple[str, str]]:
    excerpts: list[tuple[str, str]] = []
    seen_titles: set[str] = set()
    lowered_keywords = [keyword.lower() for keyword in keywords]

    for _level, title, body in _extract_markdown_heading_blocks(text):
        lowered_title = title.lower()
        if not any(keyword in lowered_title for keyword in lowered_keywords):
            continue
        excerpt_body = _compact_markdown_block(
            body,
            max_text_items=max_text_items,
            max_tables=max_tables,
        )
        if not excerpt_body:
            continue
        normalized_title = title.strip().lower()
        if normalized_title in seen_titles:
            continue
        excerpts.append((title.strip(), excerpt_body))
        seen_titles.add(normalized_title)
        if len(excerpts) >= limit:
            break

    return excerpts


def _extract_execution_plan_rows(*texts: str) -> list[tuple[str, str]]:
    combined = "\n\n".join(text for text in texts if text)
    if not combined:
        return []

    row_specs = [
        ("Decision", [r"(?:My decision|Decision|最终交易建议|最终建议|最终决策)[:：]\**\s*([^\n]+)", r"\*\*My decision[:：]?\s*([^*\n]+)"] ),
        ("Entry", [r"(?:Entry|Entry target|建仓|入场)[:：]\**\s*([^\n]+)"] ),
        ("Scaling", [r"(?:Scaling|Scale in|加仓|分批)[:：]\**\s*([^\n]+)"] ),
        ("Stop-loss", [r"(?:Stop-loss|Stop loss|止损)[^:\n]*[:：]\**\s*([^\n]+)"] ),
        ("Profit Target", [r"(?:Exit targets|Take-profit|Take profit|止盈|目标价|目标上行)[^:\n]*[:：]\**\s*([^\n]+)"] ),
        ("Time Horizon", [r"(?:Time horizon|Holding period|时间周期|时间范围)[:：]\**\s*([^\n]+)"] ),
        ("Position Sizing", [r"(?:Position sizing|Position size|Position strategy|仓位策略|仓位)[:：]\**\s*([^\n]+)"] ),
    ]

    rows: list[tuple[str, str]] = []
    seen: set[str] = set()
    for label, patterns in row_specs:
        value = _extract_regex(combined, patterns)
        if value is None:
            continue
        cleaned_value = _clean_digest_text(value)
        if not cleaned_value:
            continue
        normalized_key = f"{label.lower()}::{_normalize_digest_key(cleaned_value)}"
        if normalized_key in seen:
            continue
        seen.add(normalized_key)
        rows.append((label, cleaned_value))
    return rows


def _extract_monitoring_rows(market_report: str) -> list[tuple[str, str]]:
    rows = [
        ("Current Price", _ensure_dollar_prefix(_extract_regex(market_report, [r"(?:Close Price|Current Price|Close)[:：]\**\s*(\$?[0-9.]+)", r"收盘价[:：]\**\s*(\$?[0-9.]+)"]))),
        ("Support", _build_price_band(
            _pick_first_nonempty(
                _extract_table_price_value(market_report, "Support 1"),
                _extract_table_value(market_report, "Support 1"),
                _extract_table_price_value(market_report, "即时支撑"),
                _extract_table_value(market_report, "即时支撑"),
            ),
            _pick_first_nonempty(
                _extract_table_price_value(market_report, "Support 2"),
                _extract_table_value(market_report, "Support 2"),
                _extract_table_price_value(market_report, "强支撑"),
                _extract_table_value(market_report, "强支撑"),
            ),
        )),
        ("Resistance", _build_price_band(
            _pick_first_nonempty(
                _extract_table_price_value(market_report, "Resistance 1"),
                _extract_table_value(market_report, "Resistance 1"),
                _extract_table_price_value(market_report, "即时阻力"),
                _extract_table_value(market_report, "即时阻力"),
            ),
            _pick_first_nonempty(
                _extract_table_price_value(market_report, "Resistance 2"),
                _extract_table_value(market_report, "Resistance 2"),
                _extract_table_price_value(market_report, "中级阻力"),
                _extract_table_value(market_report, "中级阻力"),
            ),
        )),
        ("RSI", _pick_first_nonempty(_extract_table_value(market_report, "RSI"), _extract_table_value(market_report, "RSI (14)"))),
        ("MACD", _pick_first_nonempty(_extract_table_value(market_report, "MACD"), _extract_regex(market_report, [r"MACD[^\n]*[:：]\s*([-0-9.]+)"]))),
    ]
    return [(label, value) for label, value in rows if value]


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


def _build_price_band(*values: str | None) -> str | None:
    unique_values: list[str] = []
    for value in values:
        if value is None:
            continue
        stripped = value.strip()
        if stripped and stripped not in unique_values:
            unique_values.append(stripped)
    return " / ".join(unique_values) or None


def _extract_market_snapshot_rows(market_report: str) -> list[tuple[str, str]]:
    current_price = _ensure_dollar_prefix(
        _pick_first_nonempty(
            _extract_regex(market_report, [r"Current Price[:：]\**\s*(\$?[0-9.]+)", r"当前价格[:：]\**\s*(\$?[0-9.]+)"]),
            _extract_table_price_value(market_report, "Current Price"),
            _extract_table_value(market_report, "Current Price"),
            _extract_table_value(market_report, "当前价格"),
            _extract_table_value(market_report, "价格"),
        )
    )
    fifty_sma = _pick_first_nonempty(
        _extract_table_price_value(market_report, "50 SMA"),
        _extract_table_value(market_report, "50 SMA"),
        _extract_regex(market_report, [r"50 SMA\s*\((\$?[0-9.]+)", r"50 SMA[:：]\s*(\$?[0-9.]+)"]),
    )
    two_hundred_sma = _pick_first_nonempty(
        _extract_table_price_value(market_report, "200 SMA"),
        _extract_table_value(market_report, "200 SMA"),
        _extract_regex(market_report, [r"200 SMA\s*\((\$?[0-9.]+)", r"200 SMA[:：]\s*(\$?[0-9.]+)"]),
    )
    rsi = _pick_first_nonempty(
        _extract_table_value(market_report, "RSI"),
        _extract_table_value(market_report, "RSI (14)"),
        _extract_regex(market_report, [r"RSI[^\n]*[:：]\s*([0-9.]+)"]),
    )
    macd = _pick_first_nonempty(
        _extract_table_value(market_report, "MACD"),
        _extract_regex(market_report, [r"MACD[^\n]*[:：]\s*([-0-9.]+)"]),
    )
    support_band = _build_price_band(
        _pick_first_nonempty(
            _extract_table_price_value(market_report, "Support 1"),
            _extract_table_price_value(market_report, "支撑 1"),
            _extract_table_price_value(market_report, "即时支撑"),
            _extract_table_value(market_report, "Support 1"),
            _extract_table_value(market_report, "支撑 1"),
            _extract_table_value(market_report, "即时支撑"),
        ),
        _pick_first_nonempty(
            _extract_table_price_value(market_report, "Support 2"),
            _extract_table_price_value(market_report, "支撑 2"),
            _extract_table_price_value(market_report, "强支撑"),
            _extract_table_value(market_report, "Support 2"),
            _extract_table_value(market_report, "支撑 2"),
            _extract_table_value(market_report, "强支撑"),
        ),
        _pick_first_nonempty(
            _extract_table_price_value(market_report, "Support 3"),
            _extract_table_price_value(market_report, "支撑 3"),
            _extract_table_price_value(market_report, "主要支撑"),
            _extract_table_value(market_report, "Support 3"),
            _extract_table_value(market_report, "支撑 3"),
            _extract_table_value(market_report, "主要支撑"),
        ),
    )
    resistance_band = _build_price_band(
        _pick_first_nonempty(
            _extract_table_price_value(market_report, "Resistance 1"),
            _extract_table_price_value(market_report, "阻力 1"),
            _extract_table_price_value(market_report, "即时阻力"),
            _extract_table_value(market_report, "Resistance 1"),
            _extract_table_value(market_report, "阻力 1"),
            _extract_table_value(market_report, "即时阻力"),
        ),
        _pick_first_nonempty(
            _extract_table_price_value(market_report, "Resistance 2"),
            _extract_table_price_value(market_report, "阻力 2"),
            _extract_table_price_value(market_report, "中级阻力"),
            _extract_table_value(market_report, "Resistance 2"),
            _extract_table_value(market_report, "阻力 2"),
            _extract_table_value(market_report, "中级阻力"),
        ),
        _pick_first_nonempty(
            _extract_table_price_value(market_report, "Resistance 3"),
            _extract_table_price_value(market_report, "阻力 3"),
            _extract_table_price_value(market_report, "强阻力"),
            _extract_table_value(market_report, "Resistance 3"),
            _extract_table_value(market_report, "阻力 3"),
            _extract_table_value(market_report, "强阻力"),
        ),
    )

    rows = [
        ("Current Price", current_price),
        ("50 SMA", fifty_sma),
        ("200 SMA", two_hundred_sma),
        ("RSI", rsi),
        ("MACD", macd),
        ("Support Band", support_band),
        ("Resistance Band", resistance_band),
    ]
    return [(label, value) for label, value in rows if value]


def _extract_fundamentals_snapshot_rows(fundamentals_report: str) -> list[tuple[str, str]]:
    rows = [
        (
            "PE Ratio",
            _pick_first_nonempty(
                _extract_table_value(fundamentals_report, "PE Ratio（TTM）"),
                _extract_table_value(fundamentals_report, "PE Ratio"),
            ),
        ),
        (
            "Forward PE",
            _extract_table_value(fundamentals_report, "Forward PE"),
        ),
        (
            "Cash Position",
            _pick_first_nonempty(
                _extract_table_value(fundamentals_report, "Cash Position"),
                _extract_table_value(fundamentals_report, "Cash & ST Investments"),
                _extract_table_value(fundamentals_report, "现金"),
            ),
        ),
        (
            "Free Cash Flow",
            _pick_first_nonempty(
                _extract_table_value(fundamentals_report, "Free Cash Flow"),
                _extract_table_value(fundamentals_report, "自由现金流"),
            ),
        ),
        (
            "Debt/Equity",
            _pick_first_nonempty(
                _extract_table_value(fundamentals_report, "Debt/Equity"),
                _extract_table_value(fundamentals_report, "债务权益比"),
            ),
        ),
        (
            "Market Cap",
            _pick_first_nonempty(
                _extract_table_value(fundamentals_report, "Market Cap"),
                _extract_table_value(fundamentals_report, "市值"),
            ),
        ),
    ]
    return [(label, value) for label, value in rows if value]


def render_job_report_markdown(
    *,
    job: AnalysisJob,
    result: AnalyzeResponse | None,
) -> str:
    lines = _build_report_header_lines(job=job, result=result)

    if result is None:
        return _append_terminal_status_section(lines, job)

    if lines and lines[-1] == "":
        lines.insert(len(lines) - 1, _REFINED_REPORT_MARKER)
    else:
        lines.extend([_REFINED_REPORT_MARKER, ""])

    market_report = strip_think_blocks(result.reports.market) or ""
    sentiment_report = strip_think_blocks(result.reports.sentiment) or ""
    news_report = strip_think_blocks(result.reports.news) or ""
    fundamentals_report = strip_think_blocks(result.reports.fundamentals) or ""
    investment_plan = strip_think_blocks(result.reports.investment_plan) or ""
    trader_plan = strip_think_blocks(result.reports.trader_plan) or ""
    final_decision = strip_think_blocks(result.reports.final_decision) or ""
    investment_debate = strip_think_blocks(
        result.investment_debate.judge_decision
        or result.investment_debate.current_response
        or result.investment_debate.history
    ) or ""
    risk_debate = strip_think_blocks(result.risk_debate.judge_decision or result.risk_debate.history) or ""
    execution_rows = _extract_execution_plan_rows(
        result.final_decision_text or "",
        final_decision,
        investment_plan,
        trader_plan,
    )
    monitoring_rows = _extract_monitoring_rows(market_report)

    executive_points = [f"Final action remains {result.final_action}."]
    executive_points.extend(
        _collect_unique_digest_points(
            result.final_decision_text,
            final_decision,
            investment_plan,
            result.market_summary,
            result.fundamentals_summary,
            result.risk_debate_summary,
            limit=5,
            seen_points=executive_points,
        )
    )
    _append_compact_section(
        lines,
        title="Executive Decision",
        points=executive_points,
        fallback=f"Final action remains {result.final_action}.",
        excerpts=_select_heading_block_excerpts(
            final_decision,
            keywords=["key decision", "investment thesis", "strategic execution", "conclusion"],
            limit=2,
            max_text_items=4,
            max_tables=1,
        ),
    )

    _append_compact_section(
        lines,
        title="Market Report",
        points=_collect_unique_digest_points(result.market_summary, market_report, limit=6),
        fallback="Market report did not produce a concise summary.",
        table_rows=_extract_market_snapshot_rows(market_report),
        markdown_tables=_extract_markdown_tables(market_report, limit=1),
        excerpts=_select_heading_block_excerpts(
            market_report,
            keywords=[
                "executive summary",
                "detailed trend",
                "critical support",
                "technical scenarios",
                "actionable recommendations",
                "recommended indicators",
            ],
            limit=3,
            max_text_items=5,
            max_tables=1,
        ),
    )
    _append_compact_section(
        lines,
        title="Sentiment Report",
        points=_collect_unique_digest_points(result.sentiment_summary, sentiment_report, limit=6),
        fallback="Sentiment report did not produce a concise summary.",
        markdown_tables=_extract_markdown_tables(sentiment_report, limit=1),
        excerpts=_select_heading_block_excerpts(
            sentiment_report,
            keywords=[
                "current stock performance",
                "key developments",
                "bullish arguments",
                "bearish arguments",
                "analyst sentiment",
                "actionable insights",
                "key risks",
            ],
            limit=3,
            max_text_items=5,
            max_tables=1,
        ),
    )
    _append_compact_section(
        lines,
        title="News Report",
        points=_collect_unique_digest_points(result.news_summary, news_report, limit=6),
        fallback="News report did not produce a concise summary.",
        markdown_tables=_extract_markdown_tables(news_report, limit=1),
        excerpts=_select_heading_block_excerpts(
            news_report,
            keywords=[
                "oracle-specific",
                "macroeconomic",
                "bull case",
                "bear case",
                "investment thesis",
                "technical & sentiment",
                "actionable insights",
                "key risks",
            ],
            limit=3,
            max_text_items=5,
            max_tables=1,
        ),
    )
    _append_compact_section(
        lines,
        title="Fundamentals Report",
        points=_collect_unique_digest_points(result.fundamentals_summary, fundamentals_report, limit=6),
        fallback="Fundamentals report did not produce a concise summary.",
        table_rows=_extract_fundamentals_snapshot_rows(fundamentals_report),
        markdown_tables=_extract_markdown_tables(fundamentals_report, limit=1),
        excerpts=_select_heading_block_excerpts(
            fundamentals_report,
            keywords=[
                "executive summary",
                "valuation metrics",
                "profitability",
                "financial health",
                "cash flow",
                "balance sheet",
                "key risks",
            ],
            limit=3,
            max_text_items=5,
            max_tables=1,
        ),
    )
    _append_compact_section(
        lines,
        title="Investment Plan",
        points=_collect_unique_digest_points(investment_plan, final_decision, trader_plan, result.investment_debate_summary, limit=6),
        fallback="Investment plan did not produce executable guidance.",
        table_rows=execution_rows,
        excerpts=_select_heading_block_excerpts(
            final_decision + "\n\n" + investment_plan,
            keywords=["strategic execution", "trading plan", "actionable recommendations", "key monitoring"],
            limit=2,
            max_text_items=5,
            max_tables=1,
        ),
    )
    _append_compact_section(
        lines,
        title="Trader Plan",
        points=_collect_unique_digest_points(trader_plan, market_report, result.market_summary, result.sentiment_summary, limit=6),
        fallback="Trader plan did not produce actionable trading guidance.",
        table_rows=monitoring_rows,
        excerpts=_select_heading_block_excerpts(
            market_report + "\n\n" + trader_plan,
            keywords=["actionable recommendations", "recommended indicators", "key monitoring", "technical scenarios"],
            limit=2,
            max_text_items=5,
            max_tables=1,
        ),
    )
    _append_compact_section(
        lines,
        title="Final Decision",
        points=_collect_unique_digest_points(final_decision, result.final_decision_text, investment_plan, result.risk_debate_summary, limit=6),
        fallback=f"Final action remains {result.final_action}.",
        excerpts=_select_heading_block_excerpts(
            final_decision,
            keywords=["investment thesis", "key decision", "lessons", "conclusion", "strategic execution"],
            limit=3,
            max_text_items=5,
            max_tables=1,
        ),
    )
    _append_compact_section(
        lines,
        title="Investment Debate",
        points=_collect_unique_digest_points(result.investment_debate_summary, investment_debate, limit=5),
        fallback="Investment debate did not produce a concise summary.",
        excerpts=_select_heading_block_excerpts(
            investment_debate,
            keywords=["bull case", "bear case", "aggressive", "conservative", "neutral"],
            limit=2,
            max_text_items=4,
            max_tables=1,
        ),
    )
    _append_compact_section(
        lines,
        title="Risk Debate",
        points=_collect_unique_digest_points(result.risk_debate_summary, risk_debate, limit=5),
        fallback="Risk debate did not produce a concise summary.",
        excerpts=_select_heading_block_excerpts(
            risk_debate,
            keywords=["risk", "bear case", "scenario", "monitor"],
            limit=2,
            max_text_items=4,
            max_tables=1,
        ),
    )

    return "\n".join(lines)


def render_job_report_html(
    *,
    job: AnalysisJob,
    result: AnalyzeResponse | None,
    markdown: str | None = None,
) -> str:
    markdown_text = markdown or render_job_report_markdown(job=job, result=result)
    title = f"{job.ticker} Research Report"
    raw_markdown_uri = f"{build_job_report_uri(job.request_id)}?format=markdown"
    result_uri = build_job_result_uri(job.request_id)
    lead = (
        f"Status {job.status.upper()} | Final action {result.final_action if result is not None else 'N/A'} | "
        f"Provider {result.llm_provider if result is not None else 'N/A'}"
    )
    meta_items = [
        ("Status", job.status.upper()),
        ("Request ID", job.request_id),
        ("Ticker", job.ticker),
        ("Analysis Date", job.analysis_date),
        ("Finished At", job.finished_at or "In progress"),
        ("Final Action", result.final_action if result is not None else "N/A"),
        ("Provider", result.llm_provider if result is not None else "N/A"),
        ("Deep Model", result.deep_model if result is not None else "N/A"),
    ]

    return render_markdown_document_html(
        title=title,
        markdown=markdown_text,
        raw_markdown_uri=raw_markdown_uri,
        lead=lead,
        result_uri=result_uri,
        meta_items=meta_items,
    )


def render_markdown_document_html(
    *,
    title: str,
    markdown: str,
    raw_markdown_uri: str,
    lead: str,
    result_uri: str | None = None,
    meta_items: list[tuple[str, str]] | None = None,
) -> str:
    cleaned_markdown = strip_think_blocks(markdown) or ""
    safe_title = escape(title)
    safe_lead = escape(lead)
    rendered_body = _render_markdown_fragment(cleaned_markdown)
    doc_lang = _detect_document_lang(title, lead, markdown)
    is_zh = doc_lang.startswith("zh")
    eyebrow = "TradingAgents 中文研究报告" if is_zh else "TradingAgents Research Report"
    raw_markdown_label = "查看 Markdown 原文" if is_zh else "Raw Markdown"
    result_label = "查看 JSON 结果" if is_zh else "JSON Result"

    action_links = [
        f'<a class="button" href="{escape(raw_markdown_uri)}">{raw_markdown_label}</a>'
    ]
    if result_uri:
        action_links.append(
            f'<a class="button secondary" href="{escape(result_uri)}">{result_label}</a>'
        )

    meta_html = ""
    for label, value in meta_items or []:
        meta_html += (
            '<article class="meta-card">'
            f'<span class="meta-label">{escape(label)}</span>'
            f'<span class="meta-value">{escape(value)}</span>'
            '</article>'
        )

    return f"""<!doctype html>
<html lang=\"{doc_lang}\">
    <head>
        <meta charset=\"utf-8\" />
        <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />
        <title>{safe_title}</title>
        <link rel=\"preconnect\" href=\"https://fonts.googleapis.com\" />
        <link rel=\"preconnect\" href=\"https://fonts.gstatic.com\" crossorigin />
        <link href=\"{_GOOGLE_CJK_FONT_STYLESHEET}\" rel=\"stylesheet\" />
        <style>
            :root {{
                color-scheme: light;
                --bg: #f6f1e8;
                --panel: rgba(255, 252, 247, 0.96);
                --panel-strong: #ffffff;
                --ink: #1f2a35;
                --muted: #5d6b79;
                --line: rgba(31, 42, 53, 0.12);
                --accent: #b45a36;
                --accent-deep: #8f4326;
                --accent-soft: rgba(180, 90, 54, 0.12);
                --shadow: 0 18px 60px rgba(85, 63, 38, 0.12);
                --radius: 22px;
                --report-max-width: min(100%, 80ch);
                --font-sans: {_SANS_FONT_STACK};
                --font-serif: {_SERIF_FONT_STACK};
            }}
            * {{ box-sizing: border-box; }}
            body {{
                margin: 0;
                min-height: 100vh;
                position: relative;
                font-family: var(--font-sans);
                color: var(--ink);
                background:
                    radial-gradient(circle at top left, rgba(180, 90, 54, 0.18), transparent 28%),
                    linear-gradient(180deg, #fbf7f1 0%, var(--bg) 100%);
            }}
            body::before {{
                content: "";
                position: fixed;
                inset: 0;
                pointer-events: none;
                background:
                    radial-gradient(circle at 85% 12%, rgba(226, 168, 121, 0.2), transparent 24%),
                    radial-gradient(circle at 20% 80%, rgba(143, 67, 38, 0.12), transparent 30%);
            }}
            .page {{ width: 100vw; max-width: 100%; margin: 0; padding: 0; position: relative; z-index: 1; }}
            .hero {{
                display: flex;
                flex-direction: column;
                justify-content: center;
                align-items: center;
                text-align: center;
                background: transparent;
                border: none;
                border-radius: 0;
                box-shadow: none;
                padding: 60px 40px;
                margin-bottom: 0;
                position: relative;
                overflow: hidden;
                min-height: 100vh;
                scroll-snap-align: start;
            }}
            .hero::after {{
                content: "";
                position: absolute;
                width: 620px;
                height: 620px;
                right: -150px;
                top: -250px;
                background: radial-gradient(circle, rgba(180, 90, 54, 0.15) 0%, rgba(180, 90, 54, 0) 70%);
                z-index: 0;
            }}
            .hero > * {{ position: relative; z-index: 1; }}
            .eyebrow {{ margin: 0 0 20px; color: var(--accent); font-size: 18px; font-weight: 700; letter-spacing: 0.15em; text-transform: uppercase; }}
            h1 {{ margin: 0; font-size: clamp(48px, 6vw, 72px); line-height: 1.1; font-family: var(--font-serif); }}
            .lede {{ margin: 24px auto 0; max-width: 800px; color: var(--muted); font-size: 22px; line-height: 1.6; }}
            .actions {{ display: flex; gap: 16px; flex-wrap: wrap; justify-content: center; margin-top: 40px; }}
            .button {{
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-height: 54px;
                padding: 0 28px;
                border-radius: 999px;
                border: 1px solid transparent;
                background: var(--accent);
                color: #fff;
                text-decoration: none;
                font-weight: 700;
                font-size: 18px;
                transition: transform 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
            }}
            .button:hover {{ transform: translateY(-1px); background: var(--accent-deep); box-shadow: 0 8px 16px rgba(143, 67, 38, 0.22); }}
            .button.secondary {{ background: var(--panel-strong); color: var(--ink); border-color: var(--line); }}
            .button.secondary:hover {{ background: #fff5ec; }}
            .meta-grid {{
                display: grid; gap: 20px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
                padding: 40px 80px;
                min-height: 100vh;
                align-items: center;
                align-content: center;
                scroll-snap-align: start;
            }}
            .meta-card {{ background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 30px; border-top: 4px solid rgba(180, 90, 54, 0.22); box-shadow: var(--shadow); }}
            .meta-label {{ display: block; margin-bottom: 12px; color: var(--muted); font-size: 14px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; }}
            .meta-value {{ font-size: 24px; font-weight: 700; word-break: break-word; }}

            .report-shell {{ display: flex; flex-direction: column; gap: 0; }}
            .report {{ font-family: var(--font-sans); position: relative; }}

            .slide-card {{
                background: transparent;
                border: none;
                border-radius: 0;
                box-shadow: none;
                padding: 50px 8vw;
                position: relative;
                overflow: hidden;
                min-height: 100vh;
                display: flex;
                flex-direction: column;
                justify-content: center;
                scroll-snap-align: start;
            }}
            .slide-card h1, .slide-card h2, .slide-card h3, .slide-card h4 {{ font-family: var(--font-serif); line-height: 1.2; margin-top: 1.2em; margin-bottom: 0.5em; }}
            .slide-card h1:first-child, .slide-card h2:first-child, .slide-card h3:first-child {{ margin-top: 0; }}
            .slide-card h2 {{
                font-size: 48px;
                color: var(--accent-deep);
                padding-bottom: 18px;
                border-bottom: 2px solid rgba(180, 90, 54, 0.15);
                margin-bottom: 24px;
            }}
            .slide-card p, .slide-card li, .slide-card blockquote {{ font-size: 19px; line-height: 1.7; }}
            .slide-card ul, .slide-card ol {{ padding-left: 28px; }}
            .slide-card blockquote {{ margin: 20px 0; padding: 18px 24px; border-left: 5px solid var(--accent); background: var(--accent-soft); border-radius: 0 16px 16px 0; font-size: 30px; }}
            .slide-card pre {{ overflow-x: auto; background: #17202a; color: #f3f6f9; padding: 20px; border-radius: 20px; font-size: 18px; }}
            .slide-card code {{ font-family: "SFMono-Regular", Consolas, monospace; font-size: 0.9em; background: rgba(23, 32, 42, 0.08); border-radius: 6px; padding: 0.15em 0.4em; }}
            .slide-card pre code {{ background: transparent; padding: 0; }}
            .slide-card hr {{ border: 0; border-top: 1px solid var(--line); margin: 32px 0; }}
            .slide-card table {{ width: 100%; border-collapse: collapse; margin: 24px 0; overflow: hidden; border-radius: 16px; border: 1px solid var(--line); background: #fff; font-size: 18px; }}
            .slide-card th, .slide-card td {{ padding: 16px 18px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }}
            .slide-card th {{ background: rgba(143, 67, 38, 0.09); font-weight: 700; color: var(--accent-deep); }}
            .slide-card tbody tr:nth-child(even) {{ background: rgba(31, 42, 53, 0.028); }}
            .slide-card tr:last-child td {{ border-bottom: 0; }}
            .slide-card a {{ color: var(--accent); font-weight: 600; text-decoration: none; }}
            .slide-card a:hover {{ text-decoration: underline; }}

            html {{ scroll-snap-type: y mandatory; scroll-behavior: smooth; }}
            .hero, .meta-grid, .slide-card {{ scroll-snap-align: start; scroll-margin-top: 34px; }}

            @media (max-width: 980px) {{
                .hero {{ grid-template-columns: 1fr; }}
                .actions {{ justify-content: flex-start; }}
                .page {{ padding: 18px 14px 40px; }}
                .slide-card {{ padding: 30px 24px; min-height: auto; }}
            }}
            @media (max-width: 640px) {{
                h1 {{ font-size: clamp(28px, 8vw, 38px); }}
                .slide-card h2 {{ font-size: 28px; }}
                .slide-card p, .slide-card li, .slide-card blockquote {{ font-size: 17px; line-height: 1.6; }}
            }}
        </style>
    </head>
    <body>
        <div class=\"page\">
            <section class=\"hero\">
                <div>
                    <p class=\"eyebrow\">{eyebrow}</p>
                    <h1>{safe_title}</h1>
                    <p class=\"lede\">{safe_lead}</p>
                </div>
                <div class=\"actions\">{''.join(action_links)}</div>
            </section>
            <section class=\"meta-grid\">{meta_html}</section>
            <article class=\"report\" id=\"presentation-slides\">
                {rendered_body}
            </article>
        </div>
        <script>
            document.addEventListener("DOMContentLoaded", () => {{
                const report = document.querySelector('.report');
                if(!report) return;
                const nodes = Array.from(report.childNodes);
                report.innerHTML = '';

                let slide = document.createElement('div');
                slide.className = 'slide-card';
                report.appendChild(slide);

                nodes.forEach(node => {{
                    if(node.nodeType === 1 && (node.tagName === 'H2' || node.tagName === 'H1')) {{
                        if(slide.childNodes.length > 0) {{
                            slide = document.createElement('div');
                            slide.className = 'slide-card';
                            report.appendChild(slide);
                        }}
                    }}
                    slide.appendChild(node);
                }});
            }});
        </script>
    </body>
</html>
"""


def strip_think_blocks(text: str | None) -> str | None:
    if text is None:
        return None
    stripped = _THINK_BLOCK_RE.sub("", text).strip()
    return stripped


def _unwrap_markdown_fences(text: str) -> str:
    match = _MARKDOWN_FENCE_RE.match(text)
    if match is None:
        return text
    return match.group("body")


def _render_markdown_fragment(markdown_text: str) -> str:
    lines = markdown_text.splitlines()
    html_parts: list[str] = []
    index = 0

    while index < len(lines):
        line = lines[index]
        stripped = line.strip()

        if not stripped:
            index += 1
            continue

        if stripped.startswith("```"):
            code_lines: list[str] = []
            index += 1
            while index < len(lines) and not lines[index].strip().startswith("```"):
                code_lines.append(lines[index])
                index += 1
            if index < len(lines):
                index += 1
            html_parts.append(f"<pre><code>{escape(chr(10).join(code_lines))}</code></pre>")
            continue

        heading_match = _HEADING_RE.match(line)
        if heading_match:
            level = len(heading_match.group(1))
            html_parts.append(
                f"<h{level}>{_format_inline_markdown(heading_match.group(2).strip())}</h{level}>"
            )
            index += 1
            continue

        if _HR_RE.match(stripped):
            html_parts.append("<hr />")
            index += 1
            continue

        if index + 1 < len(lines) and "|" in line and _TABLE_SEPARATOR_RE.match(lines[index + 1]):
            table_lines = [line]
            index += 2
            while index < len(lines) and "|" in lines[index] and lines[index].strip():
                table_lines.append(lines[index])
                index += 1
            html_parts.append(_render_table(table_lines))
            continue

        unordered_match = _UNORDERED_LIST_RE.match(line)
        if unordered_match:
            items: list[str] = []
            while index < len(lines):
                item_match = _UNORDERED_LIST_RE.match(lines[index])
                if not item_match:
                    break
                items.append(f"<li>{_format_inline_markdown(item_match.group(1).strip())}</li>")
                index += 1
            html_parts.append("<ul>" + "".join(items) + "</ul>")
            continue

        ordered_match = _ORDERED_LIST_RE.match(line)
        if ordered_match:
            items = []
            while index < len(lines):
                item_match = _ORDERED_LIST_RE.match(lines[index])
                if not item_match:
                    break
                items.append(f"<li>{_format_inline_markdown(item_match.group(1).strip())}</li>")
                index += 1
            html_parts.append("<ol>" + "".join(items) + "</ol>")
            continue

        blockquote_match = _BLOCKQUOTE_RE.match(line)
        if blockquote_match:
            quote_lines: list[str] = []
            while index < len(lines):
                next_match = _BLOCKQUOTE_RE.match(lines[index])
                if not next_match:
                    break
                quote_lines.append(next_match.group(1).strip())
                index += 1
            quote_body = " ".join(value for value in quote_lines if value)
            html_parts.append(f"<blockquote><p>{_format_inline_markdown(quote_body)}</p></blockquote>")
            continue

        paragraph_lines = [stripped]
        index += 1
        while index < len(lines):
            candidate = lines[index].strip()
            if not candidate:
                break
            if (
                candidate.startswith("```")
                or _HEADING_RE.match(lines[index])
                or _HR_RE.match(candidate)
                or _UNORDERED_LIST_RE.match(lines[index])
                or _ORDERED_LIST_RE.match(lines[index])
                or _BLOCKQUOTE_RE.match(lines[index])
                or (index + 1 < len(lines) and "|" in lines[index] and _TABLE_SEPARATOR_RE.match(lines[index + 1]))
            ):
                break
            paragraph_lines.append(candidate)
            index += 1
        html_parts.append(f"<p>{_format_inline_markdown(' '.join(paragraph_lines))}</p>")

    return "".join(html_parts)


def _render_table(lines: list[str]) -> str:
    rows = [_split_table_row(line) for line in lines]
    headers = rows[0]
    body_rows = rows[1:]
    head_html = "".join(f"<th>{_format_inline_markdown(cell)}</th>" for cell in headers)
    body_html = []
    for row in body_rows:
        body_html.append(
            "<tr>" + "".join(f"<td>{_format_inline_markdown(cell)}</td>" for cell in row) + "</tr>"
        )
    return "<table><thead><tr>" + head_html + "</tr></thead><tbody>" + "".join(body_html) + "</tbody></table>"


def _split_table_row(line: str) -> list[str]:
    stripped = line.strip().strip("|")
    return [cell.strip() for cell in stripped.split("|")]


def _format_inline_markdown(text: str) -> str:
    code_segments: list[str] = []

    def replace_code(match: re.Match[str]) -> str:
        code_segments.append(f"<code>{escape(match.group(1))}</code>")
        return f"@@CODE{len(code_segments) - 1}@@"

    formatted = re.sub(r"`([^`]+)`", replace_code, text)
    formatted = escape(formatted)
    formatted = re.sub(
        r"\[([^\]]+)\]\(([^)]+)\)",
        r'<a href="\2" target="_blank" rel="noreferrer">\1</a>',
        formatted,
    )
    formatted = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", formatted)
    formatted = re.sub(r"\*(.+?)\*", r"<em>\1</em>", formatted)

    for index, code_html in enumerate(code_segments):
        formatted = formatted.replace(f"@@CODE{index}@@", code_html)

    return formatted


def build_stock_projection(
    *,
    job: AnalysisJob,
    result: AnalyzeResponse | None,
    report_artifact_manager: JobReportArtifactManager | None = None,
    include_full_result_payload: bool = True,
) -> StockAnalysisProjection:
    report_uri = None
    result_uri = None

    if job.status in TERMINAL_JOB_STATUSES:
        report_uri = build_job_report_uri(job.request_id)
        result_uri = build_job_result_uri(job.request_id)
        if report_artifact_manager is not None:
            report_artifact_manager.ensure_markdown_report(job=job, result=result)

    return serialize_stock_analysis_projection(
        job=job,
        result=result,
        include_full_result_payload=include_full_result_payload,
        trace_uri=build_job_trace_uri(job.request_id),
        report_uri=report_uri,
        result_uri=result_uri,
    )