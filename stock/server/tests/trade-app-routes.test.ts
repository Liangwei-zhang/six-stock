import express from 'express';
import http from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();
const mockQueryOne = vi.fn();

vi.mock('../middleware/authMiddleware.js', () => ({
  authMiddleware: (req: any, _res: any, next: () => void) => {
    req.userId = 'user-1';
    next();
  },
}));

vi.mock('../db/pool.js', () => ({
  query: mockQuery,
  queryOne: mockQueryOne,
  transaction: async (fn: (client: { query: typeof mockQuery }) => Promise<void>) => {
    await fn({ query: mockQuery });
  },
}));

vi.mock('../core/config.js', () => ({
  config: {
    TRADE_LINK_SECRET: 'test-trade-secret',
  },
}));

function createTrade(id: string, symbol: string) {
  return {
    id,
    user_id: 'user-1',
    symbol,
    action: 'buy',
    suggested_shares: '10',
    suggested_price: '150',
    suggested_amount: '1500',
    status: 'pending',
    link_token: `${id}-token`,
    link_sig: `${id}-sig`,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    extra: {},
  };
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
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

describe('trade app routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    const trades: Record<string, ReturnType<typeof createTrade>> = {
      'trade-1': createTrade('trade-1', 'AAPL'),
      'trade-2': createTrade('trade-2', 'NVDA'),
      'trade-3': createTrade('trade-3', 'MSFT'),
    };

    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("UPDATE trade_log SET status = 'ignored'")) {
        trades[String(params?.[0])].status = 'ignored';
        return [];
      }

      if (sql.includes('UPDATE trade_log SET') && sql.includes('actual_shares')) {
        trades[String(params?.[0])].status = String(params?.[1]);
        return [];
      }

      return [];
    });

    mockQueryOne.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT * FROM trade_log WHERE id = $1 AND user_id = $2')) {
        const trade = trades[String(params?.[0])];
        return trade?.user_id === params?.[1] ? trade : null;
      }

      if (sql.includes('SELECT shares, extra FROM user_portfolio')) {
        return { shares: '10', extra: {} };
      }

      return null;
    });
  });

  it('returns authenticated trade info for app deep links', async () => {
    const { default: tradeRouter } = await import('../routes/trade.js');
    const app = express();
    app.use(express.json());
    app.use('/api/trade', tradeRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const response = await requestJson(port, '/api/trade/trade-1/app-info');

      expect(response.status).toBe(200);
      expect(response.body.trade.id).toBe('trade-1');
      expect(response.body.trade.symbol).toBe('AAPL');
      expect(response.body.trade.status).toBe('pending');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('confirms and ignores authenticated trade suggestions', async () => {
    const { default: tradeRouter } = await import('../routes/trade.js');
    const app = express();
    app.use(express.json());
    app.use('/api/trade', tradeRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const confirm = await requestJson(port, '/api/trade/trade-1/app-confirm', 'POST');
      expect(confirm.status).toBe(200);
      expect(confirm.body.message).toBe('Trade confirmed');

      const ignore = await requestJson(port, '/api/trade/trade-2/app-ignore', 'POST');
      expect(ignore.status).toBe(200);
      expect(ignore.body.message).toBe('Trade ignored');
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE message_receipts'),
        ['trade-1', 'user-1'],
      );
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE message_receipts'),
        ['trade-2', 'user-1'],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('records authenticated adjusted execution data', async () => {
    const { default: tradeRouter } = await import('../routes/trade.js');
    const app = express();
    app.use(express.json());
    app.use('/api/trade', tradeRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const adjust = await requestJson(port, '/api/trade/trade-3/app-adjust', 'POST', {
        actual_shares: 8,
        actual_price: 149.5,
      });

      expect(adjust.status).toBe(200);
      expect(adjust.body.message).toBe('Actual execution recorded');
      expect(adjust.body.actual_amount).toBe(1196);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE message_receipts'),
        ['trade-3', 'user-1'],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});