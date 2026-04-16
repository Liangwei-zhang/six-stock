import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadReceiptEscalationService(options: {
  contextRows?: Array<Record<string, unknown>>;
} = {}) {
  vi.resetModules();

  const queryCalls: Array<{ sql: string; params?: unknown[] }> = [];
  const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    queryCalls.push({ sql, params });

    if (sql.includes('FROM message_receipts mr') && sql.includes('LEFT JOIN users u')) {
      return options.contextRows ?? [];
    }

    return [];
  });
  const mockTransaction = vi.fn(async (fn: (client: { query: typeof mockQuery }) => Promise<unknown>) => fn({ query: mockQuery }));

  vi.doMock('../db/pool.js', () => ({
    query: mockQuery,
    transaction: mockTransaction,
  }));
  vi.doMock('../core/config.js', () => ({
    config: {
      APP_URL: 'https://app.example.com',
    },
  }));

  const mod = await import('../services/receiptEscalationService.js');
  return { ...mod, queryCalls, mockTransaction };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../db/pool.js');
  vi.doUnmock('../core/config.js');
});

describe('receipt-escalation-service', () => {
  it('batches queued escalation emails and receipt updates in one transaction', async () => {
    const { queueReceiptEscalations, queryCalls, mockTransaction } = await loadReceiptEscalationService({
      contextRows: [
        {
          id: 41,
          email: 'user1@example.com',
          title: 'Buy signal: NVDA',
          body: 'Please review this trade suggestion.',
          notification_id: 'notif-1',
          trade_id: 'trade-1',
        },
        {
          id: 42,
          email: 'user2@example.com',
          title: 'Sell signal: TSLA',
          body: 'Please confirm this exit.',
          notification_id: 'notif-2',
          trade_id: null,
        },
      ],
    });

    await expect(queueReceiptEscalations([
      {
        id: 41,
        notification_id: 'notif-1',
        user_id: 'user-1',
        trade_id: 'trade-1',
        source_system: 'stock',
        escalation_level: 1,
      },
      {
        id: 42,
        notification_id: 'notif-2',
        user_id: 'user-2',
        trade_id: null,
        source_system: 'stock',
        escalation_level: 2,
      },
    ])).resolves.toEqual({
      queuedIds: ['41', '42'],
      missingEmailIds: [],
    });

    expect(mockTransaction).toHaveBeenCalledTimes(1);

    const emailBatchCall = queryCalls.find(call => call.sql.includes('INSERT INTO email_queue'));
    expect(emailBatchCall).toBeDefined();
    expect(JSON.parse(String(emailBatchCall?.params?.[0]))).toEqual([
      {
        user_id: 'user-1',
        email: 'user1@example.com',
        subject: '【待确认提醒】Buy signal: NVDA',
        body_html: expect.any(String),
        priority: 1,
      },
      {
        user_id: 'user-2',
        email: 'user2@example.com',
        subject: '【待确认提醒】Sell signal: TSLA',
        body_html: expect.any(String),
        priority: 1,
      },
    ]);

    const receiptBatchCalls = queryCalls.filter(call => call.sql.includes('UPDATE message_receipts AS mr'));
    expect(receiptBatchCalls).toHaveLength(1);
    expect(JSON.parse(String(receiptBatchCalls[0].params?.[0]))).toEqual([
      {
        receipt_id: 41,
        mark_sent: true,
        last_delivery_error: null,
      },
      {
        receipt_id: 42,
        mark_sent: true,
        last_delivery_error: null,
      },
    ]);
  });

  it('separates missing-email receipt failures from queued escalation emails', async () => {
    const { queueReceiptEscalations, queryCalls } = await loadReceiptEscalationService({
      contextRows: [
        {
          id: 51,
          email: null,
          title: 'System reminder',
          body: 'Please open the app to review pending actions.',
          notification_id: 'notif-51',
          trade_id: null,
        },
        {
          id: 52,
          email: 'user52@example.com',
          title: 'Buy signal: META',
          body: 'Please review the position sizing.',
          notification_id: 'notif-52',
          trade_id: 'trade-52',
        },
      ],
    });

    await expect(queueReceiptEscalations([
      {
        id: 51,
        notification_id: 'notif-51',
        user_id: 'user-51',
        trade_id: null,
        source_system: 'stock',
        escalation_level: 1,
      },
      {
        id: 52,
        notification_id: 'notif-52',
        user_id: 'user-52',
        trade_id: 'trade-52',
        source_system: 'stock',
        escalation_level: 3,
      },
    ])).resolves.toEqual({
      queuedIds: ['52'],
      missingEmailIds: ['51'],
    });

    const emailBatchCall = queryCalls.find(call => call.sql.includes('INSERT INTO email_queue'));
    expect(emailBatchCall).toBeDefined();
    expect(JSON.parse(String(emailBatchCall?.params?.[0]))).toEqual([
      {
        user_id: 'user-52',
        email: 'user52@example.com',
        subject: '【待确认提醒】Buy signal: META',
        body_html: expect.any(String),
        priority: 1,
      },
    ]);

    const receiptBatchCalls = queryCalls.filter(call => call.sql.includes('UPDATE message_receipts AS mr'));
    expect(receiptBatchCalls).toHaveLength(2);
    expect(JSON.parse(String(receiptBatchCalls[0].params?.[0]))).toEqual([
      {
        receipt_id: 51,
        mark_sent: false,
        last_delivery_error: 'escalation-email-missing',
      },
    ]);
    expect(JSON.parse(String(receiptBatchCalls[1].params?.[0]))).toEqual([
      {
        receipt_id: 52,
        mark_sent: true,
        last_delivery_error: null,
      },
    ]);
  });
});