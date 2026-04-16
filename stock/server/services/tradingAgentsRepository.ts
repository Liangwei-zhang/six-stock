import { query, queryOne } from '../db/pool.js';
import type {
  TradingAgentsAcceptedJob,
  TradingAgentsAnalysisRecord,
  TradingAgentsStatus,
  TradingAgentsStockResultProjection,
} from './tradingAgentsTypes.js';

type TradingAgentsAnalysisRow = {
  request_id: string;
  job_id: string;
  ticker: string;
  analysis_date: string;
  trigger_type: string;
  trigger_context: Record<string, unknown> | null;
  submitted_at: string;
  last_polled_at: string | null;
  last_webhook_received_at: string | null;
  tradingagents_status: TradingAgentsStatus;
  final_action: string | null;
  decision_summary: string | null;
  error_code: string | null;
  error_message: string | null;
  report_uri: string | null;
  result_uri: string | null;
  youtube_video_id: string | null;
  youtube_url: string | null;
  result_payload: Record<string, unknown> | null;
  attempt_count: number;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  is_delayed: boolean;
  delayed_at: string | null;
  created_at: string;
  updated_at: string;
};

const RECORD_FIELDS = `
  request_id,
  job_id,
  ticker,
  analysis_date::text,
  trigger_type,
  trigger_context,
  submitted_at::text,
  last_polled_at::text,
  last_webhook_received_at::text,
  tradingagents_status,
  final_action,
  decision_summary,
  error_code,
  error_message,
  report_uri,
  result_uri,
  youtube_video_id,
  youtube_url,
  result_payload,
  attempt_count,
  started_at::text,
  finished_at::text,
  duration_ms,
  is_delayed,
  delayed_at::text,
  created_at::text,
  updated_at::text
`;

function mapRow(row: TradingAgentsAnalysisRow | null): TradingAgentsAnalysisRecord | null {
  if (!row) return null;
  return {
    requestId: row.request_id,
    jobId: row.job_id,
    ticker: row.ticker,
    analysisDate: row.analysis_date,
    triggerType: row.trigger_type,
    triggerContext: row.trigger_context,
    submittedAt: row.submitted_at,
    lastPolledAt: row.last_polled_at,
    lastWebhookReceivedAt: row.last_webhook_received_at,
    tradingagentsStatus: row.tradingagents_status,
    finalAction: row.final_action,
    decisionSummary: row.decision_summary,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    reportUri: row.report_uri,
    resultUri: row.result_uri,
    youtubeVideoId: row.youtube_video_id,
    youtubeUrl: row.youtube_url,
    resultPayload: row.result_payload,
    attemptCount: row.attempt_count,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    isDelayed: row.is_delayed,
    delayedAt: row.delayed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function findTradingAgentsAnalysisByRequestId(requestId: string): Promise<TradingAgentsAnalysisRecord | null> {
  const row = await queryOne<TradingAgentsAnalysisRow>(
    `SELECT ${RECORD_FIELDS}
     FROM tradingagents_analysis_records
     WHERE request_id = $1`,
    [requestId],
  );
  return mapRow(row);
}

export async function upsertAcceptedTradingAgentsAnalysis(input: {
  acceptedJob: TradingAgentsAcceptedJob;
  triggerType: string;
  triggerContext: Record<string, unknown>;
}): Promise<TradingAgentsAnalysisRecord> {
  const row = await queryOne<TradingAgentsAnalysisRow>(
    `INSERT INTO tradingagents_analysis_records (
       request_id,
       job_id,
       ticker,
       analysis_date,
       trigger_type,
       trigger_context,
       submitted_at,
       tradingagents_status,
       attempt_count,
       started_at,
       finished_at,
       duration_ms,
       error_message,
       created_at,
       updated_at
     ) VALUES (
       $1,
       $2,
       $3,
       $4::date,
       $5,
       $6::jsonb,
       $7::timestamptz,
       $8,
       $9,
       $10::timestamptz,
       $11::timestamptz,
       $12,
       $13,
       now(),
       now()
     )
     ON CONFLICT (request_id) DO UPDATE SET
       job_id = EXCLUDED.job_id,
       ticker = EXCLUDED.ticker,
       analysis_date = EXCLUDED.analysis_date,
       tradingagents_status = EXCLUDED.tradingagents_status,
       attempt_count = EXCLUDED.attempt_count,
       started_at = COALESCE(EXCLUDED.started_at, tradingagents_analysis_records.started_at),
       finished_at = COALESCE(EXCLUDED.finished_at, tradingagents_analysis_records.finished_at),
       duration_ms = COALESCE(EXCLUDED.duration_ms, tradingagents_analysis_records.duration_ms),
       error_message = COALESCE(EXCLUDED.error_message, tradingagents_analysis_records.error_message),
       updated_at = now()
     RETURNING ${RECORD_FIELDS}`,
    [
      input.acceptedJob.request_id,
      input.acceptedJob.job_id,
      input.acceptedJob.ticker,
      input.acceptedJob.analysis_date,
      input.triggerType,
      JSON.stringify(input.triggerContext),
      input.acceptedJob.created_at,
      input.acceptedJob.status,
      input.acceptedJob.attempt_count,
      input.acceptedJob.started_at,
      input.acceptedJob.finished_at,
      input.acceptedJob.duration_ms,
      input.acceptedJob.error,
    ],
  );

  if (!row) {
    throw new Error('Failed to persist TradingAgents accepted job');
  }

  return mapRow(row)!;
}

export async function updateTradingAgentsProgress(input: {
  requestId: string;
  polledAt?: string | null;
  status?: TradingAgentsStatus | null;
  attemptCount?: number | null;
}): Promise<void> {
  await query(
    `UPDATE tradingagents_analysis_records
        SET last_polled_at = COALESCE($2::timestamptz, last_polled_at),
            tradingagents_status = COALESCE($3, tradingagents_status),
            attempt_count = COALESCE($4, attempt_count),
            updated_at = now()
      WHERE request_id = $1`,
    [
      input.requestId,
      input.polledAt ?? null,
      input.status ?? null,
      input.attemptCount ?? null,
    ],
  );
}

export async function markTradingAgentsDelayed(requestId: string, delayedAt = new Date().toISOString()): Promise<void> {
  await query(
    `UPDATE tradingagents_analysis_records
        SET is_delayed = true,
            delayed_at = COALESCE(delayed_at, $2::timestamptz),
            updated_at = now()
      WHERE request_id = $1`,
    [requestId, delayedAt],
  );
}

export async function upsertTradingAgentsProjection(
  projection: TradingAgentsStockResultProjection,
  options: {
    source: 'poller' | 'webhook';
    observedAt?: string;
  },
): Promise<TradingAgentsAnalysisRecord> {
  const observedAt = options.observedAt ?? new Date().toISOString();
  const insertAttemptCount = projection.attempt_count ?? 0;
  const row = await queryOne<TradingAgentsAnalysisRow>(
    `INSERT INTO tradingagents_analysis_records (
       request_id,
       job_id,
       ticker,
       analysis_date,
       submitted_at,
       last_polled_at,
       last_webhook_received_at,
       tradingagents_status,
       final_action,
       decision_summary,
       error_code,
       error_message,
      report_uri,
      result_uri,
      youtube_video_id,
      youtube_url,
       result_payload,
       attempt_count,
       started_at,
       finished_at,
       duration_ms,
       is_delayed,
       delayed_at,
       created_at,
       updated_at
     ) VALUES (
       $1,
       $2,
       $3,
       $4::date,
       $5::timestamptz,
       $6::timestamptz,
       $7::timestamptz,
       $8,
       $9,
       $10,
       $11,
       $12,
       $13,
       $14,
      $15,
      $16,
      $17::jsonb,
      $18,
      $19::timestamptz,
      $20::timestamptz,
      $21,
       false,
       NULL,
       now(),
       now()
     )
     ON CONFLICT (request_id) DO UPDATE SET
       job_id = EXCLUDED.job_id,
       ticker = EXCLUDED.ticker,
       analysis_date = EXCLUDED.analysis_date,
       last_polled_at = COALESCE(EXCLUDED.last_polled_at, tradingagents_analysis_records.last_polled_at),
       last_webhook_received_at = COALESCE(EXCLUDED.last_webhook_received_at, tradingagents_analysis_records.last_webhook_received_at),
       tradingagents_status = EXCLUDED.tradingagents_status,
       final_action = EXCLUDED.final_action,
       decision_summary = EXCLUDED.decision_summary,
       error_code = EXCLUDED.error_code,
       error_message = EXCLUDED.error_message,
       report_uri = COALESCE(EXCLUDED.report_uri, tradingagents_analysis_records.report_uri),
       result_uri = COALESCE(EXCLUDED.result_uri, tradingagents_analysis_records.result_uri),
       youtube_video_id = COALESCE(EXCLUDED.youtube_video_id, tradingagents_analysis_records.youtube_video_id),
       youtube_url = COALESCE(EXCLUDED.youtube_url, tradingagents_analysis_records.youtube_url),
       result_payload = COALESCE(EXCLUDED.result_payload, tradingagents_analysis_records.result_payload),
       attempt_count = COALESCE($22, tradingagents_analysis_records.attempt_count),
       started_at = COALESCE(EXCLUDED.started_at, tradingagents_analysis_records.started_at),
       finished_at = COALESCE(EXCLUDED.finished_at, tradingagents_analysis_records.finished_at),
       duration_ms = COALESCE(EXCLUDED.duration_ms, tradingagents_analysis_records.duration_ms),
       is_delayed = false,
       delayed_at = NULL,
       updated_at = now()
     RETURNING ${RECORD_FIELDS}`,
    [
      projection.request_id,
      projection.job_id,
      projection.ticker,
      projection.analysis_date,
      projection.finished_at ?? projection.started_at ?? observedAt,
      options.source === 'poller' ? observedAt : null,
      options.source === 'webhook' ? observedAt : null,
      projection.tradingagents_status,
      projection.final_action,
      projection.decision_summary,
      projection.error_code,
      projection.error_message,
      projection.report_uri,
      projection.result_uri,
      projection.youtube_video_id,
      projection.youtube_url,
      projection.result_payload ? JSON.stringify(projection.result_payload) : null,
      insertAttemptCount,
      projection.started_at,
      projection.finished_at,
      projection.duration_ms,
      projection.attempt_count,
    ],
  );

  if (!row) {
    throw new Error('Failed to persist TradingAgents projection');
  }

  return mapRow(row)!;
}

export async function listTradingAgentsPendingReconciliation(limit: number): Promise<TradingAgentsAnalysisRecord[]> {
  const rows = await query<TradingAgentsAnalysisRow>(
    `SELECT ${RECORD_FIELDS}
     FROM tradingagents_analysis_records
     WHERE tradingagents_status IN ('queued', 'running')
     ORDER BY COALESCE(last_polled_at, submitted_at) ASC, submitted_at ASC
     LIMIT $1`,
    [limit],
  );
  return rows.map(row => mapRow(row)!).filter(Boolean);
}