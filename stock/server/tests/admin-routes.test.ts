import express from 'express';
import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();
const mockQueryOne = vi.fn();
const mockTransaction = vi.fn();
const mockRunAndPersistBacktest = vi.fn();
const mockAnalyzeWithPreferredStrategy = vi.fn();
const mockGetCache = vi.fn();
const mockSetCache = vi.fn();
const mockDeliverPush = vi.fn();
const mockSubmitTradingAgentsAnalysisRequest = vi.fn();
const mockFindTradingAgentsAnalysisByRequestId = vi.fn();

vi.mock('../middleware/adminMiddleware.js', () => ({
  adminMiddleware: (req: any, _res: any, next: () => void) => {
    req.user = { id: 'admin-user' };
    req.userId = 'admin-user';
    next();
  },
}));

vi.mock('../db/pool.js', () => ({
  query: mockQuery,
  queryOne: mockQueryOne,
  transaction: async (fn: (client: { query: typeof mockQuery }) => Promise<unknown>) => {
    if (mockTransaction.getMockImplementation()) {
      return mockTransaction(fn);
    }
    return fn({ query: mockQuery });
  },
}));

vi.mock('../services/backtestRuns.js', () => ({
  runAndPersistBacktest: mockRunAndPersistBacktest,
}));

vi.mock('../services/liveStrategyEngine.js', () => ({
  analyzeWithPreferredStrategy: mockAnalyzeWithPreferredStrategy,
}));

vi.mock('../core/cache.js', () => ({
  getCache: mockGetCache,
  setCache: mockSetCache,
}));

vi.mock('../services/pushDeliveryService.js', () => ({
  deliverPush: mockDeliverPush,
}));

vi.mock('../services/tradingAgentsOrchestrator.js', () => ({
  submitTradingAgentsAnalysisRequest: mockSubmitTradingAgentsAnalysisRequest,
}));

vi.mock('../services/tradingAgentsRepository.js', () => ({
  findTradingAgentsAnalysisByRequestId: mockFindTradingAgentsAnalysisByRequestId,
}));

function createApp(router: express.Router) {
  const app = express();
  app.use(express.json());
  app.use('/admin-api', router);
  return app.listen(0);
}

async function requestJson(
  port: number,
  path: string,
  method: 'GET' | 'POST' = 'GET',
  body?: Record<string, unknown>,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          const contentType = String(res.headers['content-type'] ?? '');
          resolve({
            status: res.statusCode ?? 0,
            body: raw
              ? contentType.includes('application/json')
                ? JSON.parse(raw)
                : raw
              : null,
          });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

describe('admin routes', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQueryOne.mockReset();
    mockTransaction.mockReset();
    mockRunAndPersistBacktest.mockReset();
    mockAnalyzeWithPreferredStrategy.mockReset();
    mockGetCache.mockReset();
    mockSetCache.mockReset();
    mockDeliverPush.mockReset();
    mockSubmitTradingAgentsAnalysisRequest.mockReset();
    mockFindTradingAgentsAnalysisByRequestId.mockReset();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it('returns live decision details for a symbol review', async () => {
    mockQuery.mockResolvedValueOnce(
      Array.from({ length: 80 }, (_, index) => ({
        ts: new Date(Date.UTC(2025, 0, index + 1)).toISOString(),
        o: String(100 + index),
        h: String(101 + index),
        l: String(99 + index),
        c: String(100.5 + index),
        v: '1000000',
      })),
    );

    mockAnalyzeWithPreferredStrategy.mockResolvedValue({
      marketRegime: {
        regime: 'trend_up',
        reasons: ['ema-bull-stack'],
      },
      selection: {
        strategyId: 'smc-pro',
        strategyName: 'SMC Pro',
        source: 'ranking',
        rank: 1,
        score: 110,
        winRate: 0.63,
        totalReturnPct: 0.14,
        tradeCount: 24,
        computedAt: '2026-03-31T00:00:00Z',
        combinedScore: 52.1,
        regime: 'trend_up',
        confidenceBucket: 'high',
        evidence: {},
        degradationPenalty: 0,
      },
      alertDecision: {
        buyAllowed: true,
        suppressedReasons: [],
        combinedScore: 52.1,
        rankingScore: 28.4,
        signalEvidenceScore: 12.3,
        degradationPenalty: 0,
        regimeBias: 8,
        currentSignalScore: 74.2,
      },
      candidates: [
        {
          strategyId: 'smc-pro',
          strategyName: 'SMC Pro',
          rank: 1,
          rankingScore: 28.4,
          combinedScore: 52.1,
          regimeBias: 8,
          confidenceBucket: 'high',
          degradationPenalty: 0,
          evidence: {
            confidenceBucket: 'high',
            recentSymbolCount: 7,
            recentSymbolSuccessRate: 0.71,
            recentSymbolAvgReturn: 0.04,
            baseSymbolCount: 21,
            baseSymbolSuccessRate: 0.61,
            recentGlobalCount: 17,
            recentGlobalSuccessRate: 0.68,
            recentGlobalAvgReturn: 0.03,
          },
        },
      ],
      result: {
        pluginId: 'smc-pro',
        buySignal: { signal: true, score: 81, reasons: ['smc'] },
        sellSignal: { signal: false, score: 12, reasons: [] },
        prediction: { type: 'bottom', probability: 0.84, recommendation: 'watch', signals: ['smc'] },
        metadata: {},
      },
      topProbability: 0,
      bottomProbability: 0.84,
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const { status, body } = await requestJson(port, '/admin-api/live-decision?symbol=AAPL');
      expect(status).toBe(200);
      expect(body.symbol).toBe('AAPL');
      expect(body.selection.strategyId).toBe('smc-pro');
      expect(body.marketRegime.regime).toBe('trend_up');
      expect(body.alertDecision.buyAllowed).toBe(true);
      expect(body.candidates).toHaveLength(1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns signal summary with regime and confidence breakdowns', async () => {
    mockQueryOne.mockResolvedValueOnce({
      signal_count: '10',
      success_count: '6',
      avg_return: '0.02',
      avg_score: '71',
    });

    mockQuery
      .mockResolvedValueOnce([{ strategy_id: 'smc-pro', signal_count: '10', success_rate: '0.6', avg_return: '0.02' }])
      .mockResolvedValueOnce([{ symbol: 'AAPL', signal_count: '10', success_rate: '0.6', avg_return: '0.02' }])
      .mockResolvedValueOnce([{ market_regime: 'trend_up', signal_count: '8', success_rate: '0.75', avg_return: '0.03' }])
      .mockResolvedValueOnce([{ confidence_bucket: 'high', signal_count: '7', success_rate: '0.71', avg_return: '0.025' }])
      .mockResolvedValueOnce([{ signal_type: 'buy', signal_count: '6', success_rate: '0.66', avg_return: '0.021' }]);

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const { status, body } = await requestJson(port, '/admin-api/signal-stats/summary?symbol=AAPL&regime=trend_up&confidenceBucket=high');
      expect(status).toBe(200);
      expect(body.overview.signal_count).toBe(10);
      expect(body.regimeBreakdown[0].market_regime).toBe('trend_up');
      expect(body.confidenceBreakdown[0].confidence_bucket).toBe('high');
      expect(body.signalTypeBreakdown[0].signal_type).toBe('buy');
      expect(body.strategyBreakdown[0].strategy_id).toBe('smc-pro');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns empty signal analytics payloads when signal_stats table is missing', async () => {
    const missingTableError = Object.assign(new Error('relation "signal_stats" does not exist'), {
      code: '42P01',
    });

    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM signal_stats')) {
        throw missingTableError;
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM signal_stats')) {
        throw missingTableError;
      }
      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const summary = await requestJson(port, '/admin-api/signal-stats/summary?page=1&pageSize=20&days=365');
      expect(summary.status).toBe(200);
      expect(summary.body.overview.signal_count).toBe(0);
      expect(summary.body.strategyBreakdown).toEqual([]);
      expect(summary.body.symbolBreakdown).toEqual([]);
      expect(summary.body.regimeBreakdown).toEqual([]);
      expect(summary.body.confidenceBreakdown).toEqual([]);
      expect(summary.body.signalTypeBreakdown).toEqual([]);

      const stats = await requestJson(port, '/admin-api/signal-stats?page=1&pageSize=20&days=365');
      expect(stats.status).toBe(200);
      expect(stats.body.total).toBe(0);
      expect(stats.body.items).toEqual([]);

      const health = await requestJson(port, '/admin-api/strategy-health?page=1&pageSize=20&days=365');
      expect(health.status).toBe(200);
      expect(health.body.windows).toEqual([30, 90, 180, 365]);
      expect(health.body.degradation).toEqual([]);
      expect(health.body.symbolTrends).toEqual([]);
      expect(health.body.rollingComparisons).toEqual([]);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns TradingAgents read-model summaries and filtered items', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('FROM tradingagents_analysis_records tar')) {
        return {
          total: '4',
          delayed: '1',
          queued: '0',
          running: '0',
          succeeded: '1',
          failed: '3',
          canceled: '0',
        };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM tradingagents_analysis_records tar')) {
        return [
          {
            request_id: 'manual-smoke:manual:nvda:2026-04-03:1',
            job_id: 'job-1',
            ticker: 'NVDA',
            analysis_date: '2026-04-03',
            trigger_type: 'manual',
            submitted_at: '2026-04-04T15:25:42.541Z',
            last_polled_at: '2026-04-04T15:25:43.412Z',
            last_webhook_received_at: null,
            tradingagents_status: 'failed',
            final_action: null,
            decision_summary: null,
            error_code: 'internal_error',
            error_message: 'OPENAI_API_KEY missing',
            report_uri: 'http://tradingagents.local/reports/manual-smoke',
            result_uri: 'http://tradingagents.local/results/manual-smoke',
            youtube_video_id: 'yt-manual-smoke',
            youtube_url: 'https://youtu.be/yt-manual-smoke',
            attempt_count: 1,
            started_at: '2026-04-04T15:25:42.600Z',
            finished_at: '2026-04-04T15:25:43.300Z',
            duration_ms: 700,
            is_delayed: true,
            delayed_at: '2026-04-04T15:26:43.412Z',
            updated_at: '2026-04-04T15:26:43.412Z',
          },
        ];
      }
      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const { status, body } = await requestJson(port, '/admin-api/tradingagents/analyses?status=failed&delayedOnly=true&ticker=NVDA&limit=20');
      expect(status).toBe(200);
      expect(body.summary).toEqual({
        total: 4,
        delayed: 1,
        queued: 0,
        running: 0,
        succeeded: 1,
        failed: 3,
        canceled: 0,
      });
      expect(body.filters).toEqual({
        status: 'failed',
        delayedOnly: true,
        ticker: 'NVDA',
        limit: 20,
      });
      expect(body.runtime).toEqual(expect.objectContaining({
        enabled: expect.any(Boolean),
        submitReady: expect.any(Boolean),
        storageReady: true,
      }));
      expect(body.permissions).toEqual({ canSubmit: true });
      expect(Array.isArray(body.availableAnalysts)).toBe(true);
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({
        request_id: 'manual-smoke:manual:nvda:2026-04-03:1',
        ticker: 'NVDA',
        tradingagents_status: 'failed',
        error_code: 'internal_error',
        error_message: 'OPENAI_API_KEY missing',
        report_uri: 'http://tradingagents.local/reports/manual-smoke',
        result_uri: 'http://tradingagents.local/results/manual-smoke',
        youtube_video_id: 'yt-manual-smoke',
        youtube_url: 'https://youtu.be/yt-manual-smoke',
        is_delayed: true,
      });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns TradingAgents analysis details for a selected request', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      return null;
    });

    mockFindTradingAgentsAnalysisByRequestId.mockResolvedValue({
      requestId: 'admin-console:manual:nvda:2026-04-06:console-001',
      jobId: 'job-9',
      ticker: 'NVDA',
      analysisDate: '2026-04-06',
      triggerType: 'manual',
      triggerContext: {
        submittedFrom: 'admin-console',
        actorEmail: '79343654@qq.com',
        selectedAnalysts: ['market', 'news'],
      },
      submittedAt: '2026-04-06T08:00:00.000Z',
      lastPolledAt: '2026-04-06T08:00:03.000Z',
      lastWebhookReceivedAt: null,
      tradingagentsStatus: 'running',
      finalAction: null,
      decisionSummary: null,
      errorCode: null,
      errorMessage: null,
      reportUri: 'http://tradingagents.local/reports/nvda-001',
      resultUri: 'http://tradingagents.local/results/nvda-001',
      youtubeVideoId: 'yt-nvda-001',
      youtubeUrl: 'https://youtu.be/yt-nvda-001',
      resultPayload: {
        progress: 'phase-2',
      },
      attemptCount: 1,
      startedAt: '2026-04-06T08:00:01.000Z',
      finishedAt: null,
      durationMs: null,
      isDelayed: false,
      delayedAt: null,
      createdAt: '2026-04-06T08:00:00.000Z',
      updatedAt: '2026-04-06T08:00:03.000Z',
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const { status, body } = await requestJson(port, '/admin-api/tradingagents/analyses/admin-console%3Amanual%3Anvda%3A2026-04-06%3Aconsole-001');
      expect(status).toBe(200);
      expect(body.item).toMatchObject({
        request_id: 'admin-console:manual:nvda:2026-04-06:console-001',
        job_id: 'job-9',
        ticker: 'NVDA',
        trigger_type: 'manual',
        tradingagents_status: 'running',
        trigger_context: {
          submittedFrom: 'admin-console',
          actorEmail: '79343654@qq.com',
          selectedAnalysts: ['market', 'news'],
        },
        report_uri: 'http://tradingagents.local/reports/nvda-001',
        result_uri: 'http://tradingagents.local/results/nvda-001',
        youtube_video_id: 'yt-nvda-001',
        youtube_url: 'https://youtu.be/yt-nvda-001',
        result_payload: {
          progress: 'phase-2',
        },
      });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('submits TradingAgents manual analysis requests from the admin console', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO user_events')) {
        return [];
      }
      return [];
    });

    mockSubmitTradingAgentsAnalysisRequest.mockResolvedValue({
      status: 'accepted',
      requestId: 'admin-console:manual:nvda:2026-04-06:console-001',
      jobId: 'job-10',
    });

    mockFindTradingAgentsAnalysisByRequestId.mockResolvedValue({
      requestId: 'admin-console:manual:nvda:2026-04-06:console-001',
      jobId: 'job-10',
      ticker: 'NVDA',
      analysisDate: '2026-04-06',
      triggerType: 'manual',
      triggerContext: {
        submittedFrom: 'admin-console',
        actorEmail: '79343654@qq.com',
        note: '盤前人工檢查',
      },
      submittedAt: '2026-04-06T08:10:00.000Z',
      lastPolledAt: null,
      lastWebhookReceivedAt: null,
      tradingagentsStatus: 'queued',
      finalAction: null,
      decisionSummary: null,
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
      createdAt: '2026-04-06T08:10:00.000Z',
      updatedAt: '2026-04-06T08:10:00.000Z',
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const { status, body } = await requestJson(port, '/admin-api/tradingagents/submit', 'POST', {
        ticker: 'nvda',
        analysisDate: '2026-04-06',
        runId: 'console-001',
        note: '盤前人工檢查',
        selectedAnalysts: ['market', 'news'],
        debug: true,
      });

      expect(status).toBe(200);
      expect(mockSubmitTradingAgentsAnalysisRequest).toHaveBeenCalledWith({
        source: 'admin-console',
        triggerType: 'manual',
        ticker: 'NVDA',
        analysisDate: '2026-04-06',
        runId: 'console-001',
        triggerContext: {
          submittedFrom: 'admin-console',
          actorEmail: '79343654@qq.com',
          actorRole: 'super_admin',
          note: '盤前人工檢查',
          publishVideo: true,
          videoPrivacyStatus: 'unlisted',
          debug: true,
          selectedAnalysts: ['market', 'news'],
        },
        selectedAnalysts: ['market', 'news'],
        publishVideo: true,
        videoPrivacyStatus: 'unlisted',
        debug: true,
      });
      expect(body.outcome).toEqual({
        status: 'accepted',
        requestId: 'admin-console:manual:nvda:2026-04-06:console-001',
        jobId: 'job-10',
        reason: null,
      });
      expect(body.record).toMatchObject({
        request_id: 'admin-console:manual:nvda:2026-04-06:console-001',
        job_id: 'job-10',
        ticker: 'NVDA',
        tradingagents_status: 'queued',
        report_uri: null,
        result_uri: null,
        youtube_video_id: null,
        youtube_url: null,
      });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns a pending TradingAgents detail when the accepted record is not readable yet', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO user_events')) {
        return [];
      }
      return [];
    });

    mockSubmitTradingAgentsAnalysisRequest.mockResolvedValue({
      status: 'accepted',
      requestId: 'admin-console:manual:nvda:2026-04-06:console-optimistic',
      jobId: 'job-11',
    });

    mockFindTradingAgentsAnalysisByRequestId.mockResolvedValue(null);

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const { status, body } = await requestJson(port, '/admin-api/tradingagents/submit', 'POST', {
        ticker: 'nvda',
        analysisDate: '2026-04-06',
        runId: 'console-optimistic',
        note: '等待 read model 同步',
        selectedAnalysts: ['market', 'news'],
        debug: false,
      });

      expect(status).toBe(200);
      expect(body.outcome).toEqual({
        status: 'accepted',
        requestId: 'admin-console:manual:nvda:2026-04-06:console-optimistic',
        jobId: 'job-11',
        reason: null,
      });
      expect(body.record).toMatchObject({
        request_id: 'admin-console:manual:nvda:2026-04-06:console-optimistic',
        job_id: 'job-11',
        ticker: 'NVDA',
        tradingagents_status: 'queued',
        decision_summary: '請求已送出，等待 TradingAgents 回填結果。',
        trigger_context: {
          submittedFrom: 'admin-console',
          actorEmail: '79343654@qq.com',
          actorRole: 'super_admin',
          note: '等待 read model 同步',
          publishVideo: true,
          videoPrivacyStatus: 'unlisted',
          debug: false,
          selectedAnalysts: ['market', 'news'],
        },
      });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns overview and scanner observability payloads', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('AS total_users')) {
        return { total_users: '120', active_users: '95', login_24h: '33' };
      }
      if (sql.includes('AS signal_count_24h')) {
        return { signal_count_24h: '42', signal_success_24h: '25' };
      }
      if (sql.includes('AS pending_emails')) {
        return {
          pending_emails: '8',
          failed_emails: '2',
          pending_trades: '5',
          outbox_pending: '6',
          outbox_processing: '2',
          outbox_failed: '1',
          outbox_processed_24h: '88',
          outbox_stale_locks: '0',
          receipt_pending_ack: '9',
          receipt_overdue_ack: '3',
          receipt_acknowledged_24h: '14',
          receipt_manual_follow_up_pending: '4',
          receipt_manual_follow_up_claimed: '2',
          push_active_devices: '54',
          push_active_users: '37',
          push_dormant_devices: '4',
          push_webpush_devices: '50',
          push_fcm_devices: '3',
          push_apns_devices: '1',
        };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM message_outbox mo')) {
        return [
          {
            id: '11',
            source_system: 'stock',
            user_email: 'user@example.com',
            channels: ['push', 'email'],
            attempts: 3,
            last_error: 'web-push-not-configured',
            created_at: new Date('2026-04-01T12:00:00Z').toISOString(),
          },
        ];
      }
      if (sql.includes('FROM message_receipts mr') && sql.includes("manual_follow_up_status IN ('pending', 'claimed')")) {
        return [
          {
            id: '51',
            user_id: 'user-51',
            user_email: 'user@example.com',
            user_name: 'nico',
            source_system: 'stock',
            message_type: 'buy_signal',
            ack_deadline_at: new Date('2026-04-01T13:00:00Z').toISOString(),
            created_at: new Date('2026-04-01T08:00:00Z').toISOString(),
            trade_id: 'trade-1',
            escalation_level: 2,
            last_delivery_status: 'escalated',
            last_delivery_channel: 'email',
            manual_follow_up_status: 'claimed',
            manual_follow_up_assignee: 'ops@example.com',
            manual_follow_up_claimed_at: new Date('2026-04-01T12:10:00Z').toISOString(),
            manual_follow_up_note: '等待用戶回電',
          },
        ];
      }

      return [];
    });

    mockGetCache.mockImplementation(async (key: string) => {
      if (key === 'scanner:last-cycle') {
        return { symbolCount: 12, buySignals: 3 };
      }
      if (key === 'scanner:recent-decisions') {
        return [
          { symbol: 'AAPL', strategyId: 'smc-pro', buyAllowed: true },
          { symbol: 'TSLA', strategyId: 'trend-follow', buyAllowed: false },
        ];
      }
      if (key === 'runtime:heartbeat:scanner') {
        return {
          worker: 'scanner',
          workerId: 'scanner_100',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 5_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 2_000).toISOString(),
          lastDurationMs: 320,
          pollIntervalMs: 300_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { symbolCount: 12 },
        };
      }
      if (key === 'runtime:heartbeat:message_worker') {
        return {
          worker: 'message_worker',
          workerId: 'message_worker_200',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 4_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_000).toISOString(),
          lastDurationMs: 80,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0, processedCount: 0, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:email_worker') {
        return {
          worker: 'email_worker',
          workerId: 'email_worker_250',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 3_500).toISOString(),
          lastFinishedAt: new Date(Date.now() - 900).toISOString(),
          lastDurationMs: 45,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0, sentCount: 0, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:retention_worker') {
        return {
          worker: 'retention_worker',
          workerId: 'retention_worker_260',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 20_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_500).toISOString(),
          lastDurationMs: 150,
          pollIntervalMs: 3_600_000,
          consecutiveErrors: 0,
          lastError: null,
          details: {
            lockAcquired: true,
            emailQueueDeleted: 0,
            messageOutboxDeleted: 0,
            notificationPartitionsCreated: [],
            userEventPartitionsCreated: [],
            messageReceiptArchivePartitionsCreated: [],
          },
        };
      }
      if (key === 'runtime:heartbeat:receipt_escalation_worker') {
        return {
          worker: 'receipt_escalation_worker',
          workerId: 'receipt_escalation_worker_300',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 10_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 3_000).toISOString(),
          lastDurationMs: 120,
          pollIntervalMs: 60_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0 },
        };
      }
      return null;
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const overview = await requestJson(port, '/admin-api/overview');
      expect(overview.status).toBe(200);
      expect(overview.body.users.total).toBe(120);
      expect(overview.body.tasks.pendingEmails).toBe(8);
      expect(overview.body.signals.count24h).toBe(42);
      expect(overview.body.distribution.outboxPending).toBe(6);
      expect(overview.body.distribution.receiptPendingAck).toBe(9);
      expect(overview.body.distribution.receiptOverdueAck).toBe(3);
      expect(overview.body.distribution.receiptManualFollowUpPending).toBe(4);
      expect(overview.body.distribution.receiptManualFollowUpClaimed).toBe(2);
      expect(overview.body.distribution.pushActiveDevices).toBe(54);
      expect(overview.body.runtimeWorkers.scanner.health).toBe('healthy');
      expect(overview.body.runtimeWorkers.message_worker.state).toBe('idle');
      expect(overview.body.runtimeWorkers.email_worker.state).toBe('idle');
      expect(overview.body.runtimeWorkers.retention_worker.state).toBe('idle');
      expect(overview.body.recentOutboxFailures[0].id).toBe('11');
      expect(overview.body.recentOutboxFailures[0].channels).toEqual(['push', 'email']);
      expect(overview.body.recentReceiptFollowUps[0].id).toBe('51');
      expect(overview.body.recentReceiptFollowUps[0].followUpStatus).toBe('claimed');
      expect(overview.body.recentReceiptFollowUps[0].followUpAssignee).toBe('ops@example.com');

      const observability = await requestJson(port, '/admin-api/scanner/observability?symbol=AAPL&limit=10');
      expect(observability.status).toBe(200);
      expect(observability.body.lastCycle.symbolCount).toBe(12);
      expect(observability.body.decisions).toHaveLength(1);
      expect(observability.body.decisions[0].symbol).toBe('AAPL');
      expect(observability.body.runtime.message_worker.health).toBe('healthy');
      expect(observability.body.runtime.email_worker.health).toBe('healthy');
      expect(observability.body.runtime.retention_worker.health).toBe('healthy');
      expect(observability.body.runtime.receipt_escalation_worker.state).toBe('idle');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns the distribution console payload with runtime status and filtered devices', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('AS push_webpush_devices')) {
        return {
          outbox_pending: '6',
          outbox_processing: '2',
          outbox_failed: '1',
          outbox_processed_24h: '88',
          outbox_stale_locks: '0',
          receipt_pending_ack: '9',
          receipt_overdue_ack: '3',
          receipt_acknowledged_24h: '14',
          receipt_manual_follow_up_pending: '4',
          receipt_manual_follow_up_claimed: '2',
          push_active_devices: '54',
          push_active_users: '37',
          push_dormant_devices: '4',
          push_webpush_devices: '50',
          push_fcm_devices: '3',
          push_apns_devices: '1',
          pending_emails: '8',
          failed_emails: '2',
        };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM message_outbox mo')) {
        return [
          {
            id: '11',
            source_system: 'stock',
            user_email: 'user@example.com',
            channels: ['push', 'email'],
            attempts: 3,
            last_error: 'web-push-not-configured',
            created_at: new Date('2026-04-01T12:00:00Z').toISOString(),
          },
        ];
      }
      if (sql.includes('FROM message_receipts mr') && sql.includes("manual_follow_up_status IN ('pending', 'claimed')")) {
        return [
          {
            id: '51',
            user_id: 'user-51',
            user_email: 'user@example.com',
            user_name: 'nico',
            source_system: 'stock',
            message_type: 'buy_signal',
            ack_deadline_at: new Date('2026-04-01T13:00:00Z').toISOString(),
            created_at: new Date('2026-04-01T08:00:00Z').toISOString(),
            trade_id: 'trade-1',
            escalation_level: 2,
            last_delivery_status: 'escalated',
            last_delivery_channel: 'email',
            manual_follow_up_status: 'claimed',
            manual_follow_up_assignee: 'ops@example.com',
            manual_follow_up_claimed_at: new Date('2026-04-01T12:10:00Z').toISOString(),
            manual_follow_up_note: '等待用戶回電',
          },
        ];
      }
      if (sql.includes('FROM push_subscriptions ps')) {
        return [
          {
            id: 'push-1',
            user_id: 'user-51',
            user_email: 'user@example.com',
            user_name: 'nico',
            device_id: 'ios-safari-1',
            provider: 'webpush',
            user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)',
            locale: 'zh-TW',
            timezone: 'Asia/Taipei',
            last_seen_at: new Date('2026-02-01T12:10:00Z').toISOString(),
            created_at: new Date('2026-01-01T08:00:00Z').toISOString(),
            is_dormant: true,
          },
        ];
      }

      return [];
    });

    mockGetCache.mockImplementation(async (key: string) => {
      if (key === 'runtime:heartbeat:scanner') {
        return {
          worker: 'scanner',
          workerId: 'scanner_100',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 5_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_000).toISOString(),
          lastDurationMs: 280,
          pollIntervalMs: 300_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { symbolCount: 4, buySignals: 0 },
        };
      }
      if (key === 'runtime:heartbeat:message_worker') {
        return {
          worker: 'message_worker',
          workerId: 'message_worker_200',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 3_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 500).toISOString(),
          lastDurationMs: 60,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0, processedCount: 0, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:email_worker') {
        return {
          worker: 'email_worker',
          workerId: 'email_worker_250',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 4_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 600).toISOString(),
          lastDurationMs: 35,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0, sentCount: 0, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:retention_worker') {
        return {
          worker: 'retention_worker',
          workerId: 'retention_worker_260',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 18_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 2_000).toISOString(),
          lastDurationMs: 120,
          pollIntervalMs: 3_600_000,
          consecutiveErrors: 0,
          lastError: null,
          details: {
            lockAcquired: true,
            emailQueueDeleted: 0,
            messageOutboxDeleted: 0,
            notificationPartitionsCreated: [],
            userEventPartitionsCreated: [],
            messageReceiptArchivePartitionsCreated: [],
          },
        };
      }
      if (key === 'runtime:heartbeat:receipt_escalation_worker') {
        return {
          worker: 'receipt_escalation_worker',
          workerId: 'receipt_escalation_worker_300',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 15_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_000).toISOString(),
          lastDurationMs: 95,
          pollIntervalMs: 60_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0 },
        };
      }
      return null;
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/admin-api/distribution?provider=webpush&state=dormant&query=ios&limit=20');

      expect(result.status).toBe(200);
      expect(result.body.filters.provider).toBe('webpush');
      expect(result.body.filters.state).toBe('dormant');
      expect(result.body.filters.query).toBe('ios');
      expect(result.body.filters.limit).toBe(20);
      expect(result.body.summary.pushWebpushDevices).toBe(50);
      expect(result.body.summary.pushDormantDevices).toBe(4);
      expect(result.body.summary.pendingEmails).toBe(8);
      expect(result.body.devices.total).toBe(1);
      expect(result.body.devices.hasMore).toBe(false);
      expect(result.body.runtime.workers.scanner.health).toBe('healthy');
      expect(result.body.runtime.workers.message_worker.state).toBe('idle');
      expect(result.body.runtime.workers.email_worker.state).toBe('idle');
      expect(result.body.runtime.workers.retention_worker.state).toBe('idle');
      expect(result.body.devices.items[0].provider).toBe('webpush');
      expect(result.body.devices.items[0].isDormant).toBe(true);
      expect(result.body.recentOutboxFailures[0].id).toBe('11');
      expect(result.body.recentReceiptFollowUps[0].id).toBe('51');
      expect(typeof result.body.runtime.messageOutboxMode).toBe('string');
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('FROM push_subscriptions ps'),
        ['webpush', '%ios%', 21],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('sends a manual distribution message to a specified user and delivers push immediately', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('WHERE is_active = true') && sql.includes('lower(email) = lower($1)')) {
        return { id: 'user-51', email: 'user@example.com', name: 'nico' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM push_subscriptions')) {
        return [
          {
            id: 'push-sub-1',
            provider: 'webpush',
            endpoint: 'https://example.com/push',
            public_key: 'pub-key',
            auth_key: 'auth-key',
            extra: {},
          },
        ];
      }
      if (sql.includes('UPDATE message_receipts')) {
        return [];
      }
      if (sql.includes('INSERT INTO user_events')) {
        return [];
      }
      if (sql.includes('UPDATE push_subscriptions')) {
        return [];
      }
      return [];
    });

    mockTransaction.mockImplementation(async (fn: (client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
      const client = {
        query: async (sql: string) => {
          if (sql.includes('INSERT INTO notifications')) {
            return { rows: [{ id: 'notif-1' }] };
          }
          if (sql.includes('INSERT INTO message_receipts')) {
            return { rows: [{ id: '61' }] };
          }
          return { rows: [] };
        },
      };
      return fn(client);
    });

    mockDeliverPush.mockResolvedValue({
      deliveredCount: 1,
      invalidSubscriptionIds: [],
      errors: [],
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/admin-api/distribution/manual-message', 'POST', {
        targetUserQuery: 'user@example.com',
        title: 'Buy signal: NVDA',
        body: 'NVDA scored 92/100 at $950.25.',
        url: '/app/notifications',
        storeInApp: true,
        deliverPush: true,
      });

      expect(result.status).toBe(200);
      expect(result.body.targetUser.email).toBe('user@example.com');
      expect(result.body.inApp.notificationId).toBe('notif-1');
      expect(result.body.receiptId).toBe('61');
      expect(result.body.push.status).toBe('sent');
      expect(result.body.push.deliveredCount).toBe(1);
      expect(result.body.push.subscriptionCount).toBe(1);
      expect(mockDeliverPush).toHaveBeenCalledWith(
        [
          {
            id: 'push-sub-1',
            provider: 'webpush',
            endpoint: 'https://example.com/push',
            public_key: 'pub-key',
            auth_key: 'auth-key',
            extra: {},
          },
        ],
        expect.objectContaining({
          title: 'Buy signal: NVDA',
          body: 'NVDA scored 92/100 at $950.25.',
          url: '/app/notifications',
        }),
      );
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE message_receipts'),
        ['sent', 'push', null, '61'],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('can target a single device id for manual distribution push tests', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('WHERE is_active = true') && sql.includes('lower(email) = lower($1)')) {
        return { id: 'user-51', email: 'user@example.com', name: 'nico' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM push_subscriptions')) {
        expect(sql).toContain('device_id = $2::text');
        expect(params).toEqual(['user-51', 'c1b6e1dd-2c13-4d55-9b24-4643fb7b1013']);
        return [
          {
            id: 'push-sub-targeted',
            provider: 'webpush',
            endpoint: 'https://example.com/push-targeted',
            public_key: 'pub-key-targeted',
            auth_key: 'auth-key-targeted',
            extra: {},
          },
        ];
      }
      if (sql.includes('UPDATE message_receipts')) {
        return [];
      }
      if (sql.includes('INSERT INTO user_events')) {
        return [];
      }
      if (sql.includes('UPDATE push_subscriptions')) {
        return [];
      }
      return [];
    });

    mockTransaction.mockImplementation(async (fn: (client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
      const client = {
        query: async (sql: string) => {
          if (sql.includes('INSERT INTO notifications')) {
            return { rows: [{ id: 'notif-2' }] };
          }
          if (sql.includes('INSERT INTO message_receipts')) {
            return { rows: [{ id: '62' }] };
          }
          return { rows: [] };
        },
      };
      return fn(client);
    });

    mockDeliverPush.mockResolvedValue({
      deliveredCount: 1,
      invalidSubscriptionIds: [],
      errors: [],
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/admin-api/distribution/manual-message', 'POST', {
        targetUserQuery: 'user@example.com',
        targetDeviceId: 'c1b6e1dd-2c13-4d55-9b24-4643fb7b1013',
        title: 'Buy signal: NVDA',
        body: 'NVDA scored 92/100 at $950.25.',
        url: '/app/notifications',
        storeInApp: true,
        deliverPush: true,
      });

      expect(result.status).toBe(200);
      expect(result.body.targetDeviceId).toBe('c1b6e1dd-2c13-4d55-9b24-4643fb7b1013');
      expect(result.body.push.subscriptionCount).toBe(1);
      expect(mockDeliverPush).toHaveBeenCalledWith(
        [
          {
            id: 'push-sub-targeted',
            provider: 'webpush',
            endpoint: 'https://example.com/push-targeted',
            public_key: 'pub-key-targeted',
            auth_key: 'auth-key-targeted',
            extra: {},
          },
        ],
        expect.objectContaining({
          title: 'Buy signal: NVDA',
          body: 'NVDA scored 92/100 at $950.25.',
          url: '/app/notifications',
        }),
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns acceptance status summary for operations go-live checks', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('AS pending_emails')) {
        return { pending_emails: '20', failed_emails: '2', pending_trades: '9' };
      }
      if (sql.includes('AS latest_ranking_at')) {
        return { latest_ranking_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() };
      }
      if (sql.includes('AS latest_signal_at')) {
        return { latest_signal_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() };
      }
      if (sql.includes('AS anomalies_24h')) {
        return { anomalies_24h: '12' };
      }
      return null;
    });

    mockGetCache.mockImplementation(async (key: string) => {
      if (key === 'scanner:last-cycle') {
        return { symbolCount: 55, buySignals: 4 };
      }
      if (key === 'runtime:heartbeat:scanner') {
        return {
          worker: 'scanner',
          workerId: 'scanner_100',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 5_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_000).toISOString(),
          lastDurationMs: 200,
          pollIntervalMs: 300_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { symbolCount: 55, buySignals: 4 },
        };
      }
      if (key === 'runtime:heartbeat:message_worker') {
        return {
          worker: 'message_worker',
          workerId: 'message_worker_200',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 2_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 500).toISOString(),
          lastDurationMs: 50,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 1, processedCount: 1, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:email_worker') {
        return {
          worker: 'email_worker',
          workerId: 'email_worker_250',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 2_500).toISOString(),
          lastFinishedAt: new Date(Date.now() - 400).toISOString(),
          lastDurationMs: 30,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0, sentCount: 0, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:retention_worker') {
        return {
          worker: 'retention_worker',
          workerId: 'retention_worker_260',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 25_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_800).toISOString(),
          lastDurationMs: 180,
          pollIntervalMs: 3_600_000,
          consecutiveErrors: 0,
          lastError: null,
          details: {
            lockAcquired: true,
            emailQueueDeleted: 0,
            messageOutboxDeleted: 0,
            notificationPartitionsCreated: ['notifications_2026_05'],
            userEventPartitionsCreated: ['user_events_2026_05'],
            messageReceiptArchivePartitionsCreated: ['message_receipts_archive_2026_05'],
          },
        };
      }
      if (key === 'runtime:heartbeat:receipt_escalation_worker') {
        return {
          worker: 'receipt_escalation_worker',
          workerId: 'receipt_escalation_worker_300',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 65_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 4_000).toISOString(),
          lastDurationMs: 75,
          pollIntervalMs: 60_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0 },
        };
      }
      return null;
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/admin-api/acceptance/status');
      expect(result.status).toBe(200);
      expect(result.body.overall).toBe('pass');
      expect(result.body.launchBlocked).toBe(false);
      expect(result.body.metrics.pendingEmails).toBe(20);
      expect(result.body.checks.some((item: any) => item.key === 'scanner_cycle')).toBe(true);
      expect(result.body.checks.some((item: any) => item.key === 'message_worker')).toBe(true);
      expect(result.body.checks.some((item: any) => item.key === 'email_worker')).toBe(true);
      expect(result.body.checks.some((item: any) => item.key === 'retention_worker')).toBe(true);

      const report = await requestJson(port, '/admin-api/acceptance/report');
      expect(report.status).toBe(200);
      expect(report.body.filename).toContain('acceptance-report-');
      expect(report.body.reportMarkdown).toContain('# 管理端上線驗收報告');
      expect(report.body.status.launchBlocked).toBe(false);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns a degraded acceptance response instead of 500 when strategy rankings are missing', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('AS pending_emails')) {
        return { pending_emails: '3', failed_emails: '0', pending_trades: '1' };
      }
      if (sql.includes('AS latest_ranking_at')) {
        const error = new Error('relation "strategy_rankings" does not exist') as Error & { code?: string };
        error.code = '42P01';
        throw error;
      }
      if (sql.includes('AS latest_signal_at')) {
        return { latest_signal_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() };
      }
      if (sql.includes('AS anomalies_24h')) {
        return { anomalies_24h: '7' };
      }
      return null;
    });

    mockGetCache.mockImplementation(async (key: string) => {
      if (key === 'scanner:last-cycle') {
        return { symbolCount: 24, buySignals: 2 };
      }
      if (key === 'runtime:heartbeat:scanner') {
        return {
          worker: 'scanner',
          workerId: 'scanner_100',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 5_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_000).toISOString(),
          lastDurationMs: 200,
          pollIntervalMs: 300_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { symbolCount: 24, buySignals: 2 },
        };
      }
      if (key === 'runtime:heartbeat:message_worker') {
        return {
          worker: 'message_worker',
          workerId: 'message_worker_200',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 2_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 500).toISOString(),
          lastDurationMs: 50,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 1, processedCount: 1, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:email_worker') {
        return {
          worker: 'email_worker',
          workerId: 'email_worker_250',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 2_500).toISOString(),
          lastFinishedAt: new Date(Date.now() - 400).toISOString(),
          lastDurationMs: 30,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0, sentCount: 0, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:retention_worker') {
        return {
          worker: 'retention_worker',
          workerId: 'retention_worker_260',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 25_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_800).toISOString(),
          lastDurationMs: 180,
          pollIntervalMs: 3_600_000,
          consecutiveErrors: 0,
          lastError: null,
          details: {
            lockAcquired: true,
            emailQueueDeleted: 0,
            messageOutboxDeleted: 0,
            notificationPartitionsCreated: ['notifications_2026_05'],
            userEventPartitionsCreated: ['user_events_2026_05'],
            messageReceiptArchivePartitionsCreated: ['message_receipts_archive_2026_05'],
          },
        };
      }
      if (key === 'runtime:heartbeat:receipt_escalation_worker') {
        return {
          worker: 'receipt_escalation_worker',
          workerId: 'receipt_escalation_worker_300',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 65_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 4_000).toISOString(),
          lastDurationMs: 75,
          pollIntervalMs: 60_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0 },
        };
      }
      return null;
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/admin-api/acceptance/status');
      expect(result.status).toBe(200);
      expect(result.body.overall).toBe('fail');
      expect(result.body.launchBlocked).toBe(true);
      expect(result.body.checks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'ranking_freshness',
            status: 'fail',
            detail: '找不到策略排名資料',
            blocking: true,
          }),
        ]),
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('treats recent signal_stats writes as fresh even when trigger timestamps are historical', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('AS pending_emails')) {
        return { pending_emails: '0', failed_emails: '0', pending_trades: '0' };
      }
      if (sql.includes('AS latest_ranking_at')) {
        return { latest_ranking_at: new Date(Date.now() - 30 * 60 * 1000).toISOString() };
      }
      if (sql.includes('MAX(created_at)::text AS latest_signal_at')) {
        return { latest_signal_at: new Date(Date.now() - 15 * 60 * 1000).toISOString() };
      }
      if (sql.includes('AS anomalies_24h')) {
        return { anomalies_24h: '0' };
      }
      return null;
    });

    mockGetCache.mockImplementation(async (key: string) => {
      if (key === 'scanner:last-cycle') {
        return { symbolCount: 12, buySignals: 1 };
      }
      if (key === 'runtime:heartbeat:scanner') {
        return {
          worker: 'scanner',
          workerId: 'scanner_100',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 5_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_000).toISOString(),
          lastDurationMs: 200,
          pollIntervalMs: 300_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { symbolCount: 12, buySignals: 1 },
        };
      }
      if (key === 'runtime:heartbeat:message_worker') {
        return {
          worker: 'message_worker',
          workerId: 'message_worker_200',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 2_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 500).toISOString(),
          lastDurationMs: 50,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0, processedCount: 0, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:email_worker') {
        return {
          worker: 'email_worker',
          workerId: 'email_worker_250',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 2_500).toISOString(),
          lastFinishedAt: new Date(Date.now() - 400).toISOString(),
          lastDurationMs: 30,
          pollIntervalMs: 2_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0, sentCount: 0, retryCount: 0, failedCount: 0 },
        };
      }
      if (key === 'runtime:heartbeat:retention_worker') {
        return {
          worker: 'retention_worker',
          workerId: 'retention_worker_260',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 25_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 1_800).toISOString(),
          lastDurationMs: 180,
          pollIntervalMs: 3_600_000,
          consecutiveErrors: 0,
          lastError: null,
          details: {
            lockAcquired: true,
            emailQueueDeleted: 0,
            messageOutboxDeleted: 0,
            notificationPartitionsCreated: [],
            userEventPartitionsCreated: [],
            messageReceiptArchivePartitionsCreated: [],
          },
        };
      }
      if (key === 'runtime:heartbeat:receipt_escalation_worker') {
        return {
          worker: 'receipt_escalation_worker',
          workerId: 'receipt_escalation_worker_300',
          state: 'idle',
          lastSeenAt: new Date().toISOString(),
          lastStartedAt: new Date(Date.now() - 65_000).toISOString(),
          lastFinishedAt: new Date(Date.now() - 4_000).toISOString(),
          lastDurationMs: 75,
          pollIntervalMs: 60_000,
          consecutiveErrors: 0,
          lastError: null,
          details: { claimedCount: 0 },
        };
      }
      return null;
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/admin-api/acceptance/status');
      expect(result.status).toBe(200);
      expect(result.body.checks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'signal_freshness',
            status: 'pass',
            detail: expect.stringContaining('最近一次訊號統計生成於'),
          }),
        ]),
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('retries failed outbox tasks from the admin console', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('UPDATE message_outbox')) {
        return [{ id: '11' }, { id: '12' }];
      }
      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/admin-api/tasks/outbox/retry', 'POST', {
        ids: [11, 12],
        note: 'manual retry',
      });

      expect(result.status).toBe(200);
      expect(result.body.ok).toBe(true);
      expect(result.body.count).toBe(2);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("AND status = 'failed'"),
        [[11, 12]],
      );
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO user_events'),
        expect.any(Array),
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('releases stale outbox locks from the admin console', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('UPDATE message_outbox') && sql.includes("AND status = 'processing'")) {
        return [{ id: '15' }];
      }
      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/admin-api/tasks/outbox/release-stale', 'POST', {
        ids: [15, 16],
        note: 'release stale lock',
      });

      expect(result.status).toBe(200);
      expect(result.body.ok).toBe(true);
      expect(result.body.count).toBe(1);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("locked_at < now() - interval '5 minutes'"),
        [[15, 16]],
      );
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO user_events'),
        expect.any(Array),
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('acknowledges and escalates receipt tasks from the admin console', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SET opened_at = COALESCE(opened_at, now())') && sql.includes('acknowledged_at = COALESCE')) {
        return [{ id: '41', notification_id: 'notif-1' }];
      }
      if (sql.includes('SET escalation_level = escalation_level + 1')) {
        return [{ id: 42, notification_id: 'notif-2', user_id: 'user-1', trade_id: 'trade-1', source_system: 'stock', escalation_level: 2 }];
      }
      if (sql.includes('FROM message_receipts mr') && sql.includes('LEFT JOIN users u')) {
        return [{ id: 42, email: 'user@example.com', title: 'Buy signal: NVDA', body: 'Please review this trade.', notification_id: 'notif-2', trade_id: 'trade-1' }];
      }
      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const ack = await requestJson(port, '/admin-api/tasks/receipts/ack', 'POST', {
        ids: [41],
        note: 'confirmed by ops',
      });
      expect(ack.status).toBe(200);
      expect(ack.body.ok).toBe(true);
      expect(ack.body.count).toBe(1);

      const escalate = await requestJson(port, '/admin-api/tasks/receipts/escalate', 'POST', {
        ids: [42],
        note: 'manual escalation',
      });
      expect(escalate.status).toBe(200);
      expect(escalate.body.ok).toBe(true);
      expect(escalate.body.count).toBe(1);
      expect(escalate.body.queued).toBe(1);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE notifications SET is_read = true'),
        [['notif-1']],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('claims, notes, and resolves receipt follow-up tasks from the admin console', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("manual_follow_up_status = 'claimed'::receipt_follow_up_status")) {
        return [{ id: '61' }];
      }
      if (sql.includes('manual_follow_up_note = CASE') && sql.includes('RETURNING id::text, manual_follow_up_status::text')) {
        return [{ id: '61', manual_follow_up_status: 'resolved' }];
      }
      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const claim = await requestJson(port, '/admin-api/tasks/receipts/claim', 'POST', {
        ids: [61],
        action: 'claim',
        note: 'take ownership',
      });
      expect(claim.status).toBe(200);
      expect(claim.body.ok).toBe(true);
      expect(claim.body.count).toBe(1);

      const followUp = await requestJson(port, '/admin-api/tasks/receipts/follow-up', 'POST', {
        id: 61,
        note: '已电话联系用户，稍后回访。',
        resolved: true,
      });
      expect(followUp.status).toBe(200);
      expect(followUp.body.ok).toBe(true);
      expect(followUp.body.item.manual_follow_up_status).toBe('resolved');
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("manual_follow_up_status = 'claimed'::receipt_follow_up_status"),
        [[61], '79343654@qq.com'],
      );
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('manual_follow_up_note = CASE'),
        [61, true, '79343654@qq.com', true, '已电话联系用户，稍后回访。'],
      );
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO user_events'),
        expect.any(Array),
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns filtered admin audit logs for receipt follow-up workflows', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('COUNT(*)::text AS total') && sql.includes('FROM user_events')) {
        return { total: '1' };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM user_events') && sql.includes("event = 'admin_action'")) {
        return [
          {
            id: '301',
            user_id: 'admin-user',
            created_at: new Date('2026-04-01T12:30:00Z').toISOString(),
            payload: {
              actor_email: 'ops@example.com',
              actor_role: 'ops',
              action: 'receipts-follow-up',
              target_type: 'message_receipts',
              target_ids: ['61'],
              note: '已電話回訪，等待使用者回覆。',
              meta: {
                resolved: true,
                note_updated: true,
                manual_follow_up_status: 'resolved',
              },
            },
          },
        ];
      }

      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(
        port,
        '/admin-api/audit?action=receipts-follow-up&targetType=message_receipts&actorQuery=ops&targetIdQuery=61&noteQuery=%E9%9B%BB%E8%A9%B1&limit=20',
      );

      expect(result.status).toBe(200);
      expect(result.body.total).toBe(1);
      expect(result.body.filters.action).toBe('receipts-follow-up');
      expect(result.body.filters.targetType).toBe('message_receipts');
      expect(result.body.filters.actorQuery).toBe('ops');
      expect(result.body.filters.targetIdQuery).toBe('61');
      expect(result.body.filters.noteQuery).toBe('電話');
      expect(result.body.filters.limit).toBe(20);
      expect(result.body.items[0].payload.action).toBe('receipts-follow-up');
      expect(result.body.items[0].payload.target_ids).toEqual(['61']);
      expect(mockQueryOne).toHaveBeenCalledWith(
        expect.stringContaining('COUNT(*)::text AS total'),
        ['receipts-follow-up', 'message_receipts', '%ops%', '61', '%電話%'],
      );
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('jsonb_array_elements_text'),
        ['receipts-follow-up', 'message_receipts', '%ops%', '61', '%電話%', 20],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns task center outbox summary and filtered outbox tasks', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('AS outbox_pending')) {
        return {
          outbox_pending: '4',
          outbox_processing: '2',
          outbox_failed: '3',
          outbox_processed_24h: '5',
          outbox_stale_locks: '1',
          receipt_pending_ack: '7',
          receipt_overdue_ack: '2',
          receipt_acknowledged_24h: '5',
          receipt_manual_follow_up_pending: '3',
          receipt_manual_follow_up_claimed: '1',
        };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM email_queue e') || sql.includes('FROM trade_log t')) {
        return [];
      }
      if (sql.includes('FROM message_outbox mo')) {
        return [
          {
            id: '21',
            source_system: 'stock',
            user_email: 'user@example.com',
            status: 'failed',
            channels: ['push', 'email'],
            attempts: 3,
            locked_by: null,
            locked_at: null,
            last_error: 'push-timeout',
            error_category: 'timeout',
            signal_id: 'signal-1',
            trade_id: 'trade-1',
            is_stale_lock: true,
            created_at: new Date('2026-04-01T08:00:00Z').toISOString(),
            processed_at: null,
          },
        ];
      }
      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const tasks = await requestJson(port, '/admin-api/tasks');
      expect(tasks.status).toBe(200);
      expect(tasks.body.summary.pending_outbox).toBe('4');
      expect(tasks.body.summary.failed_outbox).toBe('3');
      expect(tasks.body.summary.stale_outbox).toBe('1');
      expect(tasks.body.summary.follow_up_receipts_pending).toBe('3');
      expect(tasks.body.summary.follow_up_receipts_claimed).toBe('1');

      const outbox = await requestJson(port, '/admin-api/tasks/outbox?status=processing&sourceSystem=stock&errorQuery=push&staleOnly=true&limit=10');
      expect(outbox.status).toBe(200);
      expect(outbox.body.summary.failed).toBe('3');
      expect(outbox.body.summary.stale).toBe('1');
      expect(outbox.body.total).toBe(1);
      expect(outbox.body.hasMore).toBe(false);
      expect(outbox.body.filters.status).toBe('processing');
      expect(outbox.body.filters.staleOnly).toBe(true);
      expect(outbox.body.items[0].id).toBe('21');
      expect(outbox.body.items[0].channels).toEqual(['push', 'email']);
      expect(outbox.body.items[0].error_category).toBe('timeout');
      expect(outbox.body.items[0].is_stale_lock).toBe(true);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('FROM message_outbox mo'),
        ['processing', 'stock', '%push%', 11],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns receipt task summary and filtered receipt tasks', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("extra->>'admin_role'")) {
        return { id: 'admin-user', email: '79343654@qq.com', name: 'nico', admin_role: 'super_admin' };
      }
      if (sql.includes('AS outbox_pending')) {
        return {
          outbox_pending: '4',
          outbox_processing: '2',
          outbox_failed: '3',
          outbox_processed_24h: '5',
          outbox_stale_locks: '1',
          receipt_pending_ack: '7',
          receipt_overdue_ack: '2',
          receipt_acknowledged_24h: '5',
          receipt_manual_follow_up_pending: '3',
          receipt_manual_follow_up_claimed: '1',
        };
      }
      return null;
    });

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM email_queue e') || sql.includes('FROM trade_log t')) {
        return [];
      }
      if (sql.includes('FROM message_receipts mr')) {
        return [
          {
            id: '51',
            notification_id: 'notif-51',
            user_id: 'user-51',
            user_email: 'user@example.com',
            user_name: 'nico',
            source_system: 'stock',
            message_type: 'buy_signal',
            channels: ['in_app', 'push', 'email'],
            ack_required: true,
            ack_deadline_at: new Date('2026-04-01T13:00:00Z').toISOString(),
            opened_at: null,
            acknowledged_at: null,
            last_delivery_channel: 'push',
            last_delivery_status: 'sent',
            last_delivery_error: null,
            escalation_level: 1,
            signal_id: 'signal-1',
            trade_id: 'trade-1',
            ack_status: 'overdue',
            manual_follow_up_status: 'claimed',
            manual_follow_up_assignee: 'ops@example.com',
            manual_follow_up_claimed_at: new Date('2026-04-01T11:30:00Z').toISOString(),
            manual_follow_up_note: '等待电话回访',
            manual_follow_up_updated_at: new Date('2026-04-01T11:45:00Z').toISOString(),
            created_at: new Date('2026-04-01T08:00:00Z').toISOString(),
          },
        ];
      }
      return [];
    });

    const { default: adminRouter } = await import('../routes/admin.js');
    const server = createApp(adminRouter);
    const port = (server.address() as any).port;

    try {
      const tasks = await requestJson(port, '/admin-api/tasks');
      expect(tasks.status).toBe(200);
      expect(tasks.body.summary.pending_receipts).toBe('7');
      expect(tasks.body.summary.overdue_receipts).toBe('2');
      expect(tasks.body.summary.follow_up_receipts_pending).toBe('3');
      expect(tasks.body.summary.follow_up_receipts_claimed).toBe('1');

      const receipts = await requestJson(port, '/admin-api/tasks/receipts?status=overdue&sourceSystem=stock&messageType=buy_signal&userQuery=user&followUpStatus=claimed&limit=10');
      expect(receipts.status).toBe(200);
      expect(receipts.body.summary.pending).toBe('7');
      expect(receipts.body.summary.overdue).toBe('2');
      expect(receipts.body.summary.follow_up_pending).toBe('3');
      expect(receipts.body.summary.follow_up_claimed).toBe('1');
      expect(receipts.body.total).toBe(1);
      expect(receipts.body.hasMore).toBe(false);
      expect(receipts.body.filters.status).toBe('overdue');
      expect(receipts.body.filters.followUpStatus).toBe('claimed');
      expect(receipts.body.items[0].id).toBe('51');
      expect(receipts.body.items[0].ack_status).toBe('overdue');
      expect(receipts.body.items[0].manual_follow_up_status).toBe('claimed');
      expect(receipts.body.items[0].manual_follow_up_assignee).toBe('ops@example.com');
      expect(receipts.body.items[0].channels).toEqual(['in_app', 'push', 'email']);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('FROM message_receipts mr'),
        ['stock', 'buy_signal', '%user%', 'claimed', 11],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
