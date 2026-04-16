from __future__ import annotations

from typing import Callable

from tradingagents.reports.artifacts import (
    JobReportArtifact,
    JobReportArtifactManager as ReportsJobReportArtifactManager,
    REPORT_HTML_CONTENT_TYPE,
    REPORT_JSON_CONTENT_TYPE,
    REPORT_MARKDOWN_CONTENT_TYPE,
    ReportTranslationContext,
    TERMINAL_JOB_STATUSES,
    build_job_report_uri,
    build_job_result_uri,
    build_report_translation_context,
    build_stock_projection,
    render_job_report_html,
    render_job_report_markdown,
    render_markdown_document_html,
    strip_think_blocks,
    translate_report_markdown as _reports_translate_report_markdown,
)


translate_report_markdown = _reports_translate_report_markdown


class JobReportArtifactManager(ReportsJobReportArtifactManager):
    def __init__(
        self,
        base_dir: str,
        *,
        markdown_translator: Callable[[str, ReportTranslationContext], str] | None = None,
    ) -> None:
        super().__init__(
            base_dir,
            markdown_translator=markdown_translator or translate_report_markdown,
        )


__all__ = [
    "JobReportArtifact",
    "JobReportArtifactManager",
    "REPORT_HTML_CONTENT_TYPE",
    "REPORT_JSON_CONTENT_TYPE",
    "REPORT_MARKDOWN_CONTENT_TYPE",
    "ReportTranslationContext",
    "TERMINAL_JOB_STATUSES",
    "build_job_report_uri",
    "build_job_result_uri",
    "build_report_translation_context",
    "build_stock_projection",
    "render_job_report_html",
    "render_job_report_markdown",
    "render_markdown_document_html",
    "strip_think_blocks",
    "translate_report_markdown",
]
