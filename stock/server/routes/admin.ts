import { Router } from 'express';
import { z } from 'zod';
import { adminMiddleware } from '../middleware/adminMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { validate } from '../middleware/validate.js';
import { query, queryOne, transaction } from '../db/pool.js';
import { runAndPersistBacktest } from '../services/backtestRuns.js';
import { analyzeWithPreferredStrategy } from '../services/liveStrategyEngine.js';
import { submitTradingAgentsAnalysisRequest } from '../services/tradingAgentsOrchestrator.js';
import { findTradingAgentsAnalysisByRequestId } from '../services/tradingAgentsRepository.js';
import { queueReceiptEscalations, type ReceiptEscalationRow } from '../services/receiptEscalationService.js';
import { adminEmails, config, tradingAgentsServiceEnabled } from '../core/config.js';
import { getCache } from '../core/cache.js';
import { deliverPush } from '../services/pushDeliveryService.js';
import { loadRuntimeWorkerStatuses, type RuntimeWorkerStatus } from '../services/runtimeStatus.js';
import {
  loadBacklogSummary,
  loadDistributionOperationalSummary,
  loadMessagePipelineSummary,
  loadOverviewOperationalSummary,
} from '../services/adminOperationalStats.js';
import {
  resolveTradingAgentsOperatorPayload,
  resolveTradingAgentsOperatorUrl,
  toTradingAgentsOperatorBaseUrl,
} from '../services/tradingAgentsLinks.js';
import type { TradingAgentsAnalysisRecord } from '../services/tradingAgentsTypes.js';

const router = Router();

router.use(adminMiddleware);

const updateUserSchema = z.object({
  plan: z.enum(['free', 'pro', 'max']).optional(),
  is_active: z.boolean().optional(),
});

const createBacktestSchema = z.object({
  symbol: z.string().min(1).transform((value) => value.trim().toUpperCase()),
  timeframe: z.string().min(1).default('1d'),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  strategyId: z.string().min(1).optional(),
  lookbackBars: z.number().int().min(20).max(500).optional(),
  initialBalance: z.number().positive().optional(),
  positionPct: z.number().positive().max(1).optional(),
  feeRate: z.number().min(0).max(0.1).optional(),
  stopMultiplier: z.number().positive().max(20).optional(),
  profitMultiplier: z.number().positive().max(50).optional(),
  maxHoldBars: z.number().int().min(0).max(365).optional(),
  minBuyScore: z.number().min(0).max(100).optional(),
  minSellScore: z.number().min(0).max(100).optional(),
  minPredProb: z.number().min(0).max(1).optional(),
  allowShort: z.boolean().optional(),
  includePredictions: z.boolean().optional(),
});

const signalTypeSchema = z.enum(['buy', 'sell', 'top', 'bottom']);
const regimeSchema = z.enum(['trend_up', 'trend_down', 'range', 'high_volatility', 'reversal', 'triple_confirmed']);
const confidenceBucketSchema = z.enum(['high', 'medium', 'low']);
const adminRoleSchema = z.enum(['super_admin', 'ops', 'support', 'auditor']);
const taskClaimSchema = z.object({
  ids: z.array(z.union([z.string(), z.number()])).min(1),
  action: z.enum(['claim', 'release']).default('claim'),
  note: z.string().max(300).optional(),
});
const taskRetrySchema = z.object({
  ids: z.array(z.number().int().positive()).min(1),
  note: z.string().max(300).optional(),
});
const booleanQueryFlagSchema = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .optional()
  .transform(value => value === true || value === 'true');
const receiptFollowUpStatusSchema = z.enum(['all', 'none', 'pending', 'claimed', 'resolved']);
const outboxTaskQuerySchema = z.object({
  status: z.enum(['all', 'pending', 'processing', 'failed']).default('failed'),
  sourceSystem: z.string().trim().max(64).optional().default(''),
  errorQuery: z.string().trim().max(200).optional().default(''),
  staleOnly: booleanQueryFlagSchema,
  limit: z.coerce.number().int().min(1).max(200).default(60),
});
const receiptTaskQuerySchema = z.object({
  status: z.enum(['all', 'pending', 'overdue', 'acknowledged']).default('pending'),
  sourceSystem: z.string().trim().max(64).optional().default(''),
  messageType: z.string().trim().max(120).optional().default(''),
  userQuery: z.string().trim().max(200).optional().default(''),
  followUpStatus: receiptFollowUpStatusSchema.default('all'),
  limit: z.coerce.number().int().min(1).max(200).default(60),
});
const auditQuerySchema = z.object({
  action: z.string().trim().max(80).optional().default(''),
  targetType: z.string().trim().max(80).optional().default(''),
  actorQuery: z.string().trim().max(120).optional().default(''),
  targetIdQuery: z.string().trim().max(120).optional().default(''),
  noteQuery: z.string().trim().max(200).optional().default(''),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
const distributionConsoleQuerySchema = z.object({
  provider: z.enum(['all', 'webpush', 'fcm', 'apns']).default('all'),
  state: z.enum(['all', 'active', 'dormant']).default('all'),
  query: z.string().trim().max(200).optional().default(''),
  limit: z.coerce.number().int().min(1).max(200).default(60),
});
const tradingAgentsIsoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'analysisDate must use YYYY-MM-DD')
  .refine(value => !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()), {
    message: 'analysisDate must be a valid date',
  });
const tradingAgentsAnalysisQuerySchema = z.object({
  status: z.enum(['all', 'queued', 'running', 'succeeded', 'failed', 'canceled']).default('all'),
  delayedOnly: booleanQueryFlagSchema,
  ticker: z.string().trim().max(20).optional().default(''),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const tradingAgentsManualSubmitSchema = z.object({
  ticker: z.string().trim().min(1).max(20).regex(/^[a-zA-Z0-9._-]+$/, 'ticker format is invalid').transform(value => value.toUpperCase()),
  analysisDate: tradingAgentsIsoDateSchema.optional(),
  runId: z.string().trim().max(80).optional().default(''),
  note: z.string().trim().max(500).optional().default(''),
  selectedAnalysts: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  publishVideo: z.boolean().optional().default(true),
  videoPrivacyStatus: z.enum(['public', 'private', 'unlisted']).optional().default('unlisted'),
  debug: z.boolean().optional().default(false),
});
const distributionManualMessageSchema = z.object({
  targetUserQuery: z.string().trim().min(1).max(200),
  targetDeviceId: z.string().trim().uuid().optional(),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(1000),
  url: z.string().trim().max(500).optional(),
  storeInApp: z.boolean().default(true),
  deliverPush: z.boolean().default(true),
}).refine(value => value.storeInApp || value.deliverPush, {
  message: 'at least one delivery channel must be enabled',
});
const receiptFollowUpUpdateSchema = z.object({
  id: z.coerce.number().int().positive(),
  note: z.string().trim().max(1000).optional(),
  resolved: z.boolean().optional().default(false),
}).refine(value => value.note !== undefined || value.resolved === true, {
  message: 'note or resolved flag is required',
});
const taskExpireSchema = z.object({
  ids: z.array(z.string().uuid()).min(1),
  note: z.string().max(300).optional(),
});
const updateOperatorRoleSchema = z.object({
  role: adminRoleSchema,
});
const bulkUserUpdateSchema = z.object({
  ids: z.array(z.string().uuid()).min(1),
  plan: z.enum(['free', 'pro', 'max']).optional(),
  is_active: z.boolean().optional(),
  note: z.string().max(300).optional(),
});
const uuidStringSchema = z.string().uuid();
const STRATEGY_WINDOWS = [30, 90, 180, 365] as const;
type AdminRole = z.infer<typeof adminRoleSchema>;
type AdminScope =
  | 'signals:read'
  | 'users:read'
  | 'users:write'
  | 'users:bulk'
  | 'tasks:read'
  | 'tasks:write'
  | 'audit:read'
  | 'operators:read'
  | 'operators:write'
  | 'backtests:run';
type AdminActor = {
  userId: string;
  email: string;
  name: string | null;
  role: AdminRole;
  scopes: AdminScope[];
};

const ROLE_SCOPES: Record<AdminRole, AdminScope[]> = {
  super_admin: ['signals:read', 'users:read', 'users:write', 'users:bulk', 'tasks:read', 'tasks:write', 'audit:read', 'operators:read', 'operators:write', 'backtests:run'],
  ops: ['signals:read', 'users:read', 'users:write', 'users:bulk', 'tasks:read', 'tasks:write', 'audit:read', 'operators:read', 'backtests:run'],
  support: ['signals:read', 'users:read', 'users:write', 'tasks:read', 'tasks:write', 'audit:read', 'operators:read'],
  auditor: ['signals:read', 'users:read', 'tasks:read', 'audit:read', 'operators:read'],
};

function resolveAdminRole(input: unknown): AdminRole {
  const parsed = adminRoleSchema.safeParse(input);
  return parsed.success ? parsed.data : 'super_admin';
}

async function loadAdminActor(userId: string): Promise<AdminActor | null> {
  const row = await queryOne<{
    id: string;
    email: string;
    name: string | null;
    admin_role: string | null;
  }>(
    `SELECT
       id,
       email,
       name,
       extra->>'admin_role' AS admin_role
     FROM users
     WHERE id = $1`,
    [userId],
  );

  if (!row) return null;
  const role = resolveAdminRole(row.admin_role);
  return {
    userId: row.id,
    email: row.email,
    name: row.name,
    role,
    scopes: ROLE_SCOPES[role],
  };
}

function hasScope(actor: AdminActor, scope: AdminScope): boolean {
  return actor.scopes.includes(scope);
}

function buildOverfetchListResult<T>(rows: T[], limit: number): { items: T[]; hasMore: boolean; total: number } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return {
    items,
    hasMore,
    total: items.length + (hasMore ? 1 : 0),
  };
}

async function writeAdminAudit(
  actor: AdminActor,
  action: string,
  targetType: string,
  targetIds: string[],
  note?: string | null,
  meta?: Record<string, unknown>,
) {
  await query(
    `INSERT INTO user_events (user_id, event, payload)
     VALUES ($1, 'admin_action', $2::jsonb)`,
    [
      actor.userId,
      JSON.stringify({
        actor_email: actor.email,
        actor_role: actor.role,
        action,
        target_type: targetType,
        target_ids: targetIds,
        note: note ?? null,
        meta: meta ?? {},
      }),
    ],
  );
}

function normalizeDistributionManualUrl(value?: string): string {
  const trimmed = value?.trim();
  if (!trimmed) return '/app/notifications';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/')) {
    return trimmed;
  }
  return `/${trimmed}`;
}

function isUuidLike(value: string): boolean {
  return uuidStringSchema.safeParse(value.trim()).success;
}

function summarizePushErrors(errors: string[]): string[] {
  return Array.from(new Set(errors.map(value => value.trim()).filter(Boolean)));
}

type OhlcvAdminRow = { ts: string; o: string; h: string; l: string; c: string; v: string };

function buildSignalConfidenceExpression() {
  return `CASE
    WHEN COALESCE(NULLIF(extra->>'probability', '')::numeric, 0) >= 0.8 OR COALESCE(signal_score, 0) >= 75 THEN 'high'
    WHEN COALESCE(NULLIF(extra->>'probability', '')::numeric, 0) >= 0.65 OR COALESCE(signal_score, 0) >= 60 THEN 'medium'
    ELSE 'low'
  END`;
}

function isMissingSignalStatsRelation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;

  const maybeError = error as { code?: string; message?: string };
  const message = typeof maybeError.message === 'string' ? maybeError.message : '';

  if (maybeError.code === '42P01') {
    return message ? message.includes('signal_stats') : true;
  }

  return message.includes('relation "signal_stats" does not exist');
}

function isMissingStrategyRankingsRelation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;

  const maybeError = error as { code?: string; message?: string };
  const message = typeof maybeError.message === 'string' ? maybeError.message : '';

  if (maybeError.code === '42P01') {
    return message ? message.includes('strategy_rankings') : true;
  }

  return message.includes('relation "strategy_rankings" does not exist');
}

function isMissingTradingAgentsRelation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;

  const maybeError = error as { code?: string; message?: string };
  const message = typeof maybeError.message === 'string' ? maybeError.message : '';

  if (maybeError.code === '42P01') {
    return message ? message.includes('tradingagents_analysis_records') : true;
  }

  return message.includes('relation "tradingagents_analysis_records" does not exist');
}

const DEFAULT_TRADING_AGENTS_ANALYSTS = ['market', 'social', 'news', 'fundamentals'] as const;

function parseTradingAgentsSelectedAnalysts(): string[] {
  const configuredValues = config.TRADINGAGENTS_SERVICE_SELECTED_ANALYSTS
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  return configuredValues.length > 0 ? configuredValues : [...DEFAULT_TRADING_AGENTS_ANALYSTS];
}

function buildTradingAgentsAnalystOptions(): string[] {
  return Array.from(new Set([...DEFAULT_TRADING_AGENTS_ANALYSTS, ...parseTradingAgentsSelectedAnalysts()]));
}

function canSubmitTradingAgents(actor: AdminActor): boolean {
  return hasScope(actor, 'backtests:run');
}

function getTradingAgentsOperatorBaseUrl(): string | null {
  const publicBaseUrl = config.TRADINGAGENTS_SERVICE_PUBLIC_BASE_URL?.trim() || null;
  const serviceBaseUrl = config.TRADINGAGENTS_SERVICE_BASE_URL?.trim() || null;
  return toTradingAgentsOperatorBaseUrl(publicBaseUrl ?? serviceBaseUrl);
}

function buildTradingAgentsConsoleState(actor: AdminActor, options?: { storageReady?: boolean }) {
  const serviceBaseUrl = config.TRADINGAGENTS_SERVICE_BASE_URL?.trim() || null;
  const baseUrl = getTradingAgentsOperatorBaseUrl() ?? serviceBaseUrl;
  return {
    runtime: {
      enabled: tradingAgentsServiceEnabled,
      submitReady: tradingAgentsServiceEnabled && Boolean(serviceBaseUrl),
      storageReady: options?.storageReady ?? true,
      baseUrl,
      authConfigured: Boolean(config.TRADINGAGENTS_SERVICE_AUTH_TOKEN?.trim()),
      webhookConfigured: Boolean(config.TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN?.trim()),
      llmProvider: config.TRADINGAGENTS_SERVICE_LLM_PROVIDER?.trim() || null,
      deepModel: config.TRADINGAGENTS_SERVICE_DEEP_MODEL?.trim() || null,
      quickModel: config.TRADINGAGENTS_SERVICE_QUICK_MODEL?.trim() || null,
      selectedAnalysts: parseTradingAgentsSelectedAnalysts(),
      pollBatchSize: config.TRADINGAGENTS_SERVICE_POLL_BATCH_SIZE,
      pollIntervalMs: config.TRADINGAGENTS_SERVICE_POLL_INTERVAL_MS,
      pollDrainIntervalMs: config.TRADINGAGENTS_SERVICE_POLL_DRAIN_INTERVAL_MS,
      pollTimeoutMinutes: config.TRADINGAGENTS_SERVICE_POLL_TIMEOUT_MINUTES,
    },
    permissions: {
      canSubmit: canSubmitTradingAgents(actor),
    },
    availableAnalysts: buildTradingAgentsAnalystOptions(),
  };
}

function serializeTradingAgentsAnalysisRecord(
  record: TradingAgentsAnalysisRecord,
  options?: { includeDetail?: boolean },
) {
  const operatorBaseUrl = getTradingAgentsOperatorBaseUrl();
  const reportUri = resolveTradingAgentsOperatorUrl(record.reportUri, operatorBaseUrl);
  const resultUri = resolveTradingAgentsOperatorUrl(record.resultUri, operatorBaseUrl);
  const youtubeUrl = resolveTradingAgentsOperatorUrl(record.youtubeUrl, operatorBaseUrl) ?? record.youtubeUrl;
  return {
    request_id: record.requestId,
    job_id: record.jobId,
    ticker: record.ticker,
    analysis_date: record.analysisDate,
    trigger_type: record.triggerType,
    submitted_at: record.submittedAt,
    last_polled_at: record.lastPolledAt,
    last_webhook_received_at: record.lastWebhookReceivedAt,
    tradingagents_status: record.tradingagentsStatus,
    final_action: record.finalAction,
    decision_summary: record.decisionSummary,
    error_code: record.errorCode,
    error_message: record.errorMessage,
    report_uri: reportUri,
    result_uri: resultUri,
    youtube_video_id: record.youtubeVideoId,
    youtube_url: youtubeUrl,
    attempt_count: record.attemptCount,
    started_at: record.startedAt,
    finished_at: record.finishedAt,
    duration_ms: record.durationMs,
    is_delayed: record.isDelayed,
    delayed_at: record.delayedAt,
    updated_at: record.updatedAt,
    ...(options?.includeDetail
      ? {
          trigger_context: record.triggerContext,
          result_payload: resolveTradingAgentsOperatorPayload(record.resultPayload, operatorBaseUrl),
          created_at: record.createdAt,
        }
      : {}),
  };
}

function buildTradingAgentsManualRunId(): string {
  return `console-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
}

function buildPendingTradingAgentsAnalysisRecord(input: {
  requestId: string;
  jobId: string | null;
  ticker: string;
  analysisDate: string;
  triggerType: string;
  triggerContext: Record<string, unknown>;
  submittedAt?: string;
}): TradingAgentsAnalysisRecord {
  const submittedAt = input.submittedAt ?? new Date().toISOString();

  return {
    requestId: input.requestId,
    jobId: input.jobId ?? 'pending',
    ticker: input.ticker,
    analysisDate: input.analysisDate,
    triggerType: input.triggerType,
    triggerContext: input.triggerContext,
    submittedAt,
    lastPolledAt: null,
    lastWebhookReceivedAt: null,
    tradingagentsStatus: 'queued',
    finalAction: null,
    decisionSummary: '請求已送出，等待 TradingAgents 回填結果。',
    errorCode: null,
    errorMessage: null,
    reportUri: null,
    resultUri: null,
    youtubeVideoId: null,
    youtubeUrl: null,
    resultPayload: null,
    attemptCount: 0,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    isDelayed: false,
    delayedAt: null,
    createdAt: submittedAt,
    updatedAt: submittedAt,
  };
}

function rowsToHistory(symbol: string, rows: OhlcvAdminRow[]) {
  return rows
    .map((row, index) => {
      const close = Number(row.c);
      const prevClose = index > 0 ? Number(rows[index - 1].c) : close;
      const change = close - prevClose;
      return {
        symbol,
        name: symbol,
        price: close,
        close,
        change,
        changePercent: prevClose > 0 ? (change / prevClose) * 100 : 0,
        volume: Number(row.v),
        open: Number(row.o),
        high: Number(row.h),
        low: Number(row.l),
        timestamp: new Date(row.ts).getTime(),
      };
    })
    .sort((a, b) => a.timestamp - b.timestamp);
}

router.get(
  '/overview',
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'users:read')) return res.status(403).json({ error: 'Forbidden' });

    const signalStatsPromise = queryOne<{
      signal_count_24h: string;
      signal_success_24h: string;
    }>(
      `SELECT
         COUNT(*)::text AS signal_count_24h,
         COUNT(*) FILTER (WHERE is_success IS TRUE)::text AS signal_success_24h
       FROM signal_stats
       WHERE trigger_ts >= now() - interval '24 hour'`,
    ).catch((error: unknown) => {
      if (isMissingSignalStatsRelation(error)) {
        return {
          signal_count_24h: '0',
          signal_success_24h: '0',
        };
      }

      throw error;
    });

    const [userStats, operationalSummary, signalStats, recentOutboxFailures, recentReceiptFollowUps, runtimeWorkers] = await Promise.all([
      queryOne<{
        total_users: string;
        active_users: string;
        login_24h: string;
      }>(
        `SELECT
           COUNT(*)::text AS total_users,
           COUNT(*) FILTER (WHERE is_active IS TRUE)::text AS active_users,
           COUNT(*) FILTER (WHERE last_login_at >= now() - interval '24 hour')::text AS login_24h
         FROM users`,
      ),
      loadOverviewOperationalSummary(),
      signalStatsPromise,
      query<{
        id: string;
        source_system: string;
        user_email: string | null;
        channels: string[];
        attempts: number;
        last_error: string | null;
        created_at: string;
      }>(
        `SELECT
           mo.id::text AS id,
           mo.source_system,
           u.email AS user_email,
           mo.channels,
           mo.attempts::int AS attempts,
           mo.last_error,
           mo.created_at
         FROM message_outbox mo
         LEFT JOIN users u ON u.id = mo.user_id
         WHERE mo.status = 'failed'
         ORDER BY COALESCE(mo.processed_at, mo.created_at) DESC
         LIMIT 8`,
      ),
      query<{
        id: string;
        user_id: string;
        user_email: string | null;
        user_name: string | null;
        source_system: string;
        message_type: string;
        ack_deadline_at: string | null;
        created_at: string;
        trade_id: string | null;
        escalation_level: number;
        last_delivery_status: string;
        last_delivery_channel: string | null;
        manual_follow_up_status: 'pending' | 'claimed';
        manual_follow_up_assignee: string | null;
        manual_follow_up_claimed_at: string | null;
        manual_follow_up_note: string | null;
      }>(
        `SELECT
           mr.id::text,
           mr.user_id::text,
           u.email AS user_email,
           u.name AS user_name,
           mr.source_system,
           mr.message_type,
           mr.ack_deadline_at,
           mr.created_at,
           mr.trade_id::text,
           mr.escalation_level,
           mr.last_delivery_status,
           mr.last_delivery_channel,
           mr.manual_follow_up_status::text,
           mr.manual_follow_up_assignee,
           mr.manual_follow_up_claimed_at,
           mr.manual_follow_up_note
         FROM message_receipts mr
         LEFT JOIN users u ON u.id = mr.user_id
         WHERE mr.manual_follow_up_status IN ('pending', 'claimed')
           AND mr.acknowledged_at IS NULL
         ORDER BY
           CASE WHEN mr.manual_follow_up_status = 'claimed' THEN 0 ELSE 1 END ASC,
           COALESCE(mr.manual_follow_up_claimed_at, mr.ack_deadline_at, mr.created_at) ASC,
           mr.id DESC
         LIMIT 8`,
      ),
      loadRuntimeWorkerStatuses(),
    ]);

    res.json({
      users: {
        total: Number(userStats?.total_users ?? 0),
        active: Number(userStats?.active_users ?? 0),
        login24h: Number(userStats?.login_24h ?? 0),
      },
      tasks: {
        pendingEmails: Number(operationalSummary?.pending_emails ?? 0),
        failedEmails: Number(operationalSummary?.failed_emails ?? 0),
        pendingTrades: Number(operationalSummary?.pending_trades ?? 0),
      },
      signals: {
        count24h: Number(signalStats?.signal_count_24h ?? 0),
        success24h: Number(signalStats?.signal_success_24h ?? 0),
      },
      distribution: {
        outboxPending: Number(operationalSummary?.outbox_pending ?? 0),
        outboxProcessing: Number(operationalSummary?.outbox_processing ?? 0),
        outboxFailed: Number(operationalSummary?.outbox_failed ?? 0),
        outboxProcessed24h: Number(operationalSummary?.outbox_processed_24h ?? 0),
        outboxStaleLocks: Number(operationalSummary?.outbox_stale_locks ?? 0),
        receiptPendingAck: Number(operationalSummary?.receipt_pending_ack ?? 0),
        receiptOverdueAck: Number(operationalSummary?.receipt_overdue_ack ?? 0),
        receiptAcknowledged24h: Number(operationalSummary?.receipt_acknowledged_24h ?? 0),
        receiptManualFollowUpPending: Number(operationalSummary?.receipt_manual_follow_up_pending ?? 0),
        receiptManualFollowUpClaimed: Number(operationalSummary?.receipt_manual_follow_up_claimed ?? 0),
        pushActiveDevices: Number(operationalSummary?.push_active_devices ?? 0),
        pushActiveUsers: Number(operationalSummary?.push_active_users ?? 0),
        pushDormantDevices: Number(operationalSummary?.push_dormant_devices ?? 0),
      },
      runtimeWorkers,
      recentOutboxFailures: recentOutboxFailures.map(item => ({
        id: item.id,
        sourceSystem: item.source_system,
        userEmail: item.user_email,
        channels: Array.isArray(item.channels) ? item.channels : [],
        attempts: Number(item.attempts ?? 0),
        lastError: item.last_error,
        createdAt: item.created_at,
      })),
      recentReceiptFollowUps: recentReceiptFollowUps.map(item => ({
        id: item.id,
        userId: item.user_id,
        userEmail: item.user_email,
        userName: item.user_name,
        sourceSystem: item.source_system,
        messageType: item.message_type,
        ackDeadlineAt: item.ack_deadline_at,
        createdAt: item.created_at,
        tradeId: item.trade_id,
        escalationLevel: Number(item.escalation_level ?? 0),
        lastDeliveryStatus: item.last_delivery_status,
        lastDeliveryChannel: item.last_delivery_channel,
        followUpStatus: item.manual_follow_up_status,
        followUpAssignee: item.manual_follow_up_assignee,
        followUpClaimedAt: item.manual_follow_up_claimed_at,
        followUpNote: item.manual_follow_up_note,
      })),
      generatedAt: new Date().toISOString(),
    });
  }),
);

router.get(
  '/distribution',
  validate(distributionConsoleQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:read')) return res.status(403).json({ error: 'Forbidden' });

    const { provider, state, query: deviceQuery, limit } = req.query as unknown as z.infer<typeof distributionConsoleQuerySchema>;
    const params: unknown[] = [];
    const filters: string[] = ['ps.is_active = true'];

    if (provider !== 'all') {
      params.push(provider);
      filters.push(`ps.provider = $${params.length}`);
    }

    if (state === 'active') {
      filters.push(`ps.last_seen_at >= now() - interval '30 day'`);
    } else if (state === 'dormant') {
      filters.push(`ps.last_seen_at < now() - interval '30 day'`);
    }

    if (deviceQuery) {
      params.push(`%${deviceQuery}%`);
      filters.push(`(
        ps.device_id ILIKE $${params.length}
        OR COALESCE(u.email, '') ILIKE $${params.length}
        OR COALESCE(u.name, '') ILIKE $${params.length}
        OR COALESCE(ps.user_agent, '') ILIKE $${params.length}
        OR COALESCE(ps.locale, '') ILIKE $${params.length}
        OR COALESCE(ps.timezone, '') ILIKE $${params.length}
      )`);
    }

    const whereClause = `WHERE ${filters.join(' AND ')}`;

    const [summary, recentOutboxFailures, recentReceiptFollowUps, deviceRows, runtimeWorkers] = await Promise.all([
      loadDistributionOperationalSummary(),
      query<{
        id: string;
        source_system: string;
        user_email: string | null;
        channels: string[];
        attempts: number;
        last_error: string | null;
        created_at: string;
      }>(
        `SELECT
           mo.id::text AS id,
           mo.source_system,
           u.email AS user_email,
           mo.channels,
           mo.attempts::int AS attempts,
           mo.last_error,
           mo.created_at
         FROM message_outbox mo
         LEFT JOIN users u ON u.id = mo.user_id
         WHERE mo.status = 'failed'
         ORDER BY COALESCE(mo.processed_at, mo.created_at) DESC
         LIMIT 8`,
      ),
      query<{
        id: string;
        user_id: string;
        user_email: string | null;
        user_name: string | null;
        source_system: string;
        message_type: string;
        ack_deadline_at: string | null;
        created_at: string;
        trade_id: string | null;
        escalation_level: number;
        last_delivery_status: string;
        last_delivery_channel: string | null;
        manual_follow_up_status: 'pending' | 'claimed';
        manual_follow_up_assignee: string | null;
        manual_follow_up_claimed_at: string | null;
        manual_follow_up_note: string | null;
      }>(
        `SELECT
           mr.id::text,
           mr.user_id::text,
           u.email AS user_email,
           u.name AS user_name,
           mr.source_system,
           mr.message_type,
           mr.ack_deadline_at,
           mr.created_at,
           mr.trade_id::text,
           mr.escalation_level,
           mr.last_delivery_status,
           mr.last_delivery_channel,
           mr.manual_follow_up_status::text,
           mr.manual_follow_up_assignee,
           mr.manual_follow_up_claimed_at,
           mr.manual_follow_up_note
         FROM message_receipts mr
         LEFT JOIN users u ON u.id = mr.user_id
         WHERE mr.manual_follow_up_status IN ('pending', 'claimed')
           AND mr.acknowledged_at IS NULL
         ORDER BY
           CASE WHEN mr.manual_follow_up_status = 'claimed' THEN 0 ELSE 1 END ASC,
           COALESCE(mr.manual_follow_up_claimed_at, mr.ack_deadline_at, mr.created_at) ASC,
           mr.id DESC
         LIMIT 8`,
      ),
      query<{
        id: string;
        user_id: string;
        user_email: string | null;
        user_name: string | null;
        device_id: string;
        provider: 'webpush' | 'fcm' | 'apns';
        user_agent: string | null;
        locale: string | null;
        timezone: string | null;
        last_seen_at: string;
        created_at: string;
        is_dormant: boolean;
      }>(
        `SELECT
           ps.id::text,
           ps.user_id::text,
           u.email AS user_email,
           u.name AS user_name,
           ps.device_id,
           ps.provider,
           ps.user_agent,
           ps.locale,
           ps.timezone,
           ps.last_seen_at,
           ps.created_at,
           CASE WHEN ps.last_seen_at < now() - interval '30 day' THEN true ELSE false END AS is_dormant
         FROM push_subscriptions ps
         LEFT JOIN users u ON u.id = ps.user_id
         ${whereClause}
         ORDER BY
           CASE WHEN ps.last_seen_at < now() - interval '30 day' THEN 1 ELSE 0 END ASC,
           ps.last_seen_at DESC,
           ps.created_at DESC
         LIMIT $${params.length + 1}`,
        [...params, limit + 1],
      ),
      loadRuntimeWorkerStatuses(),
    ]);

    const limitedDevices = buildOverfetchListResult(deviceRows, limit);

    const emailProvider = config.RESEND_API_KEY
      ? 'resend'
      : config.SES_ACCESS_KEY && config.SES_SECRET_KEY
        ? 'ses'
        : 'none';

    res.json({
      runtime: {
        appUrl: config.APP_URL,
        messageOutboxMode: config.MESSAGE_OUTBOX_MODE,
        webPushConfigured: Boolean(config.WEB_PUSH_PUBLIC_KEY && config.WEB_PUSH_PRIVATE_KEY),
        webPushSubject: config.WEB_PUSH_SUBJECT,
        emailProvider,
        workers: runtimeWorkers,
      },
      summary: {
        outboxPending: Number(summary?.outbox_pending ?? 0),
        outboxProcessing: Number(summary?.outbox_processing ?? 0),
        outboxFailed: Number(summary?.outbox_failed ?? 0),
        outboxProcessed24h: Number(summary?.outbox_processed_24h ?? 0),
        outboxStaleLocks: Number(summary?.outbox_stale_locks ?? 0),
        receiptPendingAck: Number(summary?.receipt_pending_ack ?? 0),
        receiptOverdueAck: Number(summary?.receipt_overdue_ack ?? 0),
        receiptAcknowledged24h: Number(summary?.receipt_acknowledged_24h ?? 0),
        receiptManualFollowUpPending: Number(summary?.receipt_manual_follow_up_pending ?? 0),
        receiptManualFollowUpClaimed: Number(summary?.receipt_manual_follow_up_claimed ?? 0),
        pushActiveDevices: Number(summary?.push_active_devices ?? 0),
        pushActiveUsers: Number(summary?.push_active_users ?? 0),
        pushDormantDevices: Number(summary?.push_dormant_devices ?? 0),
        pushWebpushDevices: Number(summary?.push_webpush_devices ?? 0),
        pushFcmDevices: Number(summary?.push_fcm_devices ?? 0),
        pushApnsDevices: Number(summary?.push_apns_devices ?? 0),
        pendingEmails: Number(summary?.pending_emails ?? 0),
        failedEmails: Number(summary?.failed_emails ?? 0),
      },
      filters: {
        provider,
        state,
        query: deviceQuery,
        limit,
      },
      recentOutboxFailures: recentOutboxFailures.map(item => ({
        id: item.id,
        sourceSystem: item.source_system,
        userEmail: item.user_email,
        channels: Array.isArray(item.channels) ? item.channels : [],
        attempts: Number(item.attempts ?? 0),
        lastError: item.last_error,
        createdAt: item.created_at,
      })),
      recentReceiptFollowUps: recentReceiptFollowUps.map(item => ({
        id: item.id,
        userId: item.user_id,
        userEmail: item.user_email,
        userName: item.user_name,
        sourceSystem: item.source_system,
        messageType: item.message_type,
        ackDeadlineAt: item.ack_deadline_at,
        createdAt: item.created_at,
        tradeId: item.trade_id,
        escalationLevel: Number(item.escalation_level ?? 0),
        lastDeliveryStatus: item.last_delivery_status,
        lastDeliveryChannel: item.last_delivery_channel,
        followUpStatus: item.manual_follow_up_status,
        followUpAssignee: item.manual_follow_up_assignee,
        followUpClaimedAt: item.manual_follow_up_claimed_at,
        followUpNote: item.manual_follow_up_note,
      })),
      devices: {
        total: limitedDevices.total,
        hasMore: limitedDevices.hasMore,
        items: limitedDevices.items.map(item => ({
          id: item.id,
          userId: item.user_id,
          userEmail: item.user_email,
          userName: item.user_name,
          deviceId: item.device_id,
          provider: item.provider,
          userAgent: item.user_agent,
          locale: item.locale,
          timezone: item.timezone,
          lastSeenAt: item.last_seen_at,
          createdAt: item.created_at,
          isDormant: Boolean(item.is_dormant),
        })),
      },
      generatedAt: new Date().toISOString(),
    });
  }),
);

router.post(
  '/distribution/manual-message',
  validate(distributionManualMessageSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof distributionManualMessageSchema>;
    const targetUserQuery = body.targetUserQuery.trim();
    const linkUrl = normalizeDistributionManualUrl(body.url);
    const channels: string[] = [];

    if (body.storeInApp) channels.push('in_app');
    if (body.deliverPush) channels.push('push');

    const targetUser = isUuidLike(targetUserQuery)
      ? await queryOne<{ id: string; email: string; name: string | null }>(
        `SELECT id::text, email, name
         FROM users
         WHERE is_active = true
           AND id = $1::uuid`,
        [targetUserQuery],
      )
      : await queryOne<{ id: string; email: string; name: string | null }>(
        `SELECT id::text, email, name
         FROM users
         WHERE is_active = true
           AND lower(email) = lower($1)`,
        [targetUserQuery],
      );

    if (!targetUser) {
      return res.status(404).json({ error: '找不到指定用戶，或用戶目前未啟用' });
    }

    const subscriptions = body.deliverPush
      ? await query<{
        id: string;
        provider: 'webpush' | 'fcm' | 'apns';
        endpoint: string;
        public_key: string | null;
        auth_key: string | null;
        extra: Record<string, unknown> | null;
      }>(
        `SELECT
           id::text,
           provider,
           endpoint,
           public_key,
           auth_key,
           extra
         FROM push_subscriptions
         WHERE user_id = $1::uuid
           AND ($2::text IS NULL OR device_id = $2::text)
           AND is_active = true
         ORDER BY last_seen_at DESC, created_at DESC`,
        [targetUser.id, body.targetDeviceId ?? null],
      )
      : [];

    const persisted = await transaction(async client => {
      let notificationId: string | null = null;

      if (body.storeInApp) {
        const notificationResult = await client.query<{ id: string }>(
          `INSERT INTO notifications (user_id, signal_id, trade_id, type, title, body)
           VALUES ($1, NULL, NULL, $2, $3, $4)
           RETURNING id`,
          [targetUser.id, 'admin_manual_message', body.title, body.body],
        );
        notificationId = notificationResult.rows[0]?.id ?? null;
      }

      const receiptResult = await client.query<{ id: string }>(
        `INSERT INTO message_receipts (
           notification_id, user_id, signal_id, trade_id,
           source_system, message_type, channels,
           ack_required, ack_deadline_at,
           last_delivery_channel, last_delivery_status, last_delivery_error, last_sent_at,
           created_at, updated_at
         ) VALUES ($1, $2, NULL, NULL, $3, $4, $5::text[], false, NULL, $6, $7, NULL, $8, now(), now())
         RETURNING id::text`,
        [
          notificationId,
          targetUser.id,
          'admin-console',
          'admin_manual_message',
          channels,
          body.storeInApp ? 'in_app' : null,
          body.storeInApp ? 'stored' : 'queued',
          body.storeInApp ? new Date().toISOString() : null,
        ],
      );

      return {
        notificationId,
        receiptId: receiptResult.rows[0]?.id ?? null,
      };
    });

    let pushStatus: 'disabled' | 'skipped' | 'sent' | 'failed' = body.deliverPush ? 'skipped' : 'disabled';
    let deliveredCount = 0;
    let invalidSubscriptionIds: string[] = [];
    let pushErrors: string[] = [];
    let lastDeliveryStatus = body.storeInApp ? 'stored' : 'queued';
    let lastDeliveryChannel: 'in_app' | 'push' | null = body.storeInApp ? 'in_app' : null;
    let lastDeliveryError: string | null = null;

    if (body.deliverPush) {
      if (subscriptions.length === 0) {
        pushStatus = 'skipped';
        pushErrors = ['no-active-push-subscriptions'];
        if (!body.storeInApp) {
          lastDeliveryStatus = 'failed';
          lastDeliveryError = pushErrors[0];
        } else {
          lastDeliveryError = pushErrors[0];
        }
      } else {
        const pushResult = await deliverPush(subscriptions, {
          title: body.title,
          body: body.body,
          url: linkUrl,
          tag: persisted.notificationId
            ? `admin-manual-${persisted.notificationId}`
            : `admin-manual-${targetUser.id}`,
        });

        deliveredCount = pushResult.deliveredCount;
        invalidSubscriptionIds = pushResult.invalidSubscriptionIds;
        pushErrors = summarizePushErrors(pushResult.errors);

        if (invalidSubscriptionIds.length > 0) {
          await query(
            `UPDATE push_subscriptions
                SET is_active = false,
                    last_seen_at = now()
              WHERE id = ANY($1::uuid[])`,
            [invalidSubscriptionIds],
          );
        }

        if (deliveredCount > 0) {
          pushStatus = 'sent';
          lastDeliveryStatus = 'sent';
          lastDeliveryChannel = 'push';
          lastDeliveryError = pushErrors.length > 0 ? pushErrors.join('; ') : null;
        } else {
          pushStatus = 'failed';
          lastDeliveryStatus = 'failed';
          lastDeliveryChannel = 'push';
          lastDeliveryError = pushErrors.join('; ') || 'push-delivery-failed';
        }
      }
    }

    if (persisted.receiptId) {
      await query(
        `UPDATE message_receipts
            SET last_delivery_status = $1,
                last_delivery_channel = $2,
                last_delivery_error = $3,
                last_sent_at = CASE WHEN $1 IN ('sent', 'stored') THEN now() ELSE last_sent_at END,
                updated_at = now()
          WHERE id = $4`,
        [lastDeliveryStatus, lastDeliveryChannel, lastDeliveryError, persisted.receiptId],
      );
    }

    await writeAdminAudit(actor, 'distribution-manual-message', 'user', [targetUser.id], body.title, {
      channels,
      linkUrl,
      pushRequested: body.deliverPush,
      pushStatus,
      deliveredCount,
      invalidatedSubscriptions: invalidSubscriptionIds.length,
      targetUserQuery,
      targetDeviceId: body.targetDeviceId ?? null,
    });

    res.json({
      ok: true,
      targetUser,
      targetDeviceId: body.targetDeviceId ?? null,
      receiptId: persisted.receiptId,
      channels,
      linkUrl,
      inApp: {
        stored: body.storeInApp,
        notificationId: persisted.notificationId,
      },
      push: {
        requested: body.deliverPush,
        status: pushStatus,
        subscriptionCount: subscriptions.length,
        deliveredCount,
        invalidatedCount: invalidSubscriptionIds.length,
        errors: pushErrors,
      },
    });
  }),
);

router.get(
  '/signal-stats/summary',
  asyncHandler(async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    const strategyId = typeof req.query.strategyId === 'string' ? req.query.strategyId.trim() : '';
    const signalType = typeof req.query.signalType === 'string' && signalTypeSchema.safeParse(req.query.signalType).success
      ? req.query.signalType
      : '';
    const regime = typeof req.query.regime === 'string' && regimeSchema.safeParse(req.query.regime).success
      ? req.query.regime
      : '';
    const confidenceBucket = typeof req.query.confidenceBucket === 'string' && confidenceBucketSchema.safeParse(req.query.confidenceBucket).success
      ? req.query.confidenceBucket
      : '';
    const days = Number(req.query.days ?? 365);
    const safeDays = Number.isFinite(days) && days > 0 ? Math.min(days, 3650) : 365;

    const params: unknown[] = [safeDays];
    const filters = [`trigger_ts >= now() - ($1::int * interval '1 day')`];
    const confidenceExpr = buildSignalConfidenceExpression();

    if (symbol) {
      params.push(symbol);
      filters.push(`symbol = $${params.length}`);
    }
    if (strategyId) {
      params.push(strategyId);
      filters.push(`strategy_id = $${params.length}`);
    }
    if (signalType) {
      params.push(signalType);
      filters.push(`signal_type = $${params.length}`);
    }
    if (regime) {
      params.push(regime);
      filters.push(`market_regime = $${params.length}`);
    }
    if (confidenceBucket) {
      params.push(confidenceBucket);
      filters.push(`${confidenceExpr} = $${params.length}`);
    }

    const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : '';

    let overview: {
      signal_count: string;
      success_count: string;
      avg_return: string | null;
      avg_score: string | null;
    } | null = null;
    let strategyBreakdown: Array<{
      strategy_id: string;
      signal_count: string;
      success_rate: string | null;
      avg_return: string | null;
    }> = [];
    let symbolBreakdown: Array<{
      symbol: string;
      signal_count: string;
      success_rate: string | null;
      avg_return: string | null;
    }> = [];
    let regimeBreakdown: Array<{
      market_regime: string | null;
      signal_count: string;
      success_rate: string | null;
      avg_return: string | null;
    }> = [];
    let confidenceBreakdown: Array<{
      confidence_bucket: string;
      signal_count: string;
      success_rate: string | null;
      avg_return: string | null;
    }> = [];
    let signalTypeBreakdown: Array<{
      signal_type: string;
      signal_count: string;
      success_rate: string | null;
      avg_return: string | null;
    }> = [];

    try {
      [overview, strategyBreakdown, symbolBreakdown, regimeBreakdown, confidenceBreakdown, signalTypeBreakdown] = await Promise.all([
        queryOne<{
          signal_count: string;
          success_count: string;
          avg_return: string | null;
          avg_score: string | null;
        }>(
          `SELECT
             COUNT(*)::text AS signal_count,
             COUNT(*) FILTER (WHERE is_success IS TRUE)::text AS success_count,
             AVG(future_return_pct)::text AS avg_return,
             AVG(signal_score)::text AS avg_score
           FROM signal_stats
           ${whereClause}`,
          params,
        ),
        query<{
          strategy_id: string;
          signal_count: string;
          success_rate: string | null;
          avg_return: string | null;
        }>(
          `SELECT
             strategy_id,
             COUNT(*)::text AS signal_count,
             AVG(CASE WHEN is_success IS TRUE THEN 1.0 ELSE 0.0 END)::text AS success_rate,
             AVG(future_return_pct)::text AS avg_return
           FROM signal_stats
           ${whereClause}
           GROUP BY strategy_id
           ORDER BY COUNT(*) DESC, strategy_id ASC
           LIMIT 12`,
          params,
        ),
        query<{
          symbol: string;
          signal_count: string;
          success_rate: string | null;
          avg_return: string | null;
        }>(
          `SELECT
             symbol,
             COUNT(*)::text AS signal_count,
             AVG(CASE WHEN is_success IS TRUE THEN 1.0 ELSE 0.0 END)::text AS success_rate,
             AVG(future_return_pct)::text AS avg_return
           FROM signal_stats
           ${whereClause}
           GROUP BY symbol
           ORDER BY COUNT(*) DESC, symbol ASC
           LIMIT 12`,
          params,
        ),
        query<{
          market_regime: string | null;
          signal_count: string;
          success_rate: string | null;
          avg_return: string | null;
        }>(
          `SELECT
             COALESCE(market_regime, 'unknown') AS market_regime,
             COUNT(*)::text AS signal_count,
             AVG(CASE WHEN is_success IS TRUE THEN 1.0 ELSE 0.0 END)::text AS success_rate,
             AVG(future_return_pct)::text AS avg_return
           FROM signal_stats
           ${whereClause}
           GROUP BY COALESCE(market_regime, 'unknown')
           ORDER BY COUNT(*) DESC, COALESCE(market_regime, 'unknown') ASC`,
          params,
        ),
        query<{
          confidence_bucket: string;
          signal_count: string;
          success_rate: string | null;
          avg_return: string | null;
        }>(
          `SELECT
             ${confidenceExpr} AS confidence_bucket,
             COUNT(*)::text AS signal_count,
             AVG(CASE WHEN is_success IS TRUE THEN 1.0 ELSE 0.0 END)::text AS success_rate,
             AVG(future_return_pct)::text AS avg_return
           FROM signal_stats
           ${whereClause}
           GROUP BY ${confidenceExpr}
           ORDER BY
             CASE ${confidenceExpr}
               WHEN 'high' THEN 1
               WHEN 'medium' THEN 2
               ELSE 3
             END ASC`,
          params,
        ),
        query<{
          signal_type: string;
          signal_count: string;
          success_rate: string | null;
          avg_return: string | null;
        }>(
          `SELECT
             signal_type,
             COUNT(*)::text AS signal_count,
             AVG(CASE WHEN is_success IS TRUE THEN 1.0 ELSE 0.0 END)::text AS success_rate,
             AVG(future_return_pct)::text AS avg_return
           FROM signal_stats
           ${whereClause}
           GROUP BY signal_type
           ORDER BY COUNT(*) DESC, signal_type ASC`,
          params,
        ),
      ]);
    } catch (error) {
      if (!isMissingSignalStatsRelation(error)) {
        throw error;
      }
    }

    res.json({
      overview: {
        signal_count: Number(overview?.signal_count ?? 0),
        success_count: Number(overview?.success_count ?? 0),
        success_rate: Number(overview?.signal_count ?? 0) > 0
          ? Number(overview?.success_count ?? 0) / Number(overview?.signal_count ?? 1)
          : 0,
        avg_return: Number(overview?.avg_return ?? 0),
        avg_score: Number(overview?.avg_score ?? 0),
      },
      strategyBreakdown: strategyBreakdown.map(item => ({
        strategy_id: item.strategy_id,
        signal_count: Number(item.signal_count),
        success_rate: Number(item.success_rate ?? 0),
        avg_return: Number(item.avg_return ?? 0),
      })),
      symbolBreakdown: symbolBreakdown.map(item => ({
        symbol: item.symbol,
        signal_count: Number(item.signal_count),
        success_rate: Number(item.success_rate ?? 0),
        avg_return: Number(item.avg_return ?? 0),
      })),
      regimeBreakdown: regimeBreakdown.map(item => ({
        market_regime: item.market_regime ?? 'unknown',
        signal_count: Number(item.signal_count),
        success_rate: Number(item.success_rate ?? 0),
        avg_return: Number(item.avg_return ?? 0),
      })),
      confidenceBreakdown: confidenceBreakdown.map(item => ({
        confidence_bucket: item.confidence_bucket,
        signal_count: Number(item.signal_count),
        success_rate: Number(item.success_rate ?? 0),
        avg_return: Number(item.avg_return ?? 0),
      })),
      signalTypeBreakdown: signalTypeBreakdown.map(item => ({
        signal_type: item.signal_type,
        signal_count: Number(item.signal_count),
        success_rate: Number(item.success_rate ?? 0),
        avg_return: Number(item.avg_return ?? 0),
      })),
    });
  }),
);

router.get(
  '/signal-stats',
  asyncHandler(async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    const strategyId = typeof req.query.strategyId === 'string' ? req.query.strategyId.trim() : '';
    const signalType = typeof req.query.signalType === 'string' && signalTypeSchema.safeParse(req.query.signalType).success
      ? req.query.signalType
      : '';
    const regime = typeof req.query.regime === 'string' && regimeSchema.safeParse(req.query.regime).success
      ? req.query.regime
      : '';
    const confidenceBucket = typeof req.query.confidenceBucket === 'string' && confidenceBucketSchema.safeParse(req.query.confidenceBucket).success
      ? req.query.confidenceBucket
      : '';
    const days = Number(req.query.days ?? 365);
    const page = Number(req.query.page ?? 1);
    const pageSize = Number(req.query.pageSize ?? 20);
    const safeDays = Number.isFinite(days) && days > 0 ? Math.min(days, 3650) : 365;
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
    const safePageSize = Number.isFinite(pageSize) && pageSize > 0 ? Math.min(Math.floor(pageSize), 100) : 20;

    const params: unknown[] = [safeDays];
    const filters = [`trigger_ts >= now() - ($1::int * interval '1 day')`];
    const confidenceExpr = buildSignalConfidenceExpression();

    if (symbol) {
      params.push(symbol);
      filters.push(`symbol = $${params.length}`);
    }
    if (strategyId) {
      params.push(strategyId);
      filters.push(`strategy_id = $${params.length}`);
    }
    if (signalType) {
      params.push(signalType);
      filters.push(`signal_type = $${params.length}`);
    }
    if (regime) {
      params.push(regime);
      filters.push(`market_regime = $${params.length}`);
    }
    if (confidenceBucket) {
      params.push(confidenceBucket);
      filters.push(`${confidenceExpr} = $${params.length}`);
    }

    const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : '';

    let countRow: { total: string } | null = null;
    let rows: Array<{
      id: string;
      strategy_id: string;
      signal_type: string;
      symbol: string;
      trigger_ts: string;
      trigger_price: string;
      signal_score: string | null;
      confidence_bucket: string;
      horizon_days: number;
      future_return_pct: string | null;
      max_upside_pct: string | null;
      max_downside_pct: string | null;
      is_success: boolean | null;
      market_regime: string | null;
      extra: Record<string, unknown> | null;
    }> = [];

    try {
      countRow = await queryOne<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM signal_stats
         ${whereClause}`,
        params,
      );

      params.push(safePageSize, (safePage - 1) * safePageSize);
      rows = await query<{
        id: string;
        strategy_id: string;
        signal_type: string;
        symbol: string;
        trigger_ts: string;
        trigger_price: string;
        signal_score: string | null;
        confidence_bucket: string;
        horizon_days: number;
        future_return_pct: string | null;
        max_upside_pct: string | null;
        max_downside_pct: string | null;
        is_success: boolean | null;
        market_regime: string | null;
        extra: Record<string, unknown> | null;
      }>(
        `SELECT
           id,
           strategy_id,
           signal_type,
           symbol,
           trigger_ts,
           trigger_price::text,
           signal_score::text,
           ${confidenceExpr} AS confidence_bucket,
           horizon_days,
           future_return_pct::text,
           max_upside_pct::text,
           max_downside_pct::text,
           is_success,
           market_regime,
           extra
         FROM signal_stats
         ${whereClause}
         ORDER BY trigger_ts DESC
         LIMIT $${params.length - 1}
         OFFSET $${params.length}`,
        params,
      );
    } catch (error) {
      if (!isMissingSignalStatsRelation(error)) {
        throw error;
      }
    }

    res.json({
      total: Number(countRow?.total ?? 0),
      page: safePage,
      pageSize: safePageSize,
      items: rows.map(row => ({
        ...row,
        trigger_price: Number(row.trigger_price),
        signal_score: row.signal_score === null ? null : Number(row.signal_score),
        confidence_bucket: row.confidence_bucket,
        future_return_pct: row.future_return_pct === null ? null : Number(row.future_return_pct),
        max_upside_pct: row.max_upside_pct === null ? null : Number(row.max_upside_pct),
        max_downside_pct: row.max_downside_pct === null ? null : Number(row.max_downside_pct),
      })),
    });
  }),
);

router.get(
  '/strategy-health',
  asyncHandler(async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    const strategyId = typeof req.query.strategyId === 'string' ? req.query.strategyId.trim() : '';
    const signalType = typeof req.query.signalType === 'string' && signalTypeSchema.safeParse(req.query.signalType).success
      ? req.query.signalType
      : '';
    const regime = typeof req.query.regime === 'string' && regimeSchema.safeParse(req.query.regime).success
      ? req.query.regime
      : '';
    const confidenceBucket = typeof req.query.confidenceBucket === 'string' && confidenceBucketSchema.safeParse(req.query.confidenceBucket).success
      ? req.query.confidenceBucket
      : '';
    const limit = Number(req.query.limit ?? 8);
    const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 20) : 8;

    const baseParams: unknown[] = [];
    const filters: string[] = [`trigger_ts >= now() - interval '365 day'`];
    const confidenceExpr = buildSignalConfidenceExpression();

    if (symbol) {
      baseParams.push(symbol);
      filters.push(`symbol = $${baseParams.length}`);
    }
    if (strategyId) {
      baseParams.push(strategyId);
      filters.push(`strategy_id = $${baseParams.length}`);
    }
    if (signalType) {
      baseParams.push(signalType);
      filters.push(`signal_type = $${baseParams.length}`);
    }
    if (regime) {
      baseParams.push(regime);
      filters.push(`market_regime = $${baseParams.length}`);
    }
    if (confidenceBucket) {
      baseParams.push(confidenceBucket);
      filters.push(`${confidenceExpr} = $${baseParams.length}`);
    }

    const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const limitPlaceholder = `$${baseParams.length + 1}`;

    let degradationRows: Array<{
      strategy_id: string;
      symbol: string;
      recent_count: string;
      base_count: string;
      recent_success_rate: string | null;
      base_success_rate: string | null;
      recent_avg_return: string | null;
      base_avg_return: string | null;
      success_rate_delta: string | null;
      avg_return_delta: string | null;
      status: 'degraded' | 'improving' | 'stable';
    }> = [];
    let trendRows: Array<{
      symbol: string;
      window_days: number;
      strategy_id: string;
      signal_count: string;
      success_rate: string | null;
      avg_return: string | null;
      avg_score: string | null;
    }> = [];
    let rollingRows: Array<{
      strategy_id: string;
      window_days: number;
      signal_count: string;
      success_rate: string | null;
      avg_return: string | null;
      avg_score: string | null;
    }> = [];

    try {
      [degradationRows, trendRows, rollingRows] = await Promise.all([
        query<{
          strategy_id: string;
          symbol: string;
          recent_count: string;
          base_count: string;
          recent_success_rate: string | null;
          base_success_rate: string | null;
          recent_avg_return: string | null;
          base_avg_return: string | null;
          success_rate_delta: string | null;
          avg_return_delta: string | null;
          status: 'degraded' | 'improving' | 'stable';
        }>(
          `WITH filtered AS (
             SELECT strategy_id, symbol, trigger_ts, future_return_pct, is_success
             FROM signal_stats
             ${whereClause}
           )
           SELECT
             strategy_id,
             symbol,
             COUNT(*) FILTER (WHERE trigger_ts >= now() - interval '90 day')::text AS recent_count,
             COUNT(*)::text AS base_count,
             AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
               FILTER (WHERE trigger_ts >= now() - interval '90 day')::text AS recent_success_rate,
             AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)::text AS base_success_rate,
             AVG(future_return_pct) FILTER (WHERE trigger_ts >= now() - interval '90 day')::text AS recent_avg_return,
             AVG(future_return_pct)::text AS base_avg_return,
             (
               AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
                 FILTER (WHERE trigger_ts >= now() - interval '90 day')
               -
               AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
             )::text AS success_rate_delta,
             (
               AVG(future_return_pct) FILTER (WHERE trigger_ts >= now() - interval '90 day')
               -
               AVG(future_return_pct)
             )::text AS avg_return_delta,
             CASE
               WHEN COUNT(*) FILTER (WHERE trigger_ts >= now() - interval '90 day') < 5 OR COUNT(*) < 20 THEN 'stable'
               WHEN (
                 AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
                   FILTER (WHERE trigger_ts >= now() - interval '90 day')
                 -
                 AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
               ) <= -0.15
                OR (
                 AVG(future_return_pct) FILTER (WHERE trigger_ts >= now() - interval '90 day')
                 -
                 AVG(future_return_pct)
               ) <= -0.03
               THEN 'degraded'
               WHEN (
                 AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
                   FILTER (WHERE trigger_ts >= now() - interval '90 day')
                 -
                 AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
               ) >= 0.08
                AND (
                 AVG(future_return_pct) FILTER (WHERE trigger_ts >= now() - interval '90 day')
                 -
                 AVG(future_return_pct)
               ) >= 0
               THEN 'improving'
               ELSE 'stable'
             END AS status
           FROM filtered
           GROUP BY strategy_id, symbol
           HAVING COUNT(*) >= 8
           ORDER BY
             CASE
               WHEN (
                 AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
                   FILTER (WHERE trigger_ts >= now() - interval '90 day')
                 -
                 AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
               ) IS NULL THEN 1
               ELSE 0
             END ASC,
             (
               AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
                 FILTER (WHERE trigger_ts >= now() - interval '90 day')
               -
               AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
             ) ASC NULLS LAST,
             (
               AVG(future_return_pct) FILTER (WHERE trigger_ts >= now() - interval '90 day')
               -
               AVG(future_return_pct)
             ) ASC NULLS LAST,
             COUNT(*) DESC,
             strategy_id ASC,
             symbol ASC
           LIMIT ${limitPlaceholder}`,
          [...baseParams, safeLimit],
        ),
        query<{
          symbol: string;
          window_days: number;
          strategy_id: string;
          signal_count: string;
          success_rate: string | null;
          avg_return: string | null;
          avg_score: string | null;
        }>(
          `WITH filtered AS (
             SELECT strategy_id, symbol, trigger_ts, future_return_pct, is_success, signal_score
             FROM signal_stats
             ${whereClause}
           ),
           candidate_symbols AS (
             SELECT symbol
             FROM filtered
             GROUP BY symbol
             ORDER BY COUNT(*) DESC, symbol ASC
             LIMIT ${limitPlaceholder}
           ),
           windows(window_days) AS (
             VALUES (30), (90), (180), (365)
           ),
           aggregated AS (
             SELECT
               f.symbol,
               w.window_days,
               f.strategy_id,
               COUNT(*) FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days)) AS signal_count,
               AVG(CASE WHEN f.is_success IS TRUE THEN 1.0 WHEN f.is_success IS FALSE THEN 0.0 END)
                 FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days)) AS success_rate,
               AVG(f.future_return_pct)
                 FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days)) AS avg_return,
               AVG(f.signal_score)
                 FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days)) AS avg_score
             FROM filtered f
             JOIN candidate_symbols cs ON cs.symbol = f.symbol
             CROSS JOIN windows w
             GROUP BY f.symbol, w.window_days, f.strategy_id
           ),
           ranked AS (
             SELECT *,
               ROW_NUMBER() OVER (
                 PARTITION BY symbol, window_days
                 ORDER BY
                   success_rate DESC NULLS LAST,
                   avg_return DESC NULLS LAST,
                   signal_count DESC,
                   strategy_id ASC
               ) AS row_num
             FROM aggregated
             WHERE signal_count > 0
           )
           SELECT
             symbol,
             window_days,
             strategy_id,
             signal_count::text,
             success_rate::text,
             avg_return::text,
             avg_score::text
           FROM ranked
           WHERE row_num = 1
           ORDER BY symbol ASC, window_days ASC`,
          [...baseParams, safeLimit],
        ),
        query<{
          strategy_id: string;
          window_days: number;
          signal_count: string;
          success_rate: string | null;
          avg_return: string | null;
          avg_score: string | null;
        }>(
          `WITH filtered AS (
             SELECT strategy_id, symbol, trigger_ts, future_return_pct, is_success, signal_score
             FROM signal_stats
             ${whereClause}
           ),
           candidate_strategies AS (
             SELECT strategy_id
             FROM filtered
             GROUP BY strategy_id
             ORDER BY COUNT(*) DESC, strategy_id ASC
             LIMIT ${limitPlaceholder}
           ),
           windows(window_days) AS (
             VALUES (30), (90), (180), (365)
           )
           SELECT
             f.strategy_id,
             w.window_days,
             COUNT(*) FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days))::text AS signal_count,
             AVG(CASE WHEN f.is_success IS TRUE THEN 1.0 WHEN f.is_success IS FALSE THEN 0.0 END)
               FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days))::text AS success_rate,
             AVG(f.future_return_pct)
               FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days))::text AS avg_return,
             AVG(f.signal_score)
               FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days))::text AS avg_score
           FROM filtered f
           JOIN candidate_strategies cs ON cs.strategy_id = f.strategy_id
           CROSS JOIN windows w
           GROUP BY f.strategy_id, w.window_days
           HAVING COUNT(*) FILTER (WHERE f.trigger_ts >= now() - make_interval(days => w.window_days)) > 0
           ORDER BY f.strategy_id ASC, w.window_days ASC`,
          [...baseParams, safeLimit],
        ),
      ]);
    } catch (error) {
      if (!isMissingSignalStatsRelation(error)) {
        throw error;
      }
    }

    const symbolTrendMap = new Map<string, {
      symbol: string;
      windows: Partial<Record<typeof STRATEGY_WINDOWS[number], {
        strategy_id: string;
        signal_count: number;
        success_rate: number;
        avg_return: number;
        avg_score: number;
      }>>;
    }>();

    for (const row of trendRows) {
      const key = row.symbol;
      const existing = symbolTrendMap.get(key) ?? { symbol: row.symbol, windows: {} };
      existing.windows[row.window_days as typeof STRATEGY_WINDOWS[number]] = {
        strategy_id: row.strategy_id,
        signal_count: Number(row.signal_count),
        success_rate: Number(row.success_rate ?? 0),
        avg_return: Number(row.avg_return ?? 0),
        avg_score: Number(row.avg_score ?? 0),
      };
      symbolTrendMap.set(key, existing);
    }

    res.json({
      windows: [...STRATEGY_WINDOWS],
      degradation: degradationRows.map(row => ({
        strategy_id: row.strategy_id,
        symbol: row.symbol,
        recent_count: Number(row.recent_count),
        base_count: Number(row.base_count),
        recent_success_rate: Number(row.recent_success_rate ?? 0),
        base_success_rate: Number(row.base_success_rate ?? 0),
        recent_avg_return: Number(row.recent_avg_return ?? 0),
        base_avg_return: Number(row.base_avg_return ?? 0),
        success_rate_delta: Number(row.success_rate_delta ?? 0),
        avg_return_delta: Number(row.avg_return_delta ?? 0),
        status: row.status,
      })),
      symbolTrends: Array.from(symbolTrendMap.values()),
      rollingComparisons: rollingRows.map(row => ({
        strategy_id: row.strategy_id,
        window_days: row.window_days,
        signal_count: Number(row.signal_count),
        success_rate: Number(row.success_rate ?? 0),
        avg_return: Number(row.avg_return ?? 0),
        avg_score: Number(row.avg_score ?? 0),
      })),
    });
  }),
);

router.get(
  '/tradingagents/analyses/:requestId',
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'signals:read')) return res.status(403).json({ error: 'Forbidden' });

    let item: TradingAgentsAnalysisRecord | null = null;
    try {
      item = await findTradingAgentsAnalysisByRequestId(req.params.requestId);
    } catch (error) {
      if (isMissingTradingAgentsRelation(error)) {
        return res.status(503).json({ error: 'TradingAgents read model is not ready' });
      }
      throw error;
    }

    if (!item) {
      return res.status(404).json({ error: 'Not found' });
    }

    res.json({
      item: serializeTradingAgentsAnalysisRecord(item, { includeDetail: true }),
    });
  }),
);

router.post(
  '/tradingagents/submit',
  validate(tradingAgentsManualSubmitSchema, 'body'),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!canSubmitTradingAgents(actor)) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof tradingAgentsManualSubmitSchema>;
    const analysisDate = body.analysisDate ?? new Date().toISOString().slice(0, 10);
    const runId = body.runId.trim() || buildTradingAgentsManualRunId();
    const normalizedSelectedAnalysts = Array.from(new Set((body.selectedAnalysts ?? [])
      .map(value => value.trim())
      .filter(Boolean)));
    const selectedAnalysts = normalizedSelectedAnalysts.length > 0 ? normalizedSelectedAnalysts : undefined;
    const effectiveSelectedAnalysts = selectedAnalysts ?? parseTradingAgentsSelectedAnalysts();
    const triggerContext = {
      submittedFrom: 'admin-console',
      actorEmail: actor.email,
      actorRole: actor.role,
      note: body.note || null,
      publishVideo: body.publishVideo,
      videoPrivacyStatus: body.videoPrivacyStatus,
      debug: body.debug,
      selectedAnalysts: effectiveSelectedAnalysts,
    };

    let outcome: Awaited<ReturnType<typeof submitTradingAgentsAnalysisRequest>>;
    try {
      outcome = await submitTradingAgentsAnalysisRequest({
        source: 'admin-console',
        triggerType: 'manual',
        ticker: body.ticker,
        analysisDate,
        runId,
        triggerContext,
        selectedAnalysts,
        debug: body.debug,
        publishVideo: body.publishVideo,
        videoPrivacyStatus: body.publishVideo ? body.videoPrivacyStatus : undefined,
      });
    } catch (error) {
      if (isMissingTradingAgentsRelation(error)) {
        return res.status(503).json({ error: 'TradingAgents read model is not ready' });
      }
      throw error;
    }

    let record: TradingAgentsAnalysisRecord | null = null;
    if (outcome.status === 'accepted' || outcome.status === 'duplicate') {
      try {
        record = await findTradingAgentsAnalysisByRequestId(outcome.requestId);
      } catch (error) {
        if (!isMissingTradingAgentsRelation(error)) {
          throw error;
        }
      }

      if (!record && outcome.status === 'accepted') {
        record = buildPendingTradingAgentsAnalysisRecord({
          requestId: outcome.requestId,
          jobId: outcome.jobId,
          ticker: body.ticker,
          analysisDate,
          triggerType: 'manual',
          triggerContext,
        });
      }
    }

    await writeAdminAudit(
      actor,
      'tradingagents-submit',
      'tradingagents_analysis_records',
      [outcome.requestId],
      body.note || null,
      {
        ticker: body.ticker,
        analysisDate,
        runId,
        selectedAnalysts: effectiveSelectedAnalysts,
        publishVideo: body.publishVideo,
        videoPrivacyStatus: body.publishVideo ? body.videoPrivacyStatus : null,
        debug: body.debug,
        outcome: outcome.status,
        jobId: 'jobId' in outcome ? outcome.jobId : null,
        reason: 'reason' in outcome ? outcome.reason : null,
      },
    );

    res.json({
      outcome: {
        status: outcome.status,
        requestId: outcome.requestId,
        jobId: 'jobId' in outcome ? outcome.jobId : null,
        reason: 'reason' in outcome ? outcome.reason : null,
      },
      record: record ? serializeTradingAgentsAnalysisRecord(record, { includeDetail: true }) : null,
      submitted: {
        ticker: body.ticker,
        analysisDate,
        runId,
        selectedAnalysts: effectiveSelectedAnalysts,
        publishVideo: body.publishVideo,
        videoPrivacyStatus: body.publishVideo ? body.videoPrivacyStatus : null,
        debug: body.debug,
        note: body.note || null,
      },
    });
  }),
);

router.get(
  '/tradingagents/analyses',
  validate(tradingAgentsAnalysisQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'signals:read')) return res.status(403).json({ error: 'Forbidden' });

    const {
      status,
      delayedOnly,
      ticker,
      limit,
    } = req.query as unknown as z.infer<typeof tradingAgentsAnalysisQuerySchema>;

    const normalizedTicker = ticker.trim().toUpperCase();
    const params: unknown[] = [];
    const filters: string[] = [];

    if (status !== 'all') {
      params.push(status);
      filters.push(`tar.tradingagents_status = $${params.length}`);
    }

    if (delayedOnly) {
      filters.push(`tar.is_delayed = true`);
    }

    if (normalizedTicker) {
      params.push(normalizedTicker);
      filters.push(`tar.ticker = $${params.length}`);
    }

    const whereClause = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
    const itemParams = [...params, limit + 1];

    let storageReady = true;
    let summary: {
      total: string;
      delayed: string;
      queued: string;
      running: string;
      succeeded: string;
      failed: string;
      canceled: string;
    } | null = null;
    let itemRows: Array<{
      request_id: string;
      job_id: string;
      ticker: string;
      analysis_date: string;
      trigger_type: string;
      submitted_at: string;
      last_polled_at: string | null;
      last_webhook_received_at: string | null;
      tradingagents_status: string;
      final_action: string | null;
      decision_summary: string | null;
      error_code: string | null;
      error_message: string | null;
      report_uri: string | null;
      result_uri: string | null;
      youtube_video_id: string | null;
      youtube_url: string | null;
      attempt_count: number;
      started_at: string | null;
      finished_at: string | null;
      duration_ms: number | null;
      is_delayed: boolean;
      delayed_at: string | null;
      updated_at: string;
    }> = [];

    try {
      [summary, itemRows] = await Promise.all([
        queryOne<{
          total: string;
          delayed: string;
          queued: string;
          running: string;
          succeeded: string;
          failed: string;
          canceled: string;
        }>(
          `SELECT
             COUNT(*)::text AS total,
             COUNT(*) FILTER (WHERE is_delayed IS TRUE)::text AS delayed,
             COUNT(*) FILTER (WHERE tradingagents_status = 'queued')::text AS queued,
             COUNT(*) FILTER (WHERE tradingagents_status = 'running')::text AS running,
             COUNT(*) FILTER (WHERE tradingagents_status = 'succeeded')::text AS succeeded,
             COUNT(*) FILTER (WHERE tradingagents_status = 'failed')::text AS failed,
             COUNT(*) FILTER (WHERE tradingagents_status = 'canceled')::text AS canceled
           FROM tradingagents_analysis_records tar
           ${whereClause}`,
          params,
        ),
        query<{
          request_id: string;
          job_id: string;
          ticker: string;
          analysis_date: string;
          trigger_type: string;
          submitted_at: string;
          last_polled_at: string | null;
          last_webhook_received_at: string | null;
          tradingagents_status: string;
          final_action: string | null;
          decision_summary: string | null;
          error_code: string | null;
          error_message: string | null;
          report_uri: string | null;
          result_uri: string | null;
          youtube_video_id: string | null;
          youtube_url: string | null;
          attempt_count: number;
          started_at: string | null;
          finished_at: string | null;
          duration_ms: number | null;
          is_delayed: boolean;
          delayed_at: string | null;
          updated_at: string;
        }>(
          `SELECT
             tar.request_id,
             tar.job_id,
             tar.ticker,
             tar.analysis_date::text,
             tar.trigger_type,
             tar.submitted_at::text,
             tar.last_polled_at::text,
             tar.last_webhook_received_at::text,
             tar.tradingagents_status,
             tar.final_action,
             tar.decision_summary,
             tar.error_code,
             tar.error_message,
             tar.report_uri,
             tar.result_uri,
             tar.youtube_video_id,
             tar.youtube_url,
             tar.attempt_count,
             tar.started_at::text,
             tar.finished_at::text,
             tar.duration_ms,
             tar.is_delayed,
             tar.delayed_at::text,
             tar.updated_at::text
           FROM tradingagents_analysis_records tar
           ${whereClause}
           ORDER BY tar.submitted_at DESC, tar.request_id DESC
           LIMIT $${itemParams.length}`,
          itemParams,
        ),
      ]);
    } catch (error) {
      if (!isMissingTradingAgentsRelation(error)) {
        throw error;
      }
      storageReady = false;
    }

    const limitedItems = buildOverfetchListResult(itemRows, limit);
    const operatorBaseUrl = getTradingAgentsOperatorBaseUrl();

    res.json({
      ...buildTradingAgentsConsoleState(actor, { storageReady }),
      summary: {
        total: Number(summary?.total ?? 0),
        delayed: Number(summary?.delayed ?? 0),
        queued: Number(summary?.queued ?? 0),
        running: Number(summary?.running ?? 0),
        succeeded: Number(summary?.succeeded ?? 0),
        failed: Number(summary?.failed ?? 0),
        canceled: Number(summary?.canceled ?? 0),
      },
      filters: {
        status,
        delayedOnly: Boolean(delayedOnly),
        ticker: normalizedTicker,
        limit,
      },
      total: limitedItems.total,
      hasMore: limitedItems.hasMore,
      items: limitedItems.items.map(item => ({
        request_id: item.request_id,
        job_id: item.job_id,
        ticker: item.ticker,
        analysis_date: item.analysis_date,
        trigger_type: item.trigger_type,
        submitted_at: item.submitted_at,
        last_polled_at: item.last_polled_at,
        last_webhook_received_at: item.last_webhook_received_at,
        tradingagents_status: item.tradingagents_status,
        final_action: item.final_action,
        decision_summary: item.decision_summary,
        error_code: item.error_code,
        error_message: item.error_message,
        report_uri: resolveTradingAgentsOperatorUrl(item.report_uri, operatorBaseUrl),
        result_uri: resolveTradingAgentsOperatorUrl(item.result_uri, operatorBaseUrl),
        youtube_video_id: item.youtube_video_id,
        youtube_url: resolveTradingAgentsOperatorUrl(item.youtube_url, operatorBaseUrl) ?? item.youtube_url,
        attempt_count: item.attempt_count,
        started_at: item.started_at,
        finished_at: item.finished_at,
        duration_ms: item.duration_ms,
        is_delayed: item.is_delayed,
        delayed_at: item.delayed_at,
        updated_at: item.updated_at,
      })),
    });
  }),
);

router.get(
  '/live-decision',
  asyncHandler(async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    if (!symbol) {
      return res.status(400).json({ error: 'symbol is required' });
    }

    const rows = await query<OhlcvAdminRow>(
      `SELECT ts, o, h, l, c, v
       FROM ohlcv
       WHERE symbol = $1
         AND tf = '1d'
       ORDER BY ts DESC
       LIMIT 220`,
      [symbol],
    );

    if (rows.length < 60) {
      return res.status(404).json({ error: 'Not enough history for live decision review' });
    }

    const history = rowsToHistory(symbol, rows.reverse());
    const analysis = await analyzeWithPreferredStrategy(symbol, history, '1d');
    if (!analysis) {
      return res.status(404).json({ error: 'Unable to analyze symbol' });
    }

    res.json({
      symbol,
      marketRegime: analysis.marketRegime,
      selection: analysis.selection,
      alertDecision: analysis.alertDecision,
      candidates: analysis.candidates,
      result: {
        pluginId: analysis.result.pluginId,
        buySignal: analysis.result.buySignal,
        sellSignal: analysis.result.sellSignal,
        prediction: analysis.result.prediction,
        metadata: analysis.result.metadata,
      },
      latestPrice: history.at(-1)?.close ?? null,
    });
  }),
);

router.get(
  '/backtests/runs',
  asyncHandler(async (_req, res) => {
    const runs = await query<{
      id: string;
      strategy_id: string;
      scope_value: string;
      timeframe: string;
      status: string;
      date_from: string;
      date_to: string;
      started_at: string | null;
      finished_at: string | null;
      created_at: string;
      extra: Record<string, unknown> | null;
    }>(
      `SELECT
         id,
         strategy_id,
         scope_value,
         timeframe,
         status,
         date_from::text,
         date_to::text,
         started_at,
         finished_at,
         created_at,
         extra
       FROM backtest_runs
       ORDER BY created_at DESC
       LIMIT 50`,
    );

    res.json({ runs });
  }),
);

router.get(
  '/backtests/runs/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const run = await queryOne<{
      id: string;
      strategy_id: string;
      scope_type: string;
      scope_value: string;
      timeframe: string;
      status: string;
      date_from: string;
      date_to: string;
      params_json: Record<string, unknown>;
      position_rules_json: Record<string, unknown>;
      started_at: string | null;
      finished_at: string | null;
      created_at: string;
      extra: Record<string, unknown> | null;
    }>(
      `SELECT
         id,
         strategy_id,
         scope_type,
         scope_value,
         timeframe,
         status,
         date_from::text,
         date_to::text,
         params_json,
         position_rules_json,
         started_at,
         finished_at,
         created_at,
         extra
       FROM backtest_runs
       WHERE id = $1`,
      [id],
    );

    if (!run) {
      return res.status(404).json({ error: 'Backtest run not found' });
    }

    const [metrics, rankings, trades] = await Promise.all([
      query(
        `SELECT *
         FROM backtest_metrics
         WHERE run_id = $1
         ORDER BY score DESC NULLS LAST, total_pnl DESC`,
        [id],
      ),
      query(
        `SELECT *
         FROM strategy_rankings
         WHERE source_run_id = $1
         ORDER BY rank ASC`,
        [id],
      ),
      query(
        `SELECT *
         FROM backtest_trades
         WHERE run_id = $1
         ORDER BY exit_ts DESC
         LIMIT 200`,
        [id],
      ),
    ]);

    res.json({ run, metrics, rankings, trades });
  }),
);

router.post(
  '/backtests/runs',
  validate(createBacktestSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'backtests:run')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof createBacktestSchema>;

    const result = await runAndPersistBacktest({
      symbol: body.symbol,
      timeframe: body.timeframe,
      dateFrom: body.dateFrom,
      dateTo: body.dateTo,
      strategyId: body.strategyId,
      createdBy: req.userId,
      options: {
        lookbackBars: body.lookbackBars,
        initialBalance: body.initialBalance,
        positionPct: body.positionPct,
        feeRate: body.feeRate,
        stopMultiplier: body.stopMultiplier,
        profitMultiplier: body.profitMultiplier,
        maxHoldBars: body.maxHoldBars,
        minBuyScore: body.minBuyScore,
        minSellScore: body.minSellScore,
        minPredProb: body.minPredProb,
        allowShort: body.allowShort,
        includePredictions: body.includePredictions,
      },
    });

    await writeAdminAudit(
      actor,
      'backtest-run-create',
      'symbol',
      [body.symbol],
      undefined,
      {
        strategyId: body.strategyId ?? 'multi-strategy',
        timeframe: body.timeframe,
      },
    );

    res.status(201).json(result);
  }),
);

router.get(
  '/users',
  asyncHandler(async (_req, res) => {
    const users = await query<{
      id: string;
      email: string;
      name: string | null;
      plan: string;
      is_active: boolean;
      last_login_at: string | null;
      created_at: string;
      watchlist_count: string;
      portfolio_count: string;
      sent_email_count: string;
      pending_email_count: string;
      last_email_sent_at: string | null;
    }>(
      `SELECT
         u.id,
         u.email,
         u.name,
         CASE WHEN u.plan = 'premium' THEN 'max' ELSE u.plan::text END AS plan,
         u.is_active,
         u.last_login_at,
         u.created_at,
         COALESCE(w.watchlist_count, 0)::text AS watchlist_count,
         COALESCE(p.portfolio_count, 0)::text AS portfolio_count,
         COALESCE(e.sent_email_count, 0)::text AS sent_email_count,
         COALESCE(e.pending_email_count, 0)::text AS pending_email_count,
         e.last_email_sent_at
       FROM users u
       LEFT JOIN (
         SELECT user_id, COUNT(*) AS watchlist_count
         FROM user_watchlist
         GROUP BY user_id
       ) w ON w.user_id = u.id
       LEFT JOIN (
         SELECT user_id, COUNT(*) AS portfolio_count
         FROM user_portfolio
         GROUP BY user_id
       ) p ON p.user_id = u.id
       LEFT JOIN (
         SELECT
           user_id,
           COUNT(*) FILTER (WHERE status = 'sent') AS sent_email_count,
           COUNT(*) FILTER (WHERE status IN ('pending', 'sending')) AS pending_email_count,
           MAX(sent_at) AS last_email_sent_at
         FROM email_queue
         GROUP BY user_id
       ) e ON e.user_id = u.id
       ORDER BY u.created_at DESC`,
    );

    res.json({ users });
  }),
);

router.get(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    const user = await queryOne<{
      id: string;
      email: string;
      name: string | null;
      plan: string;
      is_active: boolean;
      locale: string;
      timezone: string;
      created_at: string;
      last_login_at: string | null;
    }>(
      `SELECT
         id,
         email,
         name,
         CASE WHEN plan = 'premium' THEN 'max' ELSE plan::text END AS plan,
         is_active,
         locale,
         timezone,
         created_at,
         last_login_at
       FROM users
       WHERE id = $1`,
      [id],
    );

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const [account, watchlist, portfolio, emails] = await Promise.all([
      queryOne<{
        total_capital: string;
        currency: string;
      }>(
        `SELECT total_capital, currency FROM user_account WHERE user_id = $1`,
        [id],
      ),
      query<{
        id: string;
        symbol: string;
        notify: boolean;
        min_score: number;
        created_at: string;
      }>(
        `SELECT id, symbol, notify, min_score, created_at
         FROM user_watchlist
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [id],
      ),
      query<{
        id: string;
        symbol: string;
        shares: string;
        avg_cost: string;
        total_capital: string;
        target_profit: string;
        stop_loss: string;
        notify: boolean;
        updated_at: string;
      }>(
        `SELECT id, symbol, shares, avg_cost, total_capital, target_profit, stop_loss, notify, updated_at
         FROM user_portfolio
         WHERE user_id = $1
         ORDER BY updated_at DESC`,
        [id],
      ),
      query<{
        id: string;
        subject: string;
        email: string;
        status: string;
        priority: number;
        created_at: string;
        sent_at: string | null;
      }>(
        `SELECT id, subject, email, status, priority, created_at, sent_at
         FROM email_queue
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 30`,
        [id],
      ),
    ]);

    res.json({
      user,
      account: account ?? { total_capital: '0', currency: 'USD' },
      watchlist,
      portfolio,
      emails,
    });
  }),
);

router.put(
  '/users/:id',
  validate(updateUserSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'users:write')) return res.status(403).json({ error: 'Forbidden' });

    const { id } = req.params;
    const body = req.body as z.infer<typeof updateUserSchema>;

    const updates: string[] = [];
    const params: unknown[] = [id];

    if (body.plan !== undefined) {
      params.push(body.plan === 'max' ? 'premium' : body.plan);
      updates.push(`plan = $${params.length}::user_plan`);
    }
    if (body.is_active !== undefined) {
      params.push(body.is_active);
      updates.push(`is_active = $${params.length}`);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    const user = await queryOne<{
      id: string;
      email: string;
      plan: string;
      is_active: boolean;
    }>(
      `UPDATE users
       SET ${updates.join(', ')}
       WHERE id = $1
       RETURNING id, email, CASE WHEN plan = 'premium' THEN 'max' ELSE plan::text END AS plan, is_active`,
      params,
    );

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    await writeAdminAudit(
      actor,
      'user-update',
      'user',
      [id],
      undefined,
      {
        plan: body.plan ?? null,
        is_active: body.is_active ?? null,
      },
    );

    res.json({ user });
  }),
);

router.post(
  '/users/bulk',
  validate(bulkUserUpdateSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'users:bulk')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof bulkUserUpdateSchema>;
    const updates: string[] = [];
    const params: unknown[] = [body.ids];

    if (body.plan !== undefined) {
      params.push(body.plan === 'max' ? 'premium' : body.plan);
      updates.push(`plan = $${params.length}::user_plan`);
    }
    if (body.is_active !== undefined) {
      params.push(body.is_active);
      updates.push(`is_active = $${params.length}`);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    const result = await queryOne<{ updated_count: string }>(
      `WITH updated AS (
         UPDATE users
         SET ${updates.join(', ')}
         WHERE id = ANY($1::uuid[])
         RETURNING id
       )
       SELECT COUNT(*)::text AS updated_count FROM updated`,
      params,
    );

    await writeAdminAudit(
      actor,
      'users-bulk-update',
      'user',
      body.ids,
      body.note,
      {
        plan: body.plan ?? null,
        is_active: body.is_active ?? null,
      },
    );

    res.json({ updated_count: Number(result?.updated_count ?? 0) });
  }),
);

router.get(
  '/scanner/observability',
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'signals:read')) return res.status(403).json({ error: 'Forbidden' });

    const limitRaw = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 100;
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';

    const [lastCycle, recent, runtime] = await Promise.all([
      getCache('scanner:last-cycle'),
      getCache('scanner:recent-decisions'),
      loadRuntimeWorkerStatuses(),
    ]);

    const decisionRows = Array.isArray(recent) ? recent as Array<Record<string, unknown>> : [];
    const filtered = symbol
      ? decisionRows.filter(item => String(item.symbol ?? '').toUpperCase() === symbol)
      : decisionRows;

    res.json({
      lastCycle: lastCycle ?? null,
      decisions: filtered.slice(0, limit),
      runtime,
    });
  }),
);

router.get(
  '/tasks',
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:read')) return res.status(403).json({ error: 'Forbidden' });

    const [pendingEmails, failedEmails, pendingTrades, messagePipelineSummary] = await Promise.all([
      query<{
        id: string;
        user_id: string | null;
        user_name: string | null;
        email: string;
        subject: string;
        status: string;
        attempts: number;
        priority: number;
        claimed_by: string | null;
        claimed_at: string | null;
        created_at: string;
      }>(
        `SELECT
           e.id::text,
           e.user_id::text,
           u.name AS user_name,
           e.email,
           e.subject,
           e.status::text,
           e.attempts,
           e.priority,
           e.locked_by AS claimed_by,
           e.locked_at AS claimed_at,
           e.created_at
         FROM email_queue e
         LEFT JOIN users u ON u.id = e.user_id
         WHERE e.status IN ('pending', 'sending')
         ORDER BY e.priority ASC, e.created_at ASC
         LIMIT 120`,
      ),
      query<{
        id: string;
        user_id: string | null;
        user_name: string | null;
        email: string;
        subject: string;
        status: string;
        attempts: number;
        priority: number;
        error: string | null;
        error_category: string;
        sla_priority: string;
        claimed_by: string | null;
        claimed_at: string | null;
        created_at: string;
      }>(
        `SELECT
           e.id::text,
           e.user_id::text,
           u.name AS user_name,
           e.email,
           e.subject,
           e.status::text,
           e.attempts,
           e.priority,
           e.error,
           CASE
             WHEN e.error ILIKE '%timeout%' THEN 'timeout'
             WHEN e.error ILIKE '%rate%' THEN 'rate_limit'
             WHEN e.error ILIKE '%invalid%' OR e.error ILIKE '%address%' THEN 'invalid_address'
             WHEN e.error IS NULL OR e.error = '' THEN 'unknown'
             ELSE 'provider'
           END AS error_category,
           CASE
             WHEN e.attempts >= e.max_attempts THEN 'P0'
             WHEN e.created_at <= now() - interval '2 hour' THEN 'P1'
             ELSE 'P2'
           END AS sla_priority,
           e.locked_by AS claimed_by,
           e.locked_at AS claimed_at,
           e.created_at
         FROM email_queue e
         LEFT JOIN users u ON u.id = e.user_id
         WHERE e.status = 'failed'
         ORDER BY e.created_at DESC
         LIMIT 120`,
      ),
      query<{
        id: string;
        user_id: string;
        user_email: string | null;
        user_name: string | null;
        symbol: string;
        action: string;
        suggested_amount: string;
        sla_priority: string;
        claimed_by: string | null;
        claimed_at: string | null;
        expires_at: string;
        created_at: string;
      }>(
        `SELECT
           t.id::text,
           t.user_id::text,
           u.email AS user_email,
           u.name AS user_name,
           t.symbol,
           t.action::text AS action,
           t.suggested_amount::text,
           CASE
             WHEN t.expires_at <= now() THEN 'P0'
             WHEN t.expires_at <= now() + interval '2 hour' THEN 'P1'
             ELSE 'P2'
           END AS sla_priority,
           t.extra->>'claimed_by' AS claimed_by,
           t.extra->>'claimed_at' AS claimed_at,
           t.expires_at,
           t.created_at
         FROM trade_log t
         LEFT JOIN users u ON u.id = t.user_id
         WHERE t.status = 'pending'
         ORDER BY t.expires_at ASC, t.created_at DESC
         LIMIT 120`,
      ),
      loadMessagePipelineSummary(),
    ]);

    res.json({
      summary: {
        pending_emails: String(pendingEmails.length),
        failed_emails: String(failedEmails.length),
        pending_trades: String(pendingTrades.length),
        pending_outbox: String(messagePipelineSummary?.outbox_pending ?? '0'),
        processing_outbox: String(messagePipelineSummary?.outbox_processing ?? '0'),
        failed_outbox: String(messagePipelineSummary?.outbox_failed ?? '0'),
        stale_outbox: String(messagePipelineSummary?.outbox_stale_locks ?? '0'),
        pending_receipts: String(messagePipelineSummary?.receipt_pending_ack ?? '0'),
        overdue_receipts: String(messagePipelineSummary?.receipt_overdue_ack ?? '0'),
        acknowledged_receipts_24h: String(messagePipelineSummary?.receipt_acknowledged_24h ?? '0'),
        follow_up_receipts_pending: String(messagePipelineSummary?.receipt_manual_follow_up_pending ?? '0'),
        follow_up_receipts_claimed: String(messagePipelineSummary?.receipt_manual_follow_up_claimed ?? '0'),
      },
      pendingEmails,
      failedEmails,
      pendingTrades,
    });
  }),
);

router.get(
  '/tasks/receipts',
  validate(receiptTaskQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:read')) return res.status(403).json({ error: 'Forbidden' });

    const { status, sourceSystem, messageType, userQuery, followUpStatus, limit } = req.query as unknown as z.infer<typeof receiptTaskQuerySchema>;
    const params: unknown[] = [];
    const filters: string[] = [];

    if (status === 'pending') {
      filters.push(`mr.ack_required = true`);
      filters.push(`mr.acknowledged_at IS NULL`);
    } else if (status === 'overdue') {
      filters.push(`mr.ack_required = true`);
      filters.push(`mr.acknowledged_at IS NULL`);
      filters.push(`mr.ack_deadline_at IS NOT NULL`);
      filters.push(`mr.ack_deadline_at < now()`);
    } else if (status === 'acknowledged') {
      filters.push(`mr.acknowledged_at IS NOT NULL`);
    }

    if (sourceSystem) {
      params.push(sourceSystem);
      filters.push(`mr.source_system = $${params.length}`);
    }

    if (messageType) {
      params.push(messageType);
      filters.push(`mr.message_type = $${params.length}`);
    }

    if (userQuery) {
      params.push(`%${userQuery}%`);
      filters.push(`(COALESCE(u.email, '') ILIKE $${params.length} OR COALESCE(u.name, '') ILIKE $${params.length})`);
    }

    if (followUpStatus !== 'all') {
      params.push(followUpStatus);
      filters.push(`mr.manual_follow_up_status = $${params.length}::receipt_follow_up_status`);
    }

    const whereClause = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';

    const itemParams = [...params, limit + 1];
    const [summary, itemRows] = await Promise.all([
      loadMessagePipelineSummary(),
      query<{
      id: string;
      notification_id: string | null;
      user_id: string;
      user_email: string | null;
      user_name: string | null;
      source_system: string;
      message_type: string;
      channels: string[] | null;
      ack_required: boolean;
      ack_deadline_at: string | null;
      opened_at: string | null;
      acknowledged_at: string | null;
      last_delivery_channel: string | null;
      last_delivery_status: string;
      last_delivery_error: string | null;
      escalation_level: number;
      signal_id: string | null;
      trade_id: string | null;
      ack_status: 'pending' | 'overdue' | 'acknowledged';
      manual_follow_up_status: 'none' | 'pending' | 'claimed' | 'resolved';
      manual_follow_up_assignee: string | null;
      manual_follow_up_claimed_at: string | null;
      manual_follow_up_note: string | null;
      manual_follow_up_updated_at: string | null;
      created_at: string;
    }>(
      `SELECT
         mr.id::text,
         mr.notification_id::text,
         mr.user_id::text,
         u.email AS user_email,
         u.name AS user_name,
         mr.source_system,
         mr.message_type,
         mr.channels,
         mr.ack_required,
         mr.ack_deadline_at,
         mr.opened_at,
         mr.acknowledged_at,
         mr.last_delivery_channel,
         mr.last_delivery_status,
         mr.last_delivery_error,
         mr.escalation_level,
         mr.signal_id::text,
         mr.trade_id::text,
         mr.manual_follow_up_status::text,
         mr.manual_follow_up_assignee,
         mr.manual_follow_up_claimed_at,
         mr.manual_follow_up_note,
         mr.manual_follow_up_updated_at,
         CASE
           WHEN mr.acknowledged_at IS NOT NULL THEN 'acknowledged'
           WHEN mr.ack_required = true AND mr.ack_deadline_at IS NOT NULL AND mr.ack_deadline_at < now() THEN 'overdue'
           ELSE 'pending'
         END AS ack_status,
         mr.created_at
       FROM message_receipts mr
       LEFT JOIN users u ON u.id = mr.user_id
       ${whereClause}
       ORDER BY
         CASE
           WHEN mr.manual_follow_up_status = 'claimed'::receipt_follow_up_status THEN 0
           WHEN mr.acknowledged_at IS NOT NULL THEN 3
           WHEN mr.ack_required = true AND mr.ack_deadline_at IS NOT NULL AND mr.ack_deadline_at < now() THEN 1
           WHEN mr.manual_follow_up_status = 'pending'::receipt_follow_up_status THEN 2
           ELSE 4
         END ASC,
         COALESCE(mr.ack_deadline_at, mr.created_at) ASC,
         mr.id DESC
       LIMIT $${itemParams.length}`,
        itemParams,
      ),
    ]);

    const limitedItems = buildOverfetchListResult(itemRows, limit);

    res.json({
      summary: {
        pending: String(summary?.receipt_pending_ack ?? '0'),
        overdue: String(summary?.receipt_overdue_ack ?? '0'),
        acknowledged_24h: String(summary?.receipt_acknowledged_24h ?? '0'),
        follow_up_pending: String(summary?.receipt_manual_follow_up_pending ?? '0'),
        follow_up_claimed: String(summary?.receipt_manual_follow_up_claimed ?? '0'),
      },
      filters: {
        status,
        sourceSystem,
        messageType,
        userQuery,
        followUpStatus,
        limit,
      },
      total: limitedItems.total,
      hasMore: limitedItems.hasMore,
      items: limitedItems.items.map(item => ({
        id: item.id,
        notification_id: item.notification_id,
        user_id: item.user_id,
        user_email: item.user_email,
        user_name: item.user_name,
        source_system: item.source_system,
        message_type: item.message_type,
        channels: Array.isArray(item.channels) ? item.channels : [],
        ack_required: Boolean(item.ack_required),
        ack_deadline_at: item.ack_deadline_at,
        opened_at: item.opened_at,
        acknowledged_at: item.acknowledged_at,
        last_delivery_channel: item.last_delivery_channel,
        last_delivery_status: item.last_delivery_status,
        last_delivery_error: item.last_delivery_error,
        escalation_level: Number(item.escalation_level ?? 0),
        signal_id: item.signal_id,
        trade_id: item.trade_id,
        ack_status: item.ack_status,
        manual_follow_up_status: item.manual_follow_up_status ?? 'none',
        manual_follow_up_assignee: item.manual_follow_up_assignee,
        manual_follow_up_claimed_at: item.manual_follow_up_claimed_at,
        manual_follow_up_note: item.manual_follow_up_note,
        manual_follow_up_updated_at: item.manual_follow_up_updated_at,
        created_at: item.created_at,
      })),
    });
  }),
);

router.post(
  '/tasks/receipts/ack',
  validate(taskRetrySchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskRetrySchema>;
    const rows = await query<{ id: string; notification_id: string | null }>(
      `UPDATE message_receipts
       SET opened_at = COALESCE(opened_at, now()),
           acknowledged_at = COALESCE(acknowledged_at, now()),
           manual_follow_up_status = CASE
             WHEN manual_follow_up_status <> 'none'::receipt_follow_up_status THEN 'resolved'::receipt_follow_up_status
             ELSE manual_follow_up_status
           END,
           manual_follow_up_updated_at = CASE
             WHEN manual_follow_up_status <> 'none'::receipt_follow_up_status THEN now()
             ELSE manual_follow_up_updated_at
           END,
           updated_at = now()
       WHERE id = ANY($1::bigint[])
         AND ack_required = true
         AND acknowledged_at IS NULL
       RETURNING id::text, notification_id::text`,
      [body.ids],
    );

    const notificationIds = rows.map(row => row.notification_id).filter((value): value is string => Boolean(value));
    if (notificationIds.length > 0) {
      await query(
        `UPDATE notifications SET is_read = true WHERE id = ANY($1::uuid[])`,
        [notificationIds],
      );
    }

    await writeAdminAudit(actor, 'receipts-ack', 'message_receipts', rows.map(row => row.id), body.note);
    res.json({ ok: true, count: rows.length });
  }),
);

router.post(
  '/tasks/receipts/escalate',
  validate(taskRetrySchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskRetrySchema>;
    const rows = await query<ReceiptEscalationRow>(
      `UPDATE message_receipts
       SET escalation_level = escalation_level + 1,
           last_escalated_at = now(),
           manual_follow_up_status = CASE
             WHEN manual_follow_up_status IN ('claimed'::receipt_follow_up_status, 'resolved'::receipt_follow_up_status) THEN manual_follow_up_status
             ELSE 'pending'::receipt_follow_up_status
           END,
           manual_follow_up_updated_at = CASE
             WHEN manual_follow_up_status IN ('none'::receipt_follow_up_status, 'pending'::receipt_follow_up_status) THEN now()
             ELSE manual_follow_up_updated_at
           END,
           last_delivery_status = 'escalated',
           last_delivery_channel = 'email',
           updated_at = now()
       WHERE id = ANY($1::bigint[])
         AND ack_required = true
         AND acknowledged_at IS NULL
       RETURNING id, notification_id::text, user_id::text, trade_id::text, source_system, escalation_level`,
      [body.ids],
    );

    const escalation = await queueReceiptEscalations(rows);

    await writeAdminAudit(
      actor,
      'receipts-escalate',
      'message_receipts',
      rows.map(row => String(row.id)),
      body.note,
      {
        queued: escalation.queuedIds.length,
        missing_email: escalation.missingEmailIds.length,
      },
    );

    res.json({
      ok: true,
      count: rows.length,
      queued: escalation.queuedIds.length,
      missing_email: escalation.missingEmailIds.length,
    });
  }),
);

router.post(
  '/tasks/receipts/claim',
  validate(taskClaimSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskClaimSchema>;
    const ids = body.ids.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0);
    if (ids.length === 0) return res.status(400).json({ error: 'No valid ids' });

    const rows = await query<{ id: string }>(
      body.action === 'claim'
        ? `UPDATE message_receipts
           SET manual_follow_up_status = 'claimed'::receipt_follow_up_status,
               manual_follow_up_assignee = $2,
               manual_follow_up_claimed_at = COALESCE(manual_follow_up_claimed_at, now()),
               manual_follow_up_updated_at = now(),
               updated_at = now()
           WHERE id = ANY($1::bigint[])
             AND ack_required = true
             AND acknowledged_at IS NULL
           RETURNING id::text`
        : `UPDATE message_receipts
           SET manual_follow_up_status = CASE
                 WHEN acknowledged_at IS NOT NULL THEN 'resolved'::receipt_follow_up_status
                 WHEN manual_follow_up_status = 'none'::receipt_follow_up_status THEN 'none'::receipt_follow_up_status
                 ELSE 'pending'::receipt_follow_up_status
               END,
               manual_follow_up_assignee = NULL,
               manual_follow_up_claimed_at = NULL,
               manual_follow_up_updated_at = now(),
               updated_at = now()
           WHERE id = ANY($1::bigint[])
           RETURNING id::text`,
      body.action === 'claim' ? [ids, actor.email] : [ids],
    );

    await writeAdminAudit(actor, `receipts-${body.action}`, 'message_receipts', rows.map(row => row.id), body.note);
    res.json({ ok: true, count: rows.length });
  }),
);

router.post(
  '/tasks/receipts/follow-up',
  validate(receiptFollowUpUpdateSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof receiptFollowUpUpdateSchema>;
    const noteProvided = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'note');
    const nextNote = typeof body.note === 'string' ? body.note.trim() : undefined;
    const rows = await query<{ id: string; manual_follow_up_status: string }>(
      `UPDATE message_receipts
       SET manual_follow_up_status = CASE
             WHEN $2::boolean = true THEN 'resolved'::receipt_follow_up_status
             WHEN acknowledged_at IS NULL AND manual_follow_up_status = 'none'::receipt_follow_up_status THEN 'pending'::receipt_follow_up_status
             ELSE manual_follow_up_status
           END,
           manual_follow_up_assignee = CASE
             WHEN $2::boolean = true THEN COALESCE(manual_follow_up_assignee, $3)
             ELSE manual_follow_up_assignee
           END,
           manual_follow_up_claimed_at = CASE
             WHEN $2::boolean = true THEN COALESCE(manual_follow_up_claimed_at, now())
             ELSE manual_follow_up_claimed_at
           END,
           manual_follow_up_note = CASE
             WHEN $4::boolean = true THEN $5
             ELSE manual_follow_up_note
           END,
           manual_follow_up_updated_at = now(),
           updated_at = now()
       WHERE id = $1
       RETURNING id::text, manual_follow_up_status::text`,
      [body.id, body.resolved, actor.email, noteProvided, nextNote && nextNote.length > 0 ? nextNote : null],
    );

    await writeAdminAudit(actor, 'receipts-follow-up', 'message_receipts', rows.map(row => row.id), nextNote ?? null, {
      resolved: body.resolved,
      note_updated: noteProvided,
      manual_follow_up_status: rows[0]?.manual_follow_up_status ?? null,
    });

    res.json({
      ok: true,
      count: rows.length,
      item: rows[0]
        ? {
            id: rows[0].id,
            manual_follow_up_status: rows[0].manual_follow_up_status,
          }
        : null,
    });
  }),
);

router.get(
  '/tasks/outbox',
  validate(outboxTaskQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:read')) return res.status(403).json({ error: 'Forbidden' });

    const { status, sourceSystem, errorQuery, staleOnly, limit } = req.query as unknown as z.infer<typeof outboxTaskQuerySchema>;
    const params: unknown[] = [];
    const filters: string[] = [];

    if (status === 'all') {
      filters.push(`mo.status IN ('pending', 'processing', 'failed')`);
    } else {
      params.push(status);
      filters.push(`mo.status = $${params.length}::message_outbox_status`);
    }

    if (sourceSystem) {
      params.push(sourceSystem);
      filters.push(`mo.source_system = $${params.length}`);
    }

    if (errorQuery) {
      params.push(`%${errorQuery}%`);
      filters.push(`COALESCE(mo.last_error, '') ILIKE $${params.length}`);
    }

    if (staleOnly) {
      filters.push(`mo.status = 'processing'`);
      filters.push(`mo.locked_at < now() - interval '5 minutes'`);
    }

    const whereClause = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';

    const itemParams = [...params, limit + 1];
    const [summary, itemRows] = await Promise.all([
      loadMessagePipelineSummary(),
      query<{
      id: string;
      source_system: string;
      user_email: string | null;
      status: string;
      channels: string[] | null;
      attempts: number;
      locked_by: string | null;
      locked_at: string | null;
      last_error: string | null;
      error_category: string;
      signal_id: string | null;
      trade_id: string | null;
      is_stale_lock: boolean;
      created_at: string;
      processed_at: string | null;
    }>(
      `SELECT
         mo.id::text,
         mo.source_system,
         u.email AS user_email,
         mo.status::text,
         mo.channels,
         mo.attempts,
         mo.locked_by,
         mo.locked_at,
         mo.last_error,
         CASE
           WHEN mo.last_error ILIKE '%timeout%' THEN 'timeout'
           WHEN mo.last_error ILIKE '%push%' THEN 'push'
           WHEN mo.last_error ILIKE '%email%' THEN 'email'
           WHEN mo.last_error ILIKE '%lock%' THEN 'lock'
           WHEN mo.last_error IS NULL OR mo.last_error = '' THEN 'none'
           ELSE 'other'
         END AS error_category,
         mo.signal_id::text,
         mo.trade_id::text,
         CASE
           WHEN mo.status = 'processing' AND mo.locked_at < now() - interval '5 minutes' THEN true
           ELSE false
         END AS is_stale_lock,
         mo.created_at,
         mo.processed_at
       FROM message_outbox mo
       LEFT JOIN users u ON u.id = mo.user_id
       ${whereClause}
       ORDER BY
         CASE mo.status
           WHEN 'failed' THEN 1
           WHEN 'processing' THEN 2
           WHEN 'pending' THEN 3
           ELSE 4
         END ASC,
         COALESCE(mo.locked_at, mo.created_at) DESC,
         mo.id DESC
       LIMIT $${itemParams.length}`,
        itemParams,
      ),
    ]);

    const limitedItems = buildOverfetchListResult(itemRows, limit);

    res.json({
      summary: {
        pending: String(summary?.outbox_pending ?? '0'),
        processing: String(summary?.outbox_processing ?? '0'),
        failed: String(summary?.outbox_failed ?? '0'),
        stale: String(summary?.outbox_stale_locks ?? '0'),
      },
      filters: {
        status,
        sourceSystem,
        errorQuery,
        staleOnly,
        limit,
      },
      total: limitedItems.total,
      hasMore: limitedItems.hasMore,
      items: limitedItems.items.map(item => ({
        id: item.id,
        source_system: item.source_system,
        user_email: item.user_email,
        status: item.status,
        channels: Array.isArray(item.channels) ? item.channels : [],
        attempts: Number(item.attempts ?? 0),
        locked_by: item.locked_by,
        locked_at: item.locked_at,
        last_error: item.last_error,
        error_category: item.error_category,
        signal_id: item.signal_id,
        trade_id: item.trade_id,
        is_stale_lock: Boolean(item.is_stale_lock),
        created_at: item.created_at,
        processed_at: item.processed_at,
      })),
    });
  }),
);

router.post(
  '/tasks/emails/claim',
  validate(taskClaimSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskClaimSchema>;
    const ids = body.ids.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0);
    if (ids.length === 0) return res.status(400).json({ error: 'No valid ids' });

    if (body.action === 'claim') {
      await query(
        `UPDATE email_queue
         SET locked_by = $2, locked_at = now()
         WHERE id = ANY($1::bigint[])`,
        [ids, actor.email],
      );
    } else {
      await query(
        `UPDATE email_queue
         SET locked_by = NULL, locked_at = NULL
         WHERE id = ANY($1::bigint[])`,
        [ids],
      );
    }

    await writeAdminAudit(actor, `emails-${body.action}`, 'email_queue', ids.map(String), body.note);
    res.json({ ok: true, count: ids.length });
  }),
);

router.post(
  '/tasks/trades/claim',
  validate(taskClaimSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskClaimSchema>;
    const ids = body.ids.map(String).filter(Boolean);
    if (ids.length === 0) return res.status(400).json({ error: 'No valid ids' });

    if (body.action === 'claim') {
      await query(
        `UPDATE trade_log
         SET extra = COALESCE(extra, '{}'::jsonb)
           || jsonb_build_object('claimed_by', $2, 'claimed_at', now()::text)
         WHERE id = ANY($1::uuid[])`,
        [ids, actor.email],
      );
    } else {
      await query(
        `UPDATE trade_log
         SET extra = COALESCE(extra, '{}'::jsonb) - 'claimed_by' - 'claimed_at'
         WHERE id = ANY($1::uuid[])`,
        [ids],
      );
    }

    await writeAdminAudit(actor, `trades-${body.action}`, 'trade_log', ids, body.note);
    res.json({ ok: true, count: ids.length });
  }),
);

router.post(
  '/tasks/emails/retry',
  validate(taskRetrySchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskRetrySchema>;
    await query(
      `UPDATE email_queue
       SET status = 'pending', locked_by = NULL, locked_at = NULL, error = NULL
       WHERE id = ANY($1::bigint[])`,
      [body.ids],
    );

    await writeAdminAudit(actor, 'emails-retry', 'email_queue', body.ids.map(String), body.note);
    res.json({ ok: true, count: body.ids.length });
  }),
);

router.post(
  '/tasks/outbox/retry',
  validate(taskRetrySchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskRetrySchema>;
    const rows = await query<{ id: string }>(
      `UPDATE message_outbox
       SET status = 'pending',
           attempts = 0,
           locked_by = NULL,
           locked_at = NULL,
           last_error = NULL,
           processed_at = NULL
       WHERE id = ANY($1::bigint[])
         AND status = 'failed'
       RETURNING id::text`,
      [body.ids],
    );

    await writeAdminAudit(actor, 'outbox-retry', 'message_outbox', rows.map(row => row.id), body.note);
    res.json({ ok: true, count: rows.length });
  }),
);

router.post(
  '/tasks/outbox/release-stale',
  validate(taskRetrySchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskRetrySchema>;
    const rows = await query<{ id: string }>(
      `UPDATE message_outbox
       SET status = 'pending',
           locked_by = NULL,
           locked_at = NULL
       WHERE id = ANY($1::bigint[])
         AND status = 'processing'
         AND locked_at < now() - interval '5 minutes'
       RETURNING id::text`,
      [body.ids],
    );

    await writeAdminAudit(actor, 'outbox-release-stale', 'message_outbox', rows.map(row => row.id), body.note);
    res.json({ ok: true, count: rows.length });
  }),
);

router.post(
  '/tasks/trades/expire',
  validate(taskExpireSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'tasks:write')) return res.status(403).json({ error: 'Forbidden' });

    const body = req.body as z.infer<typeof taskExpireSchema>;
    await query(
      `UPDATE trade_log
       SET status = 'expired'
       WHERE id = ANY($1::uuid[]) AND status = 'pending'`,
      [body.ids],
    );

    await writeAdminAudit(actor, 'trades-expire', 'trade_log', body.ids, body.note);
    res.json({ ok: true, count: body.ids.length });
  }),
);

router.get(
  '/operators',
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'operators:read')) return res.status(403).json({ error: 'Forbidden' });

    const emails = Array.from(adminEmails);
    if (emails.length === 0) {
      return res.json({ items: [] });
    }

    const items = await query<{
      id: string;
      email: string;
      name: string | null;
      last_login_at: string | null;
      admin_role: string | null;
    }>(
      `SELECT
         id::text,
         email,
         name,
         last_login_at,
         extra->>'admin_role' AS admin_role
       FROM users
       WHERE lower(email) = ANY($1::text[])
       ORDER BY created_at ASC`,
      [emails],
    );

    res.json({
      items: items.map(item => {
        const role = resolveAdminRole(item.admin_role);
        return {
          id: item.id,
          email: item.email,
          name: item.name,
          last_login_at: item.last_login_at,
          role,
          scopes: ROLE_SCOPES[role],
        };
      }),
    });
  }),
);

router.put(
  '/operators/:id',
  validate(updateOperatorRoleSchema),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'operators:write')) return res.status(403).json({ error: 'Forbidden' });

    const { id } = req.params;
    const body = req.body as z.infer<typeof updateOperatorRoleSchema>;
    const user = await queryOne<{ id: string; email: string; role: string }>(
      `UPDATE users
       SET extra = COALESCE(extra, '{}'::jsonb) || jsonb_build_object('admin_role', $2)
       WHERE id = $1
       RETURNING id::text, email, COALESCE(extra->>'admin_role', 'super_admin') AS role`,
      [id, body.role],
    );

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    await writeAdminAudit(actor, 'operator-role-update', 'user', [id], null, { role: body.role });
    res.json({ user: { id: user.id, role: resolveAdminRole(user.role) } });
  }),
);

router.get(
  '/audit',
  validate(auditQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'audit:read')) return res.status(403).json({ error: 'Forbidden' });

    const {
      action,
      targetType,
      actorQuery,
      targetIdQuery,
      noteQuery,
      limit,
    } = req.query as unknown as z.infer<typeof auditQuerySchema>;

    const params: unknown[] = [];
    const filters: string[] = [`event = 'admin_action'`];

    if (action) {
      params.push(action);
      filters.push(`payload->>'action' = $${params.length}`);
    }

    if (targetType) {
      params.push(targetType);
      filters.push(`payload->>'target_type' = $${params.length}`);
    }

    if (actorQuery) {
      params.push(`%${actorQuery}%`);
      filters.push(`(
        COALESCE(payload->>'actor_email', '') ILIKE $${params.length}
        OR COALESCE(payload->>'actor_role', '') ILIKE $${params.length}
      )`);
    }

    if (targetIdQuery) {
      params.push(targetIdQuery);
      filters.push(`EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(COALESCE(payload->'target_ids', '[]'::jsonb)) AS target_id(value)
        WHERE target_id.value ILIKE '%' || $${params.length} || '%'
      )`);
    }

    if (noteQuery) {
      params.push(`%${noteQuery}%`);
      filters.push(`COALESCE(payload->>'note', '') ILIKE $${params.length}`);
    }

    const whereClause = `WHERE ${filters.join(' AND ')}`;

    const totalRow = await queryOne<{ total: string }>(
      `SELECT COUNT(*)::text AS total
       FROM user_events
       ${whereClause}`,
      params,
    );

    const items = await query<{
      id: string;
      user_id: string;
      created_at: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT id::text, user_id::text, created_at, payload
       FROM user_events
       ${whereClause}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1}`,
      [...params, limit],
    );

    res.json({
      total: Number(totalRow?.total ?? '0'),
      filters: {
        action,
        targetType,
        actorQuery,
        targetIdQuery,
        noteQuery,
        limit,
      },
      items,
    });
  }),
);

type AcceptanceCheckStatus = 'pass' | 'warn' | 'fail';
type AcceptanceCheck = {
  key: string;
  title: string;
  status: AcceptanceCheckStatus;
  detail: string;
  blocking: boolean;
};

function formatRuntimeWorkerDetail(worker: RuntimeWorkerStatus): string {
  if (worker.health === 'missing') {
    return '尚未收到 heartbeat';
  }

  const ageText = worker.ageMs === null
    ? '無資料'
    : worker.ageMs < 1000
      ? `${worker.ageMs} ms`
      : worker.ageMs < 60_000
        ? `${(worker.ageMs / 1000).toFixed(1)} 秒`
        : `${(worker.ageMs / 60_000).toFixed(1)} 分鐘`;

  return [
    `狀態=${worker.state ?? 'unknown'}`,
    `最近心跳=${ageText} 前`,
    `連續錯誤=${worker.consecutiveErrors}`,
    worker.lastError ? `錯誤=${worker.lastError}` : null,
  ].filter(Boolean).join('，');
}

function buildRuntimeWorkerCheck(
  key: string,
  title: string,
  worker: RuntimeWorkerStatus,
  blocking: boolean,
): AcceptanceCheck {
  const status: AcceptanceCheckStatus = worker.health === 'healthy'
    ? 'pass'
    : worker.health === 'stale'
      ? 'warn'
      : blocking
        ? 'fail'
        : 'warn';

  return {
    key,
    title,
    status,
    detail: formatRuntimeWorkerDetail(worker),
    blocking,
  };
}

function buildAcceptanceMarkdown(payload: {
  generatedAt: string;
  overall: AcceptanceCheckStatus;
  launchBlocked: boolean;
  blockers: AcceptanceCheck[];
  checks: AcceptanceCheck[];
  metrics: {
    pendingEmails: number;
    failedEmails: number;
    pendingTrades: number;
    rankingAgeHours: number | null;
    signalAgeHours: number | null;
    anomalies24h: number;
  };
}): string {
  const statusText = (status: AcceptanceCheckStatus) => {
    if (status === 'pass') return '通過';
    if (status === 'warn') return '注意';
    return '失敗';
  };

  const blockerLines = payload.blockers.length > 0
    ? payload.blockers.map(item => `- [${statusText(item.status)}] ${item.title}: ${item.detail}`).join('\n')
    : '- 無';
  const checkLines = payload.checks
    .map(item => `- [${statusText(item.status)}] ${item.title}${item.blocking ? '（阻塞）' : ''}: ${item.detail}`)
    .join('\n');

  return [
    '# 管理端上線驗收報告',
    '',
    `- 生成時間: ${payload.generatedAt}`,
    `- 整體狀態: ${statusText(payload.overall)}`,
    `- 是否阻塞上線: ${payload.launchBlocked ? '是' : '否'}`,
    '',
    '## 指標摘要',
    `- 待發郵件: ${payload.metrics.pendingEmails}`,
    `- 失敗郵件: ${payload.metrics.failedEmails}`,
    `- 待確認交易: ${payload.metrics.pendingTrades}`,
    `- 策略排名延遲小時: ${payload.metrics.rankingAgeHours === null ? '無資料' : payload.metrics.rankingAgeHours.toFixed(2)}`,
    `- 訊號統計延遲小時: ${payload.metrics.signalAgeHours === null ? '無資料' : payload.metrics.signalAgeHours.toFixed(2)}`,
    `- 24 小時 OHLCV 異常數: ${payload.metrics.anomalies24h}`,
    '',
    '## 阻塞項目',
    blockerLines,
    '',
    '## 全部檢查項目',
    checkLines,
    '',
  ].join('\n');
}

async function buildAcceptanceStatus() {
  const [scannerCycle, runtimeWorkers, backlog, rankingFreshness, signalFreshness, anomalies24h] = await Promise.all([
    getCache('scanner:last-cycle'),
    loadRuntimeWorkerStatuses(),
    loadBacklogSummary(),
    queryOne<{ latest_ranking_at: string | null }>(
      `SELECT MAX(computed_at)::text AS latest_ranking_at FROM strategy_rankings`,
    ).catch((error: unknown) => {
      if (isMissingStrategyRankingsRelation(error)) {
        return { latest_ranking_at: null };
      }

      throw error;
    }),
    queryOne<{ latest_signal_at: string | null }>(
      `SELECT MAX(created_at)::text AS latest_signal_at FROM signal_stats`,
    ).catch((error: unknown) => {
      if (isMissingSignalStatsRelation(error)) {
        return { latest_signal_at: null };
      }

      throw error;
    }),
    queryOne<{ anomalies_24h: string }>(
      `SELECT COUNT(*)::text AS anomalies_24h
       FROM ohlcv_anomalies
       WHERE created_at >= now() - interval '24 hour'`,
    ),
  ]);

  const now = Date.now();
  const rankingAt = rankingFreshness?.latest_ranking_at ? new Date(rankingFreshness.latest_ranking_at).getTime() : 0;
  const signalAt = signalFreshness?.latest_signal_at ? new Date(signalFreshness.latest_signal_at).getTime() : 0;
  const rankingAgeHours = rankingAt > 0 ? (now - rankingAt) / (1000 * 60 * 60) : null;
  const signalAgeHours = signalAt > 0 ? (now - signalAt) / (1000 * 60 * 60) : null;

  const checks: AcceptanceCheck[] = [
    {
      key: 'scanner_cycle',
      title: '掃描週期心跳',
      status: scannerCycle ? 'pass' : 'fail',
      detail: scannerCycle ? '已存在最近一次掃描週期快取' : '尚未產生掃描週期快取',
      blocking: true,
    },
    buildRuntimeWorkerCheck(
      'message_worker',
      '訊息分發 worker 心跳',
      runtimeWorkers.message_worker,
      config.MESSAGE_OUTBOX_MODE === 'active',
    ),
    buildRuntimeWorkerCheck(
      'email_worker',
      '郵件發送 worker 心跳',
      runtimeWorkers.email_worker,
      true,
    ),
    buildRuntimeWorkerCheck(
      'retention_worker',
      '資料保留 worker 心跳',
      runtimeWorkers.retention_worker,
      false,
    ),
    buildRuntimeWorkerCheck(
      'receipt_escalation_worker',
      '回執升級 worker 心跳',
      runtimeWorkers.receipt_escalation_worker,
      false,
    ),
    {
      key: 'ranking_freshness',
      title: '策略排名新鮮度',
      status: rankingAgeHours !== null && rankingAgeHours <= 24 ? 'pass' : rankingAgeHours === null ? 'fail' : 'warn',
      detail: rankingAgeHours === null
        ? '找不到策略排名資料'
        : `最近一次排名計算於 ${rankingAgeHours.toFixed(2)} 小時前`,
      blocking: true,
    },
    {
      key: 'signal_freshness',
      title: '訊號統計新鮮度',
      status: signalAgeHours !== null && signalAgeHours <= 24 ? 'pass' : 'warn',
      detail: signalAgeHours === null
        ? '找不到訊號統計資料'
        : `最近一次訊號統計生成於 ${signalAgeHours.toFixed(2)} 小時前`,
      blocking: false,
    },
    {
      key: 'email_backlog',
      title: '郵件佇列積壓',
      status: Number(backlog?.failed_emails ?? 0) > 200 ? 'warn' : 'pass',
      detail: `待發=${Number(backlog?.pending_emails ?? 0)}，失敗=${Number(backlog?.failed_emails ?? 0)}`,
      blocking: false,
    },
    {
      key: 'trade_backlog',
      title: '待確認交易',
      status: Number(backlog?.pending_trades ?? 0) > 500 ? 'warn' : 'pass',
      detail: `待確認交易=${Number(backlog?.pending_trades ?? 0)}`,
      blocking: false,
    },
    {
      key: 'ohlcv_anomalies',
      title: 'OHLCV 異常（24h）',
      status: Number(anomalies24h?.anomalies_24h ?? 0) > 1000 ? 'warn' : 'pass',
      detail: `24 小時異常數=${Number(anomalies24h?.anomalies_24h ?? 0)}`,
      blocking: false,
    },
  ];

  const hasFail = checks.some(item => item.status === 'fail');
  const hasWarn = checks.some(item => item.status === 'warn');
  const overall: AcceptanceCheckStatus = hasFail ? 'fail' : hasWarn ? 'warn' : 'pass';
  const blockers = checks.filter(item => item.blocking && item.status !== 'pass');
  const launchBlocked = blockers.length > 0;

  const payload = {
    generatedAt: new Date().toISOString(),
    overall,
    launchBlocked,
    blockers,
    checks,
    metrics: {
      pendingEmails: Number(backlog?.pending_emails ?? 0),
      failedEmails: Number(backlog?.failed_emails ?? 0),
      pendingTrades: Number(backlog?.pending_trades ?? 0),
      rankingAgeHours,
      signalAgeHours,
      anomalies24h: Number(anomalies24h?.anomalies_24h ?? 0),
    },
  };

  return {
    ...payload,
    reportMarkdown: buildAcceptanceMarkdown(payload),
  };
}

router.get(
  '/acceptance/status',
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'audit:read')) return res.status(403).json({ error: 'Forbidden' });

    const status = await buildAcceptanceStatus();
    res.json({
      generatedAt: status.generatedAt,
      overall: status.overall,
      launchBlocked: status.launchBlocked,
      blockers: status.blockers,
      checks: status.checks,
      metrics: status.metrics,
    });
  }),
);

router.get(
  '/acceptance/report',
  asyncHandler(async (req, res) => {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const actor = await loadAdminActor(req.userId);
    if (!actor) return res.status(401).json({ error: 'Unauthorized' });
    if (!hasScope(actor, 'audit:read')) return res.status(403).json({ error: 'Forbidden' });

    const status = await buildAcceptanceStatus();
    const stamp = status.generatedAt.replace(/[:.]/g, '-');
    res.json({
      filename: `acceptance-report-${stamp}.md`,
      reportMarkdown: status.reportMarkdown,
      status: {
        generatedAt: status.generatedAt,
        overall: status.overall,
        launchBlocked: status.launchBlocked,
        blockers: status.blockers,
      },
    });
  }),
);

router.get(
  '/anomalies/ohlcv',
  asyncHandler(async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
    const daysRaw = Number(req.query.days ?? 30);
    const limitRaw = Number(req.query.limit ?? 100);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(Math.floor(daysRaw), 3650) : 30;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 100;

    const filters = [`created_at >= now() - ($1::int * interval '1 day')`];
    const params: unknown[] = [days];
    if (symbol) {
      params.push(symbol);
      filters.push(`symbol = $${params.length}`);
    }
    const whereClause = `WHERE ${filters.join(' AND ')}`;

    const [summary, items] = await Promise.all([
      query<{
        symbol: string | null;
        reason: string;
        issue_count: string;
        latest_at: string;
      }>(
        `SELECT
           symbol,
           reason,
           COUNT(*)::text AS issue_count,
           MAX(created_at)::text AS latest_at
         FROM ohlcv_anomalies
         ${whereClause}
         GROUP BY symbol, reason
         ORDER BY COUNT(*) DESC, MAX(created_at) DESC
         LIMIT 60`,
        params,
      ),
      query<{
        id: string;
        source: string;
        symbol: string | null;
        ts: string | null;
        line_no: string | null;
        reason: string;
        raw_line: string | null;
        created_at: string;
      }>(
        `SELECT
           id::text,
           source,
           symbol,
           ts::text,
           line_no::text,
           reason,
           raw_line,
           created_at::text
         FROM ohlcv_anomalies
         ${whereClause}
         ORDER BY created_at DESC
         LIMIT $${params.length + 1}`,
        [...params, limit],
      ),
    ]);

    res.json({
      summary: summary.map(item => ({
        symbol: item.symbol,
        reason: item.reason,
        issue_count: Number(item.issue_count),
        latest_at: item.latest_at,
      })),
      items,
    });
  }),
);

export default router;
