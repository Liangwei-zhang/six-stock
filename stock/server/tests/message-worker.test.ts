import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadMessageWorker(options: {
  outboxRows?: any[];
  pushSubscriptions?: any[];
  pushResult?: {
    deliveredCount: number;
    invalidSubscriptionIds: string[];
    errors: string[];
  };
} = {}) {
  vi.resetModules();

  const queryCalls: Array<{ sql: string; params?: unknown[] }> = [];
  const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    queryCalls.push({ sql, params });

    if (sql.includes("UPDATE message_outbox") && sql.includes("SET status = 'processing'")) {
      return options.outboxRows ?? [];
    }
    if (sql.includes('FROM push_subscriptions')) {
      return options.pushSubscriptions ?? [];
    }
    return [];
  });

  const deliverPush = vi.fn(async () => options.pushResult ?? {
    deliveredCount: 0,
    invalidSubscriptionIds: [],
    errors: [],
  });

  vi.doMock('../db/pool.js', () => ({
    query: mockQuery,
  }));
  vi.doMock('../services/pushDeliveryService.js', () => ({
    deliverPush,
  }));

  const mod = await import('../message-worker.js');
  return { ...mod, mockQuery, deliverPush, queryCalls };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../db/pool.js');
  vi.doUnmock('../services/pushDeliveryService.js');
});

describe('message-worker', () => {
  it('marks outbox rows processed after a successful push delivery', async () => {
    const { processMessageBatch, deliverPush, queryCalls } = await loadMessageWorker({
      outboxRows: [
        {
          id: 1,
          user_id: 'user-1',
          channels: ['push', 'email'],
          attempts: 1,
          payload: {
            version: 3,
            channels: ['in_app', 'push', 'email'],
            receipt: {
              id: '41',
              ackRequired: true,
              ackDeadlineAt: '2026-04-01T12:30:00Z',
            },
            notification: {
              id: 'notif-1',
              tradeId: 'trade-1',
            },
            inApp: { title: 'Buy signal: NVDA', body: 'NVDA scored 91/100.' },
            email: {
              email: 'user@example.com',
              subject: 'Buy signal | NVDA',
              bodyHtml: '<p>NVDA scored 91/100.</p>',
              priority: 3,
            },
          },
        },
      ],
      pushSubscriptions: [
        {
          id: 'push-1',
          user_id: 'user-1',
          provider: 'webpush',
          endpoint: 'https://push.example.com/subscriptions/1',
          public_key: 'key-1',
          auth_key: 'auth-1',
          extra: null,
        },
      ],
      pushResult: {
        deliveredCount: 1,
        invalidSubscriptionIds: [],
        errors: [],
      },
    });

    await processMessageBatch();

    expect(deliverPush).toHaveBeenCalledTimes(1);
    expect(deliverPush).toHaveBeenCalledWith(
      [
        {
          id: 'push-1',
          provider: 'webpush',
          endpoint: 'https://push.example.com/subscriptions/1',
          public_key: 'key-1',
          auth_key: 'auth-1',
          extra: null,
        },
      ],
      {
        title: 'Buy signal: NVDA',
        body: 'NVDA scored 91/100.',
        url: '/app/trade/adjust?id=trade-1&notification=notif-1',
        tag: 'notification-notif-1',
      },
    );
    expect(queryCalls.some(call => call.sql.includes('INSERT INTO email_queue'))).toBe(false);
    const receiptBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_receipts AS mr'));
    expect(receiptBatchCall).toBeDefined();
    expect(JSON.parse(String(receiptBatchCall?.params?.[0]))).toEqual([
      {
        receipt_id: 41,
        status: 'sent',
        channel: 'push',
        last_error: null,
      },
    ]);

    const outboxBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_outbox AS mo'));
    expect(outboxBatchCall).toBeDefined();
    expect(JSON.parse(String(outboxBatchCall?.params?.[0]))).toEqual([
      {
        row_id: 1,
        status: 'processed',
        last_error: null,
      },
    ]);
  });

  it('queues email fallback and processes the outbox when no push subscriptions are active', async () => {
    const { processMessageBatch, deliverPush, queryCalls } = await loadMessageWorker({
      outboxRows: [
        {
          id: 2,
          user_id: 'user-2',
          channels: ['push', 'email'],
          attempts: 1,
          payload: {
            version: 3,
            channels: ['in_app', 'push', 'email'],
            receipt: {
              id: '42',
              ackRequired: true,
              ackDeadlineAt: '2026-04-01T12:30:00Z',
            },
            notification: {
              id: 'notif-2',
            },
            inApp: { title: 'Sell signal: AAPL', body: 'AAPL is trimming at resistance.' },
            email: {
              email: 'user@example.com',
              subject: 'Take profit suggestion | AAPL',
              bodyHtml: '<p>AAPL is trimming at resistance.</p>',
              priority: 5,
            },
          },
        },
      ],
      pushSubscriptions: [],
    });

    await processMessageBatch();

    expect(deliverPush).not.toHaveBeenCalled();
    const emailBatchCall = queryCalls.find(call => call.sql.includes('INSERT INTO email_queue'));
    expect(emailBatchCall).toBeDefined();
    expect(JSON.parse(String(emailBatchCall?.params?.[0]))).toEqual([
      {
        user_id: 'user-2',
        email: 'user@example.com',
        subject: 'Take profit suggestion | AAPL',
        body_html: '<p>AAPL is trimming at resistance.</p>',
        priority: 5,
      },
    ]);

    const receiptBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_receipts AS mr'));
    expect(JSON.parse(String(receiptBatchCall?.params?.[0]))).toEqual([
      {
        receipt_id: 42,
        status: 'sent',
        channel: 'email',
        last_error: 'no-active-push-subscriptions; email-fallback-queued',
      },
    ]);

    const outboxBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_outbox AS mo'));
    expect(JSON.parse(String(outboxBatchCall?.params?.[0]))).toEqual([
      {
        row_id: 2,
        status: 'processed',
        last_error: 'no-active-push-subscriptions; email-fallback-queued',
      },
    ]);
  });

  it('falls back to email when only future push providers are registered', async () => {
    const { processMessageBatch, deliverPush, queryCalls } = await loadMessageWorker({
      outboxRows: [
        {
          id: 3,
          user_id: 'user-3',
          channels: ['push', 'email'],
          attempts: 1,
          payload: {
            version: 3,
            channels: ['in_app', 'push', 'email'],
            receipt: {
              id: '43',
              ackRequired: true,
              ackDeadlineAt: '2026-04-01T12:30:00Z',
            },
            notification: {
              id: 'notif-3',
            },
            inApp: { title: 'System reminder', body: 'Please open the notification center.' },
            email: {
              email: 'user@example.com',
              subject: 'System reminder',
              bodyHtml: '<p>Please open the notification center.</p>',
              priority: 5,
            },
          },
        },
      ],
      pushSubscriptions: [
        {
          id: 'push-2',
          user_id: 'user-3',
          provider: 'apns',
          endpoint: 'apns-device-token',
          public_key: null,
          auth_key: null,
          extra: { environment: 'sandbox' },
        },
      ],
      pushResult: {
        deliveredCount: 0,
        invalidSubscriptionIds: [],
        errors: ['push-provider-not-implemented:apns'],
      },
    });

    await processMessageBatch();

    expect(deliverPush).toHaveBeenCalledTimes(1);
    const emailBatchCall = queryCalls.find(call => call.sql.includes('INSERT INTO email_queue'));
    expect(JSON.parse(String(emailBatchCall?.params?.[0]))).toEqual([
      {
        user_id: 'user-3',
        email: 'user@example.com',
        subject: 'System reminder',
        body_html: '<p>Please open the notification center.</p>',
        priority: 5,
      },
    ]);

    const receiptBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_receipts AS mr'));
    expect(JSON.parse(String(receiptBatchCall?.params?.[0]))).toEqual([
      {
        receipt_id: 43,
        status: 'sent',
        channel: 'email',
        last_error: 'push-provider-not-implemented:apns; email-fallback-queued',
      },
    ]);

    const outboxBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_outbox AS mo'));
    expect(JSON.parse(String(outboxBatchCall?.params?.[0]))).toEqual([
      {
        row_id: 3,
        status: 'processed',
        last_error: 'push-provider-not-implemented:apns; email-fallback-queued',
      },
    ]);
  });

  it('preloads push subscriptions once and batches follow-up writes for multiple rows', async () => {
    const { processMessageBatch, mockQuery, queryCalls } = await loadMessageWorker({
      outboxRows: [
        {
          id: 10,
          user_id: 'user-10',
          channels: ['push', 'email'],
          attempts: 1,
          payload: {
            version: 3,
            channels: ['in_app', 'push', 'email'],
            receipt: { id: '110' },
            notification: { id: 'notif-10' },
            inApp: { title: 'Buy signal: AMD', body: 'AMD scored 88/100.' },
            email: {
              email: 'amd@example.com',
              subject: 'Buy signal | AMD',
              bodyHtml: '<p>AMD scored 88/100.</p>',
              priority: 3,
            },
          },
        },
        {
          id: 11,
          user_id: 'user-11',
          channels: ['push', 'email'],
          attempts: 1,
          payload: {
            version: 3,
            channels: ['in_app', 'push', 'email'],
            receipt: { id: '111' },
            notification: { id: 'notif-11' },
            inApp: { title: 'Sell signal: META', body: 'META is trimming risk.' },
            email: {
              email: 'meta@example.com',
              subject: 'Take profit suggestion | META',
              bodyHtml: '<p>META is trimming risk.</p>',
              priority: 5,
            },
          },
        },
      ],
      pushSubscriptions: [
        {
          id: 'push-10',
          user_id: 'user-10',
          provider: 'webpush',
          endpoint: 'https://push.example.com/subscriptions/10',
          public_key: 'key-10',
          auth_key: 'auth-10',
          extra: null,
        },
        {
          id: 'push-11',
          user_id: 'user-11',
          provider: 'webpush',
          endpoint: 'https://push.example.com/subscriptions/11',
          public_key: 'key-11',
          auth_key: 'auth-11',
          extra: null,
        },
      ],
      pushResult: {
        deliveredCount: 1,
        invalidSubscriptionIds: [],
        errors: [],
      },
    });

    await processMessageBatch();

    expect(mockQuery.mock.calls.filter(call => String(call[0]).includes('FROM push_subscriptions'))).toHaveLength(1);
    const subscriptionCall = queryCalls.find(call => call.sql.includes('FROM push_subscriptions'));
    expect(subscriptionCall?.params?.[0]).toEqual(['user-10', 'user-11']);

    const receiptBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_receipts AS mr'));
    expect(JSON.parse(String(receiptBatchCall?.params?.[0]))).toHaveLength(2);

    const outboxBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_outbox AS mo'));
    expect(JSON.parse(String(outboxBatchCall?.params?.[0]))).toHaveLength(2);
  });
});