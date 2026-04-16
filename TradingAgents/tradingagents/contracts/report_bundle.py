from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
from typing import Mapping


REPORT_BUNDLE_KIND = "tradingagents.report.bundle"
REPORT_BUNDLE_SCHEMA_VERSION = 1
REPORT_BUNDLE_MANIFEST_FILENAME = "manifest.json"
ANALYSIS_RESULT_FILENAME = "analysis-result.json"
REPORT_MARKDOWN_FILENAME = "report.md"
REPORT_HTML_FILENAME = "report.html"
REPORT_REFINED_MARKDOWN_FILENAME = "report-refined.md"
REPORT_REFINED_HTML_FILENAME = "report-refined.html"
REPORT_ZH_MARKDOWN_FILENAME = "report-zh.md"
REPORT_ZH_HTML_FILENAME = "report-zh.html"


@dataclass(frozen=True)
class BundleArtifactRef:
    path: str
    media_type: str
    language: str | None = None

    def to_dict(self) -> dict[str, str]:
        payload = {
            "path": self.path,
            "mediaType": self.media_type,
        }
        if self.language:
            payload["language"] = self.language
        return payload


def build_report_bundle_manifest(
    *,
    request_id: str,
    job_id: str,
    status: str,
    ticker: str,
    analysis_date: str,
    generated_at: str | None,
    final_action: str | None,
    output_language: str | None,
    report_uri: str | None,
    result_uri: str | None,
    trace_uri: str | None,
    documents: Mapping[str, BundleArtifactRef],
    artifacts: Mapping[str, BundleArtifactRef] | None = None,
) -> dict[str, object]:
    return {
        "schemaVersion": REPORT_BUNDLE_SCHEMA_VERSION,
        "kind": REPORT_BUNDLE_KIND,
        "requestId": request_id,
        "jobId": job_id,
        "status": status,
        "ticker": ticker,
        "analysisDate": analysis_date,
        "generatedAt": generated_at,
        "finalAction": final_action,
        "outputLanguage": output_language,
        "reportUri": report_uri,
        "resultUri": result_uri,
        "traceUri": trace_uri,
        "documents": {
            key: value.to_dict()
            for key, value in documents.items()
        },
        "artifacts": {
            key: value.to_dict()
            for key, value in (artifacts or {}).items()
        },
    }


def resolve_report_bundle_manifest_path(path_or_dir: str | Path) -> Path:
    candidate = Path(path_or_dir).expanduser().resolve()
    if candidate.is_dir():
        candidate = candidate / REPORT_BUNDLE_MANIFEST_FILENAME
    return candidate


def load_report_bundle_manifest(path_or_dir: str | Path) -> dict[str, object]:
    manifest_path = resolve_report_bundle_manifest_path(path_or_dir)
    if not manifest_path.is_file():
        raise FileNotFoundError(f"report bundle manifest not found: {manifest_path}")
    payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"report bundle manifest is invalid: {manifest_path}")
    return payload


def write_report_bundle_manifest(bundle_dir: str | Path, payload: Mapping[str, object]) -> Path:
    destination_dir = Path(bundle_dir).expanduser().resolve()
    destination_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = destination_dir / REPORT_BUNDLE_MANIFEST_FILENAME
    manifest_path.write_text(
        json.dumps(dict(payload), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return manifest_path