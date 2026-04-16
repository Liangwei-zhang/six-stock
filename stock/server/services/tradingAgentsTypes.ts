export const TRADING_AGENTS_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'canceled'] as const;
export const TRADING_AGENTS_TERMINAL_STATUSES = ['succeeded', 'failed', 'canceled'] as const;

export type TradingAgentsStatus = typeof TRADING_AGENTS_STATUSES[number];

export interface TradingAgentsJobSubmitPayload {
  request_id: string;
  ticker: string;
  analysis_date: string;
  selected_analysts: string[];
  debug: boolean;
  publish_video?: boolean;
  video_privacy_status?: 'public' | 'private' | 'unlisted';
  config_overrides?: Record<string, string>;
}

export interface TradingAgentsAcceptedJob {
  job_id: string;
  request_id: string;
  status: TradingAgentsStatus;
  ticker: string;
  analysis_date: string;
  selected_analysts: string[];
  attempt_count: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error: string | null;
}

export interface TradingAgentsStockResultProjection {
  request_id: string;
  job_id: string;
  ticker: string;
  analysis_date: string;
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
  attempt_count: number | null;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
}

export interface TradingAgentsAnalysisRecord {
  requestId: string;
  jobId: string;
  ticker: string;
  analysisDate: string;
  triggerType: string;
  triggerContext: Record<string, unknown> | null;
  submittedAt: string;
  lastPolledAt: string | null;
  lastWebhookReceivedAt: string | null;
  tradingagentsStatus: TradingAgentsStatus;
  finalAction: string | null;
  decisionSummary: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  reportUri: string | null;
  resultUri: string | null;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  resultPayload: Record<string, unknown> | null;
  attemptCount: number;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  isDelayed: boolean;
  delayedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TradingAgentsSubmitInput {
  source: string;
  triggerType: string;
  ticker: string;
  analysisDate: string;
  runId: string;
  triggerContext: Record<string, unknown>;
  selectedAnalysts?: string[];
  debug?: boolean;
  publishVideo?: boolean;
  videoPrivacyStatus?: 'public' | 'private' | 'unlisted';
}

export type TradingAgentsSubmitOutcome =
  | { status: 'disabled'; requestId: string; reason: string }
  | { status: 'duplicate'; requestId: string; jobId: string }
  | { status: 'accepted'; requestId: string; jobId: string }
  | { status: 'failed'; requestId: string; reason: string };

export interface TradingAgentsPollSummary {
  skipped: boolean;
  polledCount: number;
  terminalCount: number;
  delayedCount: number;
  anomalousCount: number;
}

export function isTradingAgentsStatus(value: string): value is TradingAgentsStatus {
  return (TRADING_AGENTS_STATUSES as readonly string[]).includes(value);
}

export function isTradingAgentsTerminalStatus(status: TradingAgentsStatus): boolean {
  return (TRADING_AGENTS_TERMINAL_STATUSES as readonly string[]).includes(status);
}