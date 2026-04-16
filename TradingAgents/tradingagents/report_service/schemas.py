from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from tradingagents.graph.analyst_registry import (
    default_selected_analysts,
    normalize_selected_analysts,
)
from tradingagents.llm_clients.provider_utils import normalize_provider_name


AnalystName = str
JobStatus = Literal["queued", "running", "succeeded", "failed", "canceled"]
ALLOWED_LLM_PROVIDERS = frozenset(
    {"openai", "google", "anthropic", "xai", "openrouter", "ollama", "minimax"}
)
ALLOWED_DATA_VENDORS = frozenset({"yfinance", "alpha_vantage"})


def _normalize_text(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    if not normalized:
        raise ValueError("value must not be empty")
    return normalized


def _normalize_vendor_chain(value: str | None) -> str | None:
    normalized = _normalize_text(value)
    if normalized is None:
        return None

    vendors = [item.strip().lower() for item in normalized.split(",") if item.strip()]
    if not vendors:
        raise ValueError("vendor override must not be empty")

    unknown = [item for item in vendors if item not in ALLOWED_DATA_VENDORS]
    if unknown:
        raise ValueError(
            f"unsupported data vendor(s): {', '.join(sorted(set(unknown)))}"
        )

    return ",".join(vendors)


class ServiceSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DataVendorsOverride(ServiceSchema):
    core_stock_apis: str | None = None
    technical_indicators: str | None = None
    fundamental_data: str | None = None
    news_data: str | None = None

    @field_validator(
        "core_stock_apis",
        "technical_indicators",
        "fundamental_data",
        "news_data",
    )
    @classmethod
    def validate_vendor_chain(cls, value: str | None) -> str | None:
        return _normalize_vendor_chain(value)


class AnalysisConfigOverrides(ServiceSchema):
    llm_provider: str | None = None
    deep_think_llm: str | None = None
    quick_think_llm: str | None = None
    backend_url: str | None = None
    output_language: str | None = None
    max_debate_rounds: int | None = Field(default=None, ge=1)
    max_risk_discuss_rounds: int | None = Field(default=None, ge=1)
    data_vendors: DataVendorsOverride | None = None
    tool_vendors: dict[str, str] = Field(default_factory=dict)

    @field_validator("llm_provider")
    @classmethod
    def validate_llm_provider(cls, value: str | None) -> str | None:
        normalized = _normalize_text(value)
        if normalized is None:
            return None
        provider = normalize_provider_name(normalized)
        if provider not in ALLOWED_LLM_PROVIDERS:
            raise ValueError(
                f"unsupported llm_provider '{provider}'. Expected one of: {', '.join(sorted(ALLOWED_LLM_PROVIDERS))}"
            )
        return provider

    @field_validator("deep_think_llm", "quick_think_llm", "backend_url", "output_language")
    @classmethod
    def normalize_optional_text_fields(cls, value: str | None) -> str | None:
        return _normalize_text(value)

    @field_validator("tool_vendors")
    @classmethod
    def validate_tool_vendors(cls, value: dict[str, str]) -> dict[str, str]:
        normalized: dict[str, str] = {}
        for tool_name, vendor_chain in value.items():
            key = _normalize_text(tool_name)
            if key is None:
                raise ValueError("tool_vendors keys must not be empty")
            normalized[key] = _normalize_vendor_chain(vendor_chain) or ""
        return normalized


class AnalyzeRequest(ServiceSchema):
    request_id: str | None = Field(default=None, min_length=1, max_length=120)
    ticker: str = Field(..., min_length=1, description="Ticker symbol to analyze")
    analysis_date: date = Field(..., description="Trading date in YYYY-MM-DD format")
    selected_analysts: list[AnalystName] = Field(
        default_factory=default_selected_analysts
    )
    debug: bool = False
    publish_video: bool = False
    video_privacy_status: Literal["public", "unlisted", "private"] = "unlisted"
    config_overrides: AnalysisConfigOverrides = Field(
        default_factory=AnalysisConfigOverrides
    )

    @field_validator("request_id")
    @classmethod
    def normalize_request_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip()

    @field_validator("ticker")
    @classmethod
    def normalize_ticker(cls, value: str) -> str:
        normalized = value.strip().upper()
        if not normalized:
            raise ValueError("ticker must not be empty")
        return normalized

    @field_validator("selected_analysts")
    @classmethod
    def validate_selected_analysts(cls, value: list[AnalystName]) -> list[AnalystName]:
        return normalize_selected_analysts(value)


class AnalystCatalogEntry(ServiceSchema):
    name: str
    label: str
    description: str
    report_field: str
    order: int = Field(ge=1)


class AnalystCatalogResponse(ServiceSchema):
    items: list[AnalystCatalogEntry] = Field(default_factory=list)
    default_selected_analysts: list[AnalystName] = Field(default_factory=default_selected_analysts)


class ExecutionTraceEvent(ServiceSchema):
    timestamp: str
    event: str
    source: str | None = None
    data: dict[str, object] = Field(default_factory=dict)


class ExecutionTraceResponse(ServiceSchema):
    request_id: str
    trace_uri: str
    job_status: JobStatus | None = None
    available: bool = True
    items: list[ExecutionTraceEvent] = Field(default_factory=list)


class HealthResponse(ServiceSchema):
    status: Literal["ok"]
    service: str
    version: str
    execution_mode: str


class ErrorResponse(ServiceSchema):
    request_id: str | None = None
    status: Literal["failed"]
    code: str
    message: str
    retryable: bool = False


class JobError(ServiceSchema):
    code: str | None = None
    message: str
    retryable: bool = False


class TokenUsage(ServiceSchema):
    llm_calls: int = 0
    tool_calls: int = 0
    tokens_in: int = 0
    tokens_out: int = 0


class ReportSections(ServiceSchema):
    market: str | None = None
    sentiment: str | None = None
    news: str | None = None
    fundamentals: str | None = None
    investment_plan: str | None = None
    trader_plan: str | None = None
    final_decision: str | None = None


class InvestmentDebateDetails(ServiceSchema):
    bull_history: str | None = None
    bear_history: str | None = None
    history: str | None = None
    current_response: str | None = None
    judge_decision: str | None = None


class RiskDebateDetails(ServiceSchema):
    aggressive_history: str | None = None
    conservative_history: str | None = None
    neutral_history: str | None = None
    history: str | None = None
    judge_decision: str | None = None


class AnalyzeResponse(ServiceSchema):
    request_id: str
    status: Literal["succeeded"]
    ticker: str
    analysis_date: str
    selected_analysts: list[AnalystName]
    llm_provider: str
    deep_model: str
    quick_model: str
    output_language: str | None = None
    final_action: str
    final_decision_text: str | None = None
    market_summary: str | None = None
    sentiment_summary: str | None = None
    news_summary: str | None = None
    fundamentals_summary: str | None = None
    investment_debate_summary: str | None = None
    risk_debate_summary: str | None = None
    reports: ReportSections
    investment_debate: InvestmentDebateDetails
    risk_debate: RiskDebateDetails
    duration_ms: int
    token_usage: TokenUsage
    youtube_video_id: str | None = None
    youtube_url: str | None = None


class AnalysisJob(ServiceSchema):
    job_id: str
    request_id: str
    status: JobStatus
    ticker: str
    analysis_date: str
    selected_analysts: list[AnalystName]
    attempt_count: int = 0
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    duration_ms: int | None = None
    error: JobError | None = None


class JobResultResponse(ServiceSchema):
    job: AnalysisJob
    result: AnalyzeResponse | None = None


class StockAnalysisProjection(ServiceSchema):
    request_id: str
    job_id: str
    ticker: str
    analysis_date: str
    tradingagents_status: JobStatus
    completed_at: str | None = None
    final_action: str | None = None
    decision_summary: str | None = None
    market_summary: str | None = None
    sentiment_summary: str | None = None
    news_summary: str | None = None
    fundamentals_summary: str | None = None
    investment_debate_summary: str | None = None
    risk_debate_summary: str | None = None
    llm_provider: str | None = None
    deep_model: str | None = None
    quick_model: str | None = None
    duration_ms: int | None = None
    error_code: str | None = None
    error_message: str | None = None
    trace_uri: str | None = None
    report_uri: str | None = None
    result_uri: str | None = None
    result_payload: AnalyzeResponse | None = None
    youtube_video_id: str | None = None
    youtube_url: str | None = None


class JobResultWebhookEvent(ServiceSchema):
    event: Literal["job_terminal"]
    delivered_at: str
    projection: StockAnalysisProjection


class JobDeletionResponse(ServiceSchema):
    deleted: Literal[True] = True
    job: AnalysisJob


class JobPruneResponse(ServiceSchema):
    pruned_count: int
    older_than_seconds: int
    remaining_jobs_total: int


class DeadLetterEntry(ServiceSchema):
    job_id: str
    reason_code: str
    reason_message: str
    dead_lettered_at: str
    delivery_count: int = 0
    job: AnalysisJob | None = None


class DeadLetterListResponse(ServiceSchema):
    items: list[DeadLetterEntry] = Field(default_factory=list)
    total: int
    limit: int


class DeadLetterRetryBatchRequest(ServiceSchema):
    job_ids: list[str] = Field(default_factory=list)
    limit: int = Field(default=20, ge=1, le=200)


class DeadLetterRetryBatchItem(ServiceSchema):
    job_id: str
    status: Literal["retried", "failed"]
    job: AnalysisJob | None = None
    error: JobError | None = None


class DeadLetterRetryBatchResponse(ServiceSchema):
    requested_count: int
    retried_count: int
    failed_count: int
    items: list[DeadLetterRetryBatchItem] = Field(default_factory=list)


class JobInspectionResponse(ServiceSchema):
    job: AnalysisJob
    request_payload: AnalyzeRequest
    result_payload: AnalyzeResponse | None = None
    error_payload: JobError | None = None
    cancel_requested: bool = False
    dispatch_backend: str
    queue_delivery_count: int | None = None
    dead_letter: DeadLetterEntry | None = None


class JobListResponse(ServiceSchema):
    items: list[AnalysisJob] = Field(default_factory=list)
    total: int
    limit: int
    request_id: str | None = None
    status: JobStatus | None = None


class LatencyStats(ServiceSchema):
    samples: int = 0
    average_ms: float | None = None
    p50_ms: int | None = None
    p95_ms: int | None = None


class QueueMetrics(ServiceSchema):
    ready_depth: int = 0
    inflight_depth: int = 0
    dead_letter_depth: int = 0
    oldest_ready_age_seconds: float | None = None
    reclaimed_total: int = 0
    dead_lettered_total: int = 0
    claim_latency_ms: LatencyStats = Field(default_factory=LatencyStats)


class JobStatusCounts(ServiceSchema):
    queued: int = 0
    running: int = 0
    succeeded: int = 0
    failed: int = 0
    canceled: int = 0


class OperationalAlert(ServiceSchema):
    code: str
    severity: Literal["warning", "critical"]
    message: str
    current_value: float | None = None
    threshold: float | None = None


class WorkerAutoscalingAdvice(ServiceSchema):
    min_workers: int
    max_workers: int
    target_queue_depth_per_worker: int
    scale_out_ready_age_seconds: int
    scale_out_claim_latency_ms: int
    recommended_workers: int
    reason_codes: list[str] = Field(default_factory=list)


class OperationalAdvisory(ServiceSchema):
    worker_autoscaling: WorkerAutoscalingAdvice
    alerts: list[OperationalAlert] = Field(default_factory=list)


class ServiceStatsResponse(ServiceSchema):
    service: str
    version: str
    concurrency_limit: int
    job_execution_backend: str
    job_workers: int
    job_max_retries: int
    job_timeout_seconds: int
    job_retention_seconds: int
    active_sync_requests: int
    analyze_requests_total: int
    analyze_requests_succeeded: int
    analyze_requests_failed: int
    analyze_busy_rejections: int
    jobs_total: int
    jobs_submitted_total: int
    job_retries_total: int
    jobs_pruned_total: int
    job_status_counts: JobStatusCounts
    queue_metrics: QueueMetrics = Field(default_factory=QueueMetrics)
    latency_ms: LatencyStats
    token_usage_totals: TokenUsage
    error_counts: dict[str, int] = Field(default_factory=dict)
    execution_mode: str | None = None
    operational_advisory: OperationalAdvisory | None = None