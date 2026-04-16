import express from 'express';
import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();
const mockQueryOne = vi.fn();
const mockUpsertProjection = vi.fn();

function createApp(router: express.Router) {
  const app = express();
  app.use(express.json());
  app.use('/internal/integrations/tradingagents', router);
  return app.listen(0);
}

async function requestJson(
  port: number,
  path: string,
  method: 'GET' | 'POST' = 'GET',
  body?: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(headers ?? {}),
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: raw ? JSON.parse(raw) : null,
          });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function createRecordRow(overrides: Record<string, unknown> = {}) {
  return {
    request_id: 'scanner:candidate:nvda:2026-04-04:buy-review',
    job_id: 'job-1',
    ticker: 'NVDA',
    analysis_date: '2026-04-04',
    trigger_type: 'candidate',
    trigger_context: { combinedScore: 31.2 },
    submitted_at: '2026-04-04T10:00:00Z',
    last_polled_at: null,
    last_webhook_received_at: null,
    tradingagents_status: 'queued',
    final_action: null,
    decision_summary: null,
    error_code: null,
    error_message: null,
    report_uri: null,
    result_uri: null,
    result_payload: null,
    attempt_count: 0,
    started_at: null,
    finished_at: null,
    duration_ms: null,
    is_delayed: false,
    delayed_at: null,
    created_at: '2026-04-04T10:00:00Z',
    updated_at: '2026-04-04T10:00:00Z',
    ...overrides,
  };
}

async function loadWebhookRouter() {
  vi.resetModules();
  vi.doMock('../core/config.js', () => ({
    config: {
      NODE_ENV: 'production',
      TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN: 'hook-token',
    },
  }));
  vi.doMock('../services/tradingAgentsRepository.js', () => ({
    upsertTradingAgentsProjection: mockUpsertProjection,
  }));

  return import('../routes/tradingAgentsWebhook.js');
}

async function loadTradingAgentsServices() {
  vi.resetModules();
  vi.doMock('../db/pool.js', () => ({
    query: mockQuery,
    queryOne: mockQueryOne,
  }));
  vi.doMock('../core/config.js', () => ({
    config: {
      TRADINGAGENTS_SERVICE_ENABLED: 'true',
      TRADINGAGENTS_SERVICE_BASE_URL: 'http://tradingagents.local',
      TRADINGAGENTS_SERVICE_AUTH_TOKEN: 'service-token',
      TRADINGAGENTS_SERVICE_TIMEOUT_MS: 5000,
      TRADINGAGENTS_SERVICE_POLL_BATCH_SIZE: 25,
      TRADINGAGENTS_SERVICE_POLL_INTERVAL_MS: 30000,
      TRADINGAGENTS_SERVICE_POLL_DRAIN_INTERVAL_MS: 5000,
      TRADINGAGENTS_SERVICE_POLL_TIMEOUT_MINUTES: 30,
      TRADINGAGENTS_SERVICE_SELECTED_ANALYSTS: 'market,social,news,fundamentals',
      TRADINGAGENTS_SERVICE_LLM_PROVIDER: 'openai',
      TRADINGAGENTS_SERVICE_DEEP_MODEL: 'gpt-5.4',
      TRADINGAGENTS_SERVICE_QUICK_MODEL: 'gpt-5.4-mini',
    },
    tradingAgentsServiceEnabled: true,
  }));

  const orchestrator = await import('../services/tradingAgentsOrchestrator.js');
  const polling = await import('../services/tradingAgentsPolling.js');
  return { orchestrator, polling };
}

describe('TradingAgents integration', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQueryOne.mockReset();
    mockUpsertProjection.mockReset();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    vi.doUnmock('../db/pool.js');
    vi.doUnmock('../core/config.js');
    vi.doUnmock('../services/tradingAgentsRepository.js');
  });

  it('submits a TradingAgents job and persists the accepted mapping', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      text: async () => JSON.stringify({
        job_id: 'job-1',
        request_id: 'scanner:candidate:nvda:2026-04-04:buy-review',
        status: 'queued',
        ticker: 'NVDA',
        analysis_date: '2026-04-04',
        selected_analysts: ['market', 'social', 'news', 'fundamentals'],
        attempt_count: 0,
        created_at: '2026-04-04T10:00:00Z',
        started_at: null,
        finished_at: null,
        duration_ms: null,
        error: null,
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    mockQueryOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(createRecordRow());

    const { orchestrator } = await loadTradingAgentsServices();
    const result = await orchestrator.submitTradingAgentsAnalysisRequest({
      source: 'scanner',
      triggerType: 'candidate',
      ticker: 'NVDA',
      analysisDate: '2026-04-04',
      runId: 'buy-review',
      triggerContext: { combinedScore: 31.2, strategyId: 'smc-pro' },
    });

    expect(result).toEqual({
      status: 'accepted',
      requestId: 'scanner:candidate:nvda:2026-04-04:buy-review',
      jobId: 'job-1',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://tradingagents.local/jobs');
    const init = fetchMock.mock.calls[0]?.[1] as { body?: string };
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      request_id: 'scanner:candidate:nvda:2026-04-04:buy-review',
      ticker: 'NVDA',
      analysis_date: '2026-04-04',
      selected_analysts: ['market', 'social', 'news', 'fundamentals'],
      debug: false,
      config_overrides: {
        llm_provider: 'openai',
        deep_think_llm: 'gpt-5.4',
        quick_think_llm: 'gpt-5.4-mini',
      },
    });
  });

  it('reconciles terminal TradingAgents results via polling without blocking on non-terminal state', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        request_id: 'scanner:candidate:nvda:2026-04-04:buy-review',
        job_id: 'job-1',
        ticker: 'NVDA',
        analysis_date: '2026-04-04',
        tradingagents_status: 'succeeded',
        final_action: 'BUY',
        decision_summary: 'Momentum and sentiment aligned.',
        error_code: null,
        error_message: null,
        report_uri: 'http://tradingagents.local/reports/nvda-buy-review',
        result_uri: 'http://tradingagents.local/results/nvda-buy-review',
        youtube_video_id: 'yt-nvda-buy-review',
        youtube_url: 'https://youtu.be/yt-nvda-buy-review',
        result_payload: {
          final_decision: 'BUY',
        },
        started_at: '2026-04-04T10:00:01Z',
        finished_at: '2026-04-04T10:00:04Z',
        duration_ms: 3000,
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM tradingagents_analysis_records') && sql.includes("WHERE tradingagents_status IN ('queued', 'running')")) {
        return [createRecordRow({ submitted_at: new Date().toISOString() })];
      }
      return [];
    });
    mockQueryOne.mockResolvedValueOnce(createRecordRow({
      tradingagents_status: 'succeeded',
      final_action: 'BUY',
      decision_summary: 'Momentum and sentiment aligned.',
      report_uri: 'http://tradingagents.local/reports/nvda-buy-review',
      result_uri: 'http://tradingagents.local/results/nvda-buy-review',
      youtube_video_id: 'yt-nvda-buy-review',
      youtube_url: 'https://youtu.be/yt-nvda-buy-review',
      result_payload: { final_decision: 'BUY' },
      attempt_count: 1,
      started_at: '2026-04-04T10:00:01Z',
      finished_at: '2026-04-04T10:00:04Z',
      duration_ms: 3000,
    }));

    const { polling } = await loadTradingAgentsServices();
    const summary = await polling.processTradingAgentsPollingBatch();

    expect(summary).toEqual({
      skipped: false,
      polledCount: 1,
      terminalCount: 1,
      delayedCount: 0,
      anomalousCount: 0,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('http://tradingagents.local/jobs/by-request/scanner%3Acandidate%3Anvda%3A2026-04-04%3Abuy-review/stock-result?include_full_result_payload=false'),
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer service-token' }) }),
    );
    const params = mockQueryOne.mock.calls[0]?.[1] as unknown[];
    expect(params?.[12]).toBe('http://tradingagents.local/reports/nvda-buy-review');
    expect(params?.[13]).toBe('http://tradingagents.local/results/nvda-buy-review');
    expect(params?.[14]).toBe('yt-nvda-buy-review');
    expect(params?.[15]).toBe('https://youtu.be/yt-nvda-buy-review');
    expect(params?.[17]).toBe(0);
    expect(params?.[21]).toBeNull();
  });

  it('accepts authenticated TradingAgents terminal webhooks and persists the projection', async () => {
    mockUpsertProjection.mockResolvedValue(createRecordRow({
      tradingagents_status: 'succeeded',
      final_action: 'BUY',
    }));

    const { default: webhookRouter } = await loadWebhookRouter();
    const server = createApp(webhookRouter);
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      const unauthorized = await requestJson(
        port,
        '/internal/integrations/tradingagents/job-terminal',
        'POST',
        {
          event: 'job_terminal',
          projection: {
            request_id: 'scanner:candidate:nvda:2026-04-04:buy-review',
            job_id: 'job-1',
            ticker: 'NVDA',
            analysis_date: '2026-04-04',
            tradingagents_status: 'succeeded',
          },
        },
        {
          'X-TradingAgents-Event': 'job_terminal',
        },
      );
      expect(unauthorized.status).toBe(401);

      const accepted = await requestJson(
        port,
        '/internal/integrations/tradingagents/job-terminal',
        'POST',
        {
          event: 'job_terminal',
          delivered_at: '2026-04-04T10:15:07Z',
          projection: {
            request_id: 'scanner:candidate:nvda:2026-04-04:buy-review',
            job_id: 'job-1',
            ticker: 'NVDA',
            analysis_date: '2026-04-04',
            tradingagents_status: 'succeeded',
            final_action: 'BUY',
            decision_summary: 'Analysts aligned on improving momentum and sentiment.',
            report_uri: 'http://tradingagents.local/reports/nvda-webhook',
            result_uri: 'http://tradingagents.local/results/nvda-webhook',
            youtube_video_id: 'yt-nvda-webhook',
            youtube_url: 'https://youtu.be/yt-nvda-webhook',
            result_payload: {
              final_decision: 'BUY',
            },
          },
        },
        {
          Authorization: 'Bearer hook-token',
          'X-TradingAgents-Event': 'job_terminal',
        },
      );

      expect(accepted.status).toBe(202);
      expect(mockUpsertProjection).toHaveBeenCalledWith(
        expect.objectContaining({
          request_id: 'scanner:candidate:nvda:2026-04-04:buy-review',
          job_id: 'job-1',
          ticker: 'NVDA',
          tradingagents_status: 'succeeded',
          final_action: 'BUY',
          report_uri: 'http://tradingagents.local/reports/nvda-webhook',
          result_uri: 'http://tradingagents.local/results/nvda-webhook',
          youtube_video_id: 'yt-nvda-webhook',
          youtube_url: 'https://youtu.be/yt-nvda-webhook',
        }),
        {
          source: 'webhook',
          observedAt: '2026-04-04T10:15:07Z',
        },
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});