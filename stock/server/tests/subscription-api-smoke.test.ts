import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();
const mockQueryOne = vi.fn();
const mockGenerateCode = vi.fn(() => '123456');
const mockSaveEmailCode = vi.fn();
const mockConsumeCodeRateLimit = vi.fn(async () => ({ limited: false, retryAfter: 60 }));
const mockGetLatestActiveEmailCode = vi.fn(async () => null);
const mockSendVerificationCode = vi.fn(async () => ({ devCode: '123456' }));
const mockAllowsDevVerificationCode = vi.fn(() => true);
const mockMarkActiveSymbolsDirty = vi.fn(async () => undefined);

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

vi.mock('../services/userService.js', () => ({
  generateCode: mockGenerateCode,
  saveEmailCode: mockSaveEmailCode,
  verifyEmailCode: vi.fn(),
  upsertUser: vi.fn(),
  createSession: vi.fn(),
  revokeSession: vi.fn(),
  consumeCodeRateLimit: mockConsumeCodeRateLimit,
  getLatestActiveEmailCode: mockGetLatestActiveEmailCode,
}));

vi.mock('../services/emailService.js', () => ({
  sendVerificationCode: mockSendVerificationCode,
  allowsDevVerificationCode: mockAllowsDevVerificationCode,
}));

vi.mock('../services/activeSymbols.js', () => ({
  markActiveSymbolsDirty: mockMarkActiveSymbolsDirty,
}));

vi.mock('../core/cache.js', () => ({
  delCache: vi.fn(),
  cacheWithLock: vi.fn(),
  redis: {
    status: 'end',
  },
}));

vi.mock('../core/config.js', () => ({
  config: {
    TRADE_LINK_SECRET: 'test-trade-secret',
  },
}));

function createTrade(
  id: string,
  symbol: string,
  overrides: Record<string, unknown> = {},
) {
  const userId = typeof overrides.user_id === 'string' ? overrides.user_id : 'user-1';
  const action = typeof overrides.action === 'string' ? overrides.action : 'buy';
  const linkToken = typeof overrides.link_token === 'string' ? overrides.link_token : `${id}-token`;
  const linkSig = typeof overrides.link_sig === 'string'
    ? overrides.link_sig
    : crypto.createHmac('sha256', 'test-trade-secret')
      .update(`${linkToken}:${userId}:${symbol}`)
      .digest('hex');

  return {
    id,
    user_id: userId,
    symbol,
    action,
    suggested_shares: '10',
    suggested_price: '150',
    suggested_amount: '1500',
    status: 'pending',
    link_token: linkToken,
    link_sig: linkSig,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    extra: {},
    ...overrides,
    user_id: userId,
    action,
    link_token: linkToken,
    link_sig: linkSig,
  };
}

async function requestJson(
  port: number,
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET',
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

describe('subscription api smoke', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConsumeCodeRateLimit.mockResolvedValue({ limited: false, retryAfter: 60 });
    mockGetLatestActiveEmailCode.mockResolvedValue(null);
    mockAllowsDevVerificationCode.mockReturnValue(true);
  });

  it('covers login + watchlist + portfolio + notifications + trade info paths', async () => {
    let userExtra: Record<string, unknown> | null = null;

    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM user_watchlist')) return [];
      if (sql.includes('FROM user_portfolio')) return [];
      if (sql.includes('FROM notifications')) return [];
      if (sql.includes('FROM push_subscriptions')) return [];
      if (sql.includes('UPDATE users') && sql.includes('SET extra = $2::jsonb')) {
        userExtra = typeof params?.[1] === 'string'
          ? JSON.parse(params[1] as string)
          : ((params?.[1] as Record<string, unknown> | null) ?? null);
        return [];
      }
      return [];
    });

    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes('AS portfolio_value') && sql.includes('AS portfolio_items') && sql.includes('AS watchlist_total')) {
        return {
          name: 'Test User',
          email: '79343654@qq.com',
          plan: 'free',
          locale: 'zh-TW',
          timezone: 'Asia/Taipei',
          extra: userExtra,
          total_capital: '50000',
          currency: 'USD',
          portfolio_value: '0',
          portfolio_count: '0',
          portfolio_items: [],
          watchlist_total: '1',
          watchlist_notify_enabled: '1',
          push_device_count: '0',
        };
      }
      if (sql.includes('FROM users u') && sql.includes('LEFT JOIN user_account ua ON ua.user_id = u.id')) {
        return {
          name: 'Test User',
          email: '79343654@qq.com',
          plan: 'free',
          locale: 'zh-TW',
          timezone: 'Asia/Taipei',
          extra: userExtra,
          total_capital: '50000',
          currency: 'USD',
        };
      }
      if (sql.includes('AS watchlist_total') && sql.includes('AS watchlist_notify_enabled') && sql.includes('AS push_device_count') && !sql.includes('AS portfolio_count')) {
        return {
          watchlist_total: '1',
          watchlist_notify_enabled: '1',
          push_device_count: '0',
        };
      }
      if (sql.includes('AS portfolio_count') && sql.includes('AS push_device_count')) {
        return {
          watchlist_total: '1',
          watchlist_notify_enabled: '1',
          portfolio_count: '0',
          push_device_count: '0',
        };
      }
      if (sql.includes('INSERT INTO push_subscriptions')) {
        return {
          id: 'push-1',
          device_id: 'device-1',
          endpoint: 'https://push.example.com/subscriptions/1',
          provider: 'webpush',
          is_active: true,
          last_seen_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        };
      }
      if (sql.includes('UPDATE push_subscriptions')) {
        return {
          id: 'push-1',
          device_id: 'device-1',
        };
      }
      if (sql.includes('SELECT * FROM trade_log WHERE id = $1')) {
        return createTrade('trade-1', 'AAPL', { link_token: 'token-1' });
      }
      return null;
    });

    const { default: authRouter } = await import('../routes/auth.js');
  const { default: accountRouter } = await import('../routes/account.js');
    const { default: watchlistRouter } = await import('../routes/watchlist.js');
    const { default: portfolioRouter } = await import('../routes/portfolio.js');
    const { default: notificationRouter } = await import('../routes/notification.js');
    const { default: tradeRouter } = await import('../routes/trade.js');

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
  app.use('/api/account', accountRouter);
    app.use('/api/watchlist', watchlistRouter);
    app.use('/api/portfolio', portfolioRouter);
    app.use('/api/notifications', notificationRouter);
    app.use('/api/trade', tradeRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const login = await requestJson(port, '/api/auth/send-code', 'POST', { email: '79343654@qq.com' });
      expect(login.status).toBe(200);
      expect(mockGenerateCode).toHaveBeenCalledTimes(1);
      expect(mockSendVerificationCode).toHaveBeenCalledWith(
        '79343654@qq.com',
        '123456',
        { allowDevFallback: true },
      );

      const watchlist = await requestJson(port, '/api/watchlist');
      expect(watchlist.status).toBe(200);
      expect(Array.isArray(watchlist.body)).toBe(true);

      const portfolio = await requestJson(port, '/api/portfolio');
      expect(portfolio.status).toBe(200);
      expect(Array.isArray(portfolio.body)).toBe(true);

      const account = await requestJson(port, '/api/account');
      expect(account.status).toBe(200);
      expect(account.body.account.totalCapital).toBe(50000);
      expect(account.body.subscription.status).toBe('active');
      expect(account.body.watchlist.total).toBe(1);

      const accountProfile = await requestJson(port, '/api/account/profile');
      expect(accountProfile.status).toBe(200);
      expect(accountProfile.body.account.totalCapital).toBe(50000);
      expect(accountProfile.body.user.email).toBe('79343654@qq.com');

      const notifications = await requestJson(port, '/api/notifications?page=1&limit=20');
      expect(notifications.status).toBe(200);
      expect(notifications.body.total).toBe(0);
      expect(notifications.body.hasMore).toBe(false);

      const pushSubscriptions = await requestJson(port, '/api/notifications/push-subscriptions');
      expect(pushSubscriptions.status).toBe(200);
      expect(Array.isArray(pushSubscriptions.body)).toBe(true);

      const registerPush = await requestJson(port, '/api/notifications/push-subscriptions', 'POST', {
        device_id: 'device-1',
        endpoint: 'https://push.example.com/subscriptions/1',
        provider: 'webpush',
      });
      expect(registerPush.status).toBe(201);
      expect(registerPush.body.device_id).toBe('device-1');

      const deletePush = await new Promise<{ status: number; body: any }>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: '/api/notifications/push-subscriptions/device-1',
            method: 'DELETE',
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
        req.end();
      });
      expect(deletePush.status).toBe(200);
      expect(deletePush.body.deviceId).toBe('device-1');

      const startSubscription = await requestJson(port, '/api/account/start-subscription', 'POST', {
        allow_empty_portfolio: true,
        account: {
          total_capital: 50000,
          currency: 'USD',
        },
        watchlist: [
          {
            symbol: 'AAPL',
            notify: true,
            min_score: 70,
          },
        ],
        portfolio: [
          {
            symbol: 'AAPL',
            shares: 10,
            avg_cost: 150,
            target_profit: 0.15,
            stop_loss: 0.08,
            notify: true,
          },
        ],
      });
      expect(startSubscription.status).toBe(200);
      expect(startSubscription.body.subscription.status).toBe('active');
      expect(startSubscription.body.subscription.lastSyncReason).toBe('manual-start');
      expect(startSubscription.body.subscription.checklist.watchlistCount).toBe(1);
      expect(startSubscription.body.subscription.checklist.portfolioCount).toBe(1);
      expect(userExtra?.subscription).toEqual(expect.objectContaining({
        status: 'active',
        last_sync_reason: 'manual-start',
        snapshot: expect.objectContaining({
          total_capital: 50000,
          currency: 'USD',
          watchlist_count: 1,
          portfolio_count: 1,
          watchlist: [
            expect.objectContaining({ symbol: 'AAPL', notify: true, min_score: 70 }),
          ],
          portfolio: [
            expect.objectContaining({
              symbol: 'AAPL',
              shares: 10,
              avg_cost: 150,
              total_capital: 1500,
              target_profit: 0.15,
              stop_loss: 0.08,
              notify: true,
            }),
          ],
        }),
      }));
      expect(mockQuery.mock.calls.some(call => String(call[0]).includes('INSERT INTO user_account'))).toBe(true);
      expect(mockQuery.mock.calls.some(call => String(call[0]).includes('INSERT INTO user_watchlist'))).toBe(true);
      expect(mockQuery.mock.calls.some(call => String(call[0]).includes('INSERT INTO user_portfolio'))).toBe(true);
      expect(mockMarkActiveSymbolsDirty).toHaveBeenCalledTimes(1);

      const tradeInfo = await requestJson(port, '/api/trade/trade-1/info?t=token-1');
      expect(tradeInfo.status).toBe(200);
      expect(tradeInfo.body.trade.symbol).toBe('AAPL');
      expect(tradeInfo.body.trade.status).toBe('pending');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns retryAfter and local devCode when login resend is cooling down', async () => {
    mockConsumeCodeRateLimit.mockResolvedValue({ limited: true, retryAfter: 42 });
    mockGetLatestActiveEmailCode.mockResolvedValue('654321');
    mockAllowsDevVerificationCode.mockReturnValue(true);

    const { default: authRouter } = await import('../routes/auth.js');
    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const login = await requestJson(port, '/api/auth/send-code', 'POST', { email: '79343654@qq.com' });
      expect(login.status).toBe(429);
      expect(login.body.cooldownType).toBe('email');
      expect(login.body.retryAfter).toBe(42);
      expect(login.body.devCode).toBe('654321');
      expect(String(login.body.error)).toContain('42');
      expect(mockSaveEmailCode).not.toHaveBeenCalled();
      expect(mockSendVerificationCode).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('updates an existing portfolio position via POST even when user is at plan limit', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO symbols')) return [];
      return [];
    });

    mockQueryOne.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM user_portfolio') && sql.includes('BTRIM(symbol)')) {
        return { id: 'portfolio-1' };
      }
      if (sql.includes('UPDATE user_portfolio')) {
        return {
          id: 'portfolio-1',
          symbol: params?.[2],
          shares: params?.[3],
          avg_cost: params?.[4],
          total_capital: params?.[5],
          target_profit: params?.[6],
          stop_loss: params?.[7],
          notify: params?.[8],
          notes: params?.[9],
        };
      }
      if (sql.includes('SELECT COUNT(*) as count FROM user_portfolio')) {
        return { count: '3' };
      }
      if (sql.includes('SELECT plan FROM users')) {
        return { plan: 'free' };
      }
      return null;
    });

    const { default: portfolioRouter } = await import('../routes/portfolio.js');
    const app = express();
    app.use(express.json());
    app.use('/api/portfolio', portfolioRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const response = await requestJson(port, '/api/portfolio', 'POST', {
        symbol: ' aapl ',
        shares: 10,
        avg_cost: 150,
        target_profit: 0.15,
        stop_loss: 0.08,
        notify: true,
        notes: null,
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual(expect.objectContaining({
        id: 'portfolio-1',
        symbol: 'AAPL',
        shares: 10,
        notes: null,
      }));

      expect(mockQueryOne.mock.calls.some(call => String(call[0]).includes('UPDATE user_portfolio'))).toBe(true);
      expect(mockQueryOne.mock.calls.some(call => String(call[0]).includes('SELECT COUNT(*) as count FROM user_portfolio'))).toBe(false);
      expect(mockQueryOne.mock.calls.some(call => String(call[0]).includes('SELECT plan FROM users'))).toBe(false);
      expect(mockMarkActiveSymbolsDirty).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('updates an existing watchlist item via POST even when user is at plan limit', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO symbols')) return [];
      return [];
    });

    mockQueryOne.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM user_watchlist') && sql.includes('BTRIM(symbol)')) {
        return { id: 'watch-1' };
      }
      if (sql.includes('UPDATE user_watchlist')) {
        return {
          id: 'watch-1',
          symbol: params?.[2],
          notify: params?.[3],
          min_score: params?.[4],
        };
      }
      if (sql.includes('SELECT COUNT(*) as count FROM user_watchlist')) {
        return { count: '5' };
      }
      if (sql.includes('SELECT plan FROM users')) {
        return { plan: 'free' };
      }
      return null;
    });

    const { default: watchlistRouter } = await import('../routes/watchlist.js');
    const app = express();
    app.use(express.json());
    app.use('/api/watchlist', watchlistRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const response = await requestJson(port, '/api/watchlist', 'POST', {
        symbol: ' goog ',
        notify: true,
        min_score: '65',
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual(expect.objectContaining({
        id: 'watch-1',
        symbol: 'GOOG',
        notify: true,
        min_score: 65,
      }));

      expect(mockQueryOne.mock.calls.some(call => String(call[0]).includes('UPDATE user_watchlist'))).toBe(true);
      expect(mockQueryOne.mock.calls.some(call => String(call[0]).includes('SELECT COUNT(*) as count FROM user_watchlist'))).toBe(false);
      expect(mockQueryOne.mock.calls.some(call => String(call[0]).includes('SELECT plan FROM users'))).toBe(false);
      expect(mockMarkActiveSymbolsDirty).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('uses persisted watchlist and portfolio when start-subscription omits snapshot arrays', async () => {
    let userExtra: Record<string, unknown> | null = null;

    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM user_watchlist') && sql.includes('ORDER BY created_at DESC')) {
        return [{
          symbol: 'AAPL',
          notify: true,
          min_score: '70',
        }];
      }
      if (sql.includes('FROM user_portfolio') && sql.includes('ORDER BY updated_at DESC')) {
        return [{
          symbol: 'AAPL',
          shares: '10',
          avg_cost: '150',
          target_profit: '0.15',
          stop_loss: '0.08',
          notify: true,
          notes: null,
        }];
      }
      if (sql.includes('UPDATE users') && sql.includes('SET extra = $2::jsonb')) {
        userExtra = typeof params?.[1] === 'string'
          ? JSON.parse(params[1] as string)
          : ((params?.[1] as Record<string, unknown> | null) ?? null);
        return [];
      }
      return [];
    });

    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM users u') && sql.includes('LEFT JOIN user_account ua ON ua.user_id = u.id')) {
        return {
          name: 'Test User',
          email: '79343654@qq.com',
          plan: 'free',
          locale: 'zh-TW',
          timezone: 'Asia/Taipei',
          extra: userExtra,
          total_capital: '50000',
          currency: 'USD',
        };
      }
      if (sql.includes('AS portfolio_count') && sql.includes('AS push_device_count')) {
        return {
          watchlist_total: '1',
          watchlist_notify_enabled: '1',
          portfolio_count: '1',
          push_device_count: '0',
        };
      }
      return null;
    });

    const { default: accountRouter } = await import('../routes/account.js');
    const app = express();
    app.use(express.json());
    app.use('/api/account', accountRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const response = await requestJson(port, '/api/account/start-subscription', 'POST', {
        account: {
          total_capital: 50000,
          currency: 'USD',
        },
      });

      expect(response.status).toBe(200);
      expect(response.body.subscription.status).toBe('active');
      expect(response.body.subscription.checklist.watchlistCount).toBe(1);
      expect(response.body.subscription.checklist.portfolioCount).toBe(1);
      expect(userExtra?.subscription).toEqual(expect.objectContaining({
        snapshot: expect.objectContaining({
          watchlist: [expect.objectContaining({ symbol: 'AAPL', notify: true, min_score: 70 })],
          portfolio: [expect.objectContaining({
            symbol: 'AAPL',
            shares: 10,
            avg_cost: 150,
            total_capital: 1500,
            target_profit: 0.15,
            stop_loss: 0.08,
            notify: true,
          })],
        }),
      }));
      expect(mockQuery.mock.calls.some(call => String(call[0]).includes('INSERT INTO user_watchlist'))).toBe(false);
      expect(mockQuery.mock.calls.some(call => String(call[0]).includes('INSERT INTO user_portfolio'))).toBe(false);
      expect(mockMarkActiveSymbolsDirty).toHaveBeenCalledTimes(0);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('accepts stale account payloads and ignores invalid capital values', async () => {
    mockQuery.mockImplementation(async () => []);

    const { default: accountRouter } = await import('../routes/account.js');
    const app = express();
    app.use(express.json());
    app.use('/api/account', accountRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const response = await requestJson(port, '/api/account', 'PUT', {
        total_capital: 0,
        currency: 'usd',
        locale: 'zh-TW',
        timezone: 'Asia/Taipei',
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ message: 'Account updated successfully' });

      const insertCall = mockQuery.mock.calls.find(call => String(call[0]).includes('INSERT INTO user_account'));
      expect(insertCall?.[1]).toEqual(['user-1', null, 'USD']);

      const updateCall = mockQuery.mock.calls.find(call => String(call[0]).includes('UPDATE users SET'));
      expect(updateCall?.[1]).toEqual(['user-1', 'zh-TW', 'Asia/Taipei']);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('covers notification acknowledgement and app trade confirmation flow', async () => {
    const acknowledgedAt = '2026-04-02T09:30:00Z';
    const notificationState = {
      isRead: false,
      openedAt: null as string | null,
      acknowledgedAt: null as string | null,
    };
    const portfolioState = {
      shares: '10',
      extra: {},
    };
    const trades: Record<string, ReturnType<typeof createTrade>> = {
      'trade-1': createTrade('trade-1', 'AAPL'),
    };

    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('WITH paged_notifications AS (')) {
        return [{
          id: 'notif-1',
          signal_id: 'signal-1',
          trade_id: 'trade-1',
          type: 'trade_suggestion',
          title: 'Trade signal',
          body: 'Please confirm this trade suggestion.',
          is_read: notificationState.isRead,
          created_at: '2026-04-02T09:00:00Z',
          receipt_id: 'receipt-1',
          ack_required: true,
          ack_deadline_at: '2026-04-03T09:00:00Z',
          opened_at: notificationState.openedAt,
          acknowledged_at: notificationState.acknowledgedAt,
          last_delivery_channel: 'email',
          last_delivery_status: 'delivered',
          escalation_level: 0,
        }];
      }
      if (sql.includes('UPDATE notifications') && sql.includes('SET is_read = true')) {
        notificationState.isRead = true;
        return [];
      }
      if (sql.includes('INSERT INTO user_portfolio')) {
        portfolioState.shares = String(params?.[2] ?? portfolioState.shares);
        return [];
      }
      if (sql.includes('UPDATE trade_log SET') && sql.includes('actual_shares')) {
        const tradeId = String(params?.[0]);
        const trade = trades[tradeId];
        if (trade) {
          trade.status = String(params?.[1]);
        }
        return [];
      }
      if (sql.includes('UPDATE user_portfolio SET extra = $3')) {
        portfolioState.extra = typeof params?.[2] === 'string'
          ? JSON.parse(params[2] as string)
          : ((params?.[2] as Record<string, unknown> | null) ?? {});
        return [];
      }
      if (sql.includes('UPDATE message_receipts') && sql.includes('WHERE trade_id = $1 AND user_id = $2')) {
        notificationState.openedAt = notificationState.openedAt ?? acknowledgedAt;
        notificationState.acknowledgedAt = notificationState.acknowledgedAt ?? acknowledgedAt;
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
        return portfolioState;
      }
      if (sql.includes('UPDATE message_receipts') && sql.includes('RETURNING id::text, acknowledged_at')) {
        notificationState.openedAt = notificationState.openedAt ?? acknowledgedAt;
        notificationState.acknowledgedAt = notificationState.acknowledgedAt ?? acknowledgedAt;
        return {
          id: 'receipt-1',
          acknowledged_at: acknowledgedAt,
        };
      }
      return null;
    });

    const { default: notificationRouter } = await import('../routes/notification.js');
    const { default: tradeRouter } = await import('../routes/trade.js');

    const app = express();
    app.use(express.json());
    app.use('/api/notifications', notificationRouter);
    app.use('/api/trade', tradeRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const notifications = await requestJson(port, '/api/notifications?page=1&limit=20');
      expect(notifications.status).toBe(200);
      expect(notifications.body.total).toBe(1);
      expect(notifications.body.items[0]).toEqual(expect.objectContaining({
        id: 'notif-1',
        trade_id: 'trade-1',
        ack_required: true,
        acknowledged_at: null,
      }));

      const ack = await requestJson(port, '/api/notifications/notif-1/ack', 'PUT');
      expect(ack.status).toBe(200);
      expect(ack.body).toEqual({
        message: 'Notification acknowledged',
        acknowledged: true,
        acknowledged_at: acknowledgedAt,
      });

      const confirm = await requestJson(port, '/api/trade/trade-1/app-confirm', 'POST');
      expect(confirm.status).toBe(200);
      expect(confirm.body.message).toBe('Trade confirmed');

      const tradeInfo = await requestJson(port, '/api/trade/trade-1/app-info');
      expect(tradeInfo.status).toBe(200);
      expect(tradeInfo.body.trade).toEqual(expect.objectContaining({
        id: 'trade-1',
        symbol: 'AAPL',
        status: 'confirmed',
      }));

      const notificationsAfterConfirm = await requestJson(port, '/api/notifications?page=1&limit=20');
      expect(notificationsAfterConfirm.status).toBe(200);
      expect(notificationsAfterConfirm.body.items[0]).toEqual(expect.objectContaining({
        id: 'notif-1',
        is_read: true,
        acknowledged_at: acknowledgedAt,
      }));

      expect(mockQuery.mock.calls.some(call => String(call[0]).includes('INSERT INTO user_portfolio'))).toBe(true);
      expect(mockQuery.mock.calls.some(call => String(call[0]).includes('UPDATE message_receipts') && Array.isArray(call[1]) && call[1][0] === 'trade-1')).toBe(true);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
