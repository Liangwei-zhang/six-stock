import {
  isTradingAgentsStatus,
  type TradingAgentsAcceptedJob,
  type TradingAgentsStockResultProjection,
} from './tradingAgentsTypes.js';

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function pickString(...values: unknown[]): string | null {
  for (const value of values) {
    const normalized = asString(value);
    if (normalized) return normalized;
  }
  return null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function normalizeProjectionSource(payload: unknown): Record<string, unknown> | null {
  const root = asObject(payload);
  if (!root) return null;
  const nested = asObject(root.projection);
  return nested ?? root;
}

function buildStoredResultPayload(
  payload: Record<string, unknown> | null,
  reportUri: string | null,
  resultUri: string | null,
  youtubeVideoId: string | null,
  youtubeUrl: string | null,
): Record<string, unknown> | null {
  if (!payload) return null;
  if (!reportUri && !resultUri && !youtubeVideoId && !youtubeUrl) return payload;

  const compactPayload: Record<string, unknown> = {};
  const payloadReportUri = pickString(payload.report_uri);
  const payloadResultUri = pickString(payload.result_uri);
  const payloadYoutubeVideoId = pickString(payload.youtube_video_id);
  const payloadYoutubeUrl = pickString(payload.youtube_url);

  if (reportUri ?? payloadReportUri) compactPayload.report_uri = reportUri ?? payloadReportUri;
  if (resultUri ?? payloadResultUri) compactPayload.result_uri = resultUri ?? payloadResultUri;
  if (youtubeVideoId ?? payloadYoutubeVideoId) compactPayload.youtube_video_id = youtubeVideoId ?? payloadYoutubeVideoId;
  if (youtubeUrl ?? payloadYoutubeUrl) compactPayload.youtube_url = youtubeUrl ?? payloadYoutubeUrl;

  return Object.keys(compactPayload).length > 0 ? compactPayload : null;
}

export function normalizeTradingAgentsAcceptedJob(payload: unknown): TradingAgentsAcceptedJob | null {
  const source = asObject(payload);
  if (!source) return null;

  const requestId = asString(source.request_id);
  const jobId = asString(source.job_id);
  const ticker = asString(source.ticker)?.toUpperCase() ?? null;
  const analysisDate = asString(source.analysis_date);
  const statusValue = asString(source.status);
  if (!requestId || !jobId || !ticker || !analysisDate || !statusValue || !isTradingAgentsStatus(statusValue)) {
    return null;
  }

  return {
    job_id: jobId,
    request_id: requestId,
    status: statusValue,
    ticker,
    analysis_date: analysisDate,
    selected_analysts: Array.isArray(source.selected_analysts)
      ? source.selected_analysts.filter((value): value is string => typeof value === 'string')
      : [],
    attempt_count: asNumber(source.attempt_count) ?? 0,
    created_at: asString(source.created_at) ?? new Date().toISOString(),
    started_at: asNullableString(source.started_at),
    finished_at: asNullableString(source.finished_at),
    duration_ms: asNumber(source.duration_ms),
    error: asNullableString(source.error),
  };
}

export function normalizeTradingAgentsStockProjection(payload: unknown): TradingAgentsStockResultProjection | null {
  const source = normalizeProjectionSource(payload);
  if (!source) return null;

  const requestId = asString(source.request_id);
  const jobId = asString(source.job_id);
  const ticker = asString(source.ticker)?.toUpperCase() ?? null;
  const analysisDate = asString(source.analysis_date);
  const statusValue = asString(source.tradingagents_status) ?? asString(source.status);

  if (!requestId || !jobId || !ticker || !analysisDate || !statusValue || !isTradingAgentsStatus(statusValue)) {
    return null;
  }

  const decisionSummary = asNullableString(source.decision_summary)
    ?? asNullableString(source.final_decision_text);
  const rawResultPayload = asObject(source.result_payload)
    ?? asObject(source.raw_result)
    ?? asObject(source.result);
  const reportUri = pickString(source.report_uri, rawResultPayload?.report_uri);
  const resultUri = pickString(source.result_uri, rawResultPayload?.result_uri);
  const youtubeVideoId = pickString(source.youtube_video_id, rawResultPayload?.youtube_video_id);
  const youtubeUrl = pickString(source.youtube_url, rawResultPayload?.youtube_url);
  const resultPayload = buildStoredResultPayload(
    rawResultPayload,
    reportUri,
    resultUri,
    youtubeVideoId,
    youtubeUrl,
  );

  return {
    request_id: requestId,
    job_id: jobId,
    ticker,
    analysis_date: analysisDate,
    tradingagents_status: statusValue,
    final_action: asNullableString(source.final_action) ?? asNullableString(source.final_decision),
    decision_summary: decisionSummary,
    error_code: asNullableString(source.error_code),
    error_message: asNullableString(source.error_message) ?? asNullableString(source.error),
    report_uri: reportUri,
    result_uri: resultUri,
    youtube_video_id: youtubeVideoId,
    youtube_url: youtubeUrl,
    result_payload: resultPayload,
    attempt_count: asNumber(source.attempt_count),
    started_at: asNullableString(source.started_at),
    finished_at: asNullableString(source.finished_at),
    duration_ms: asNumber(source.duration_ms),
  };
}