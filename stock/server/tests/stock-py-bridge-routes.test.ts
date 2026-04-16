import express from 'express';
import http from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';

async function requestJson(
  port: number,
  path: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
  } = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const rawBody = options.body === undefined ? null : JSON.stringify(options.body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: rawBody
          ? {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(rawBody),
          }
          : undefined,
      },
      res => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { raw += chunk; });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: raw ? JSON.parse(raw) : null,
          });
        });
      },
    );

    req.on('error', reject);
    if (rawBody) req.write(rawBody);
    req.end();
  });
}

describe('stock-py bridge routes', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn());
    vi.doMock('../db/pool.js', () => ({
      checkDbHealth: vi.fn().mockResolvedValue(true),
    }));
    vi.doMock('../core/cache.js', () => ({
      checkRedisHealth: vi.fn().mockResolvedValue(true),
    }));
    vi.doMock('../core/bridgeState.js', () => ({
      getAlertCount: vi.fn(() => 0),
    }));
  });

  it('proxies paper account payloads from stock-py', async () => {
    (fetch as any).mockResolvedValue({
      status: 200,
      ok: true,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ account_id: 'paper-main', equity: 101234.56, positions: [] }),
    });

    const { default: router } = await import('../routes/stockPyBridge.js');
    const app = express();
    app.use(express.json());
    app.use('/integrations', router);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/integrations/paper-account');
      expect(result.status).toBe(200);
      expect(result.body.account_id).toBe('paper-main');
      expect((fetch as any).mock.calls[0][0]).toContain('/v1/paper-account');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('falls back to the legacy stock-py base url when the primary paper account route is unavailable', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        status: 404,
        ok: false,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ detail: 'Not Found' }),
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ account_id: 'paper-fallback', equity: 95234.12, positions: [] }),
      });

    const { default: router } = await import('../routes/stockPyBridge.js');
    const app = express();
    app.use(express.json());
    app.use('/integrations', router);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/integrations/paper-account');
      expect(result.status).toBe(200);
      expect(result.body.account_id).toBe('paper-fallback');
      expect((fetch as any).mock.calls[0][0]).toContain('http://127.0.0.1:8000/v1/paper-account');
      expect((fetch as any).mock.calls[1][0]).toContain('http://127.0.0.1:8012/v1/paper-account');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('forwards promotion query parameters and surfaces upstream failures', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify([{ strategy_name: 'trend_continuation', timeframe: '4h' }]),
      })
      .mockRejectedValueOnce(new Error('connect timeout'));

    const { default: router } = await import('../routes/stockPyBridge.js');
    const app = express();
    app.use(express.json());
    app.use('/integrations', router);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const okResult = await requestJson(port, '/integrations/strategy-incubation/promotions?timeframe=4h&limit=3');
      expect(okResult.status).toBe(200);
      expect(okResult.body[0].strategy_name).toBe('trend_continuation');
      expect((fetch as any).mock.calls[0][0]).toContain('timeframe=4h');
      expect((fetch as any).mock.calls[0][0]).toContain('limit=3');

      const failedResult = await requestJson(port, '/integrations/factor-snapshots/AAPL');
      expect(failedResult.status).toBe(502);
      expect(failedResult.body.error).toBe('stock_py_bridge_unavailable');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('proxies tradingagents feedback list and submit requests', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify([{ review_id: 'TA-1', feedback_type: 'follow' }]),
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ review_id: 'TA-1', feedback_type: 'watch', notes: 'Need confirmation.' }),
      });

    const { default: router } = await import('../routes/stockPyBridge.js');
    const app = express();
    app.use(express.json());
    app.use('/integrations', router);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const listResult = await requestJson(port, '/integrations/tradingagents/reviews/TA-1/feedback?limit=5');
      expect(listResult.status).toBe(200);
      expect(listResult.body[0].feedback_type).toBe('follow');
      expect((fetch as any).mock.calls[0][0]).toContain('/v1/tradingagents/reviews/TA-1/feedback');
      expect((fetch as any).mock.calls[0][0]).toContain('limit=5');

      const createResult = await requestJson(
        port,
        '/integrations/tradingagents/reviews/TA-1/feedback',
        {
          method: 'POST',
          body: {
            feedback_type: 'watch',
            notes: 'Need confirmation.',
          },
        },
      );
      expect(createResult.status).toBe(200);
      expect(createResult.body.feedback_type).toBe('watch');
      expect((fetch as any).mock.calls[1][0]).toContain('/v1/tradingagents/reviews/TA-1/feedback');
      expect((fetch as any).mock.calls[1][1]).toMatchObject({
        method: 'POST',
      });
      expect(JSON.parse((fetch as any).mock.calls[1][1].body)).toEqual({
        feedback_type: 'watch',
        notes: 'Need confirmation.',
      });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('merges local stock status with stock-py integration snapshot', async () => {
    (fetch as any).mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({
        generated_at: '2026-04-15T12:00:00Z',
        projects: [
          { key: 'stock_py', label: 'stock-py', status: 'healthy', role: '控制平面主脑', mode: 'online', configured: true, detail: 'ready', updated_at: '2026-04-15T12:00:00Z', meta: {} },
          { key: 'vnpy', label: 'vnpy', status: 'paper', role: '因子工厂 + 执行平面', mode: 'hybrid', configured: true, detail: 'paper mode', updated_at: '2026-04-15T12:00:00Z', meta: {} },
        ],
      }),
    });

    const { default: router } = await import('../routes/stockPyBridge.js');
    const app = express();
    app.use(express.json());
    app.use('/integrations', router);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/integrations/status');
      expect(result.status).toBe(200);
      expect(result.body.projects[0].key).toBe('stock');
      expect(result.body.projects[1].key).toBe('stock_py');
      expect(result.body.projects[2].status).toBe('paper');
      expect((fetch as any).mock.calls[0][0]).toContain('/v1/integrations/status');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('falls back to the legacy stock-py integration snapshot when the primary upstream is stale', async () => {
    (fetch as any)
      .mockResolvedValueOnce({
        status: 404,
        ok: false,
        headers: { get: () => 'application/json' },
        json: async () => ({ detail: 'Not Found' }),
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({
          generated_at: '2026-04-16T05:00:00Z',
          projects: [
            { key: 'stock_py', label: 'stock-py', status: 'healthy', role: '控制平面主脑', mode: 'online', configured: true, detail: 'fresh local repo server', updated_at: '2026-04-16T05:00:00Z', meta: {} },
          ],
        }),
      });

    const { default: router } = await import('../routes/stockPyBridge.js');
    const app = express();
    app.use(express.json());
    app.use('/integrations', router);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/integrations/status');
      expect(result.status).toBe(200);
      expect(result.body.projects[0].key).toBe('stock');
      expect(result.body.projects[1].key).toBe('stock_py');
      expect(result.body.projects[1].status).toBe('healthy');
      expect((fetch as any).mock.calls[0][0]).toContain('http://127.0.0.1:8000/v1/integrations/status');
      expect((fetch as any).mock.calls[1][0]).toContain('http://127.0.0.1:8012/v1/integrations/status');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
