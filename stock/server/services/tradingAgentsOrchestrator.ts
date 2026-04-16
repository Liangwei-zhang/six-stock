import { config } from '../core/config.js';
import { submitTradingAgentsJob, isTradingAgentsIntegrationEnabled } from './tradingAgentsGateway.js';
import { findTradingAgentsAnalysisByRequestId, upsertAcceptedTradingAgentsAnalysis } from './tradingAgentsRepository.js';
import type { TradingAgentsJobSubmitPayload, TradingAgentsSubmitInput, TradingAgentsSubmitOutcome } from './tradingAgentsTypes.js';

function sanitizeSegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'unknown';
}

function defaultSelectedAnalysts(): string[] {
  const values = config.TRADINGAGENTS_SERVICE_SELECTED_ANALYSTS
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  return values.length > 0 ? values : ['market', 'social', 'news', 'fundamentals'];
}

function buildConfigOverrides(): Record<string, string> | undefined {
  const overrides: Record<string, string> = {};
  if (config.TRADINGAGENTS_SERVICE_LLM_PROVIDER) {
    overrides.llm_provider = config.TRADINGAGENTS_SERVICE_LLM_PROVIDER;
  }
  if (config.TRADINGAGENTS_SERVICE_DEEP_MODEL) {
    overrides.deep_think_llm = config.TRADINGAGENTS_SERVICE_DEEP_MODEL;
  }
  if (config.TRADINGAGENTS_SERVICE_QUICK_MODEL) {
    overrides.quick_think_llm = config.TRADINGAGENTS_SERVICE_QUICK_MODEL;
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

export function buildTradingAgentsRequestId(input: TradingAgentsSubmitInput): string {
  return [
    sanitizeSegment(input.source),
    sanitizeSegment(input.triggerType),
    sanitizeSegment(input.ticker),
    sanitizeSegment(input.analysisDate),
    sanitizeSegment(input.runId),
  ].join(':');
}

function buildSubmitPayload(input: TradingAgentsSubmitInput, requestId: string): TradingAgentsJobSubmitPayload {
  return {
    request_id: requestId,
    ticker: input.ticker.trim().toUpperCase(),
    analysis_date: input.analysisDate,
    selected_analysts: input.selectedAnalysts ?? defaultSelectedAnalysts(),
    debug: input.debug ?? false,
    ...(input.publishVideo ? { publish_video: true } : {}),
    ...(input.videoPrivacyStatus ? { video_privacy_status: input.videoPrivacyStatus } : {}),
    config_overrides: buildConfigOverrides(),
  };
}

export async function submitTradingAgentsAnalysisRequest(input: TradingAgentsSubmitInput): Promise<TradingAgentsSubmitOutcome> {
  const requestId = buildTradingAgentsRequestId(input);
  if (!isTradingAgentsIntegrationEnabled()) {
    return {
      status: 'disabled',
      requestId,
      reason: 'TradingAgents service is disabled or not configured',
    };
  }

  const existing = await findTradingAgentsAnalysisByRequestId(requestId);
  if (existing) {
    return {
      status: 'duplicate',
      requestId,
      jobId: existing.jobId,
    };
  }

  try {
    const acceptedJob = await submitTradingAgentsJob(buildSubmitPayload(input, requestId));
    await upsertAcceptedTradingAgentsAnalysis({
      acceptedJob,
      triggerType: input.triggerType,
      triggerContext: input.triggerContext,
    });
    return {
      status: 'accepted',
      requestId,
      jobId: acceptedJob.job_id,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown-tradingagents-submit-error';
    console.warn(`[TradingAgents] submit failed for ${input.ticker}: ${reason}`);
    return {
      status: 'failed',
      requestId,
      reason,
    };
  }
}

export async function submitScannerTradingAgentsReview(input: {
  ticker: string;
  combinedScore: number;
  strategyId: string;
  regime: string;
  currentPrice: number;
  reasons: string[];
  selectionSource?: string;
}): Promise<TradingAgentsSubmitOutcome> {
  const analysisDate = new Date().toISOString().slice(0, 10);
  return submitTradingAgentsAnalysisRequest({
    source: 'scanner',
    triggerType: 'candidate',
    ticker: input.ticker,
    analysisDate,
    runId: 'buy-review',
    triggerContext: {
      combinedScore: Number(input.combinedScore.toFixed(4)),
      strategyId: input.strategyId,
      regime: input.regime,
      currentPrice: Number(input.currentPrice.toFixed(6)),
      reasons: input.reasons,
      selectionSource: input.selectionSource ?? 'unknown',
    },
  });
}