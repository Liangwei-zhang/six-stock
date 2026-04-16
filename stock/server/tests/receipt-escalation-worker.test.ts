import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadReceiptEscalationWorker(options: {
  dueRows?: any[];
  contextRows?: any[];
} = {}) {
  vi.resetModules();

  const queryCalls: Array<{ sql: string; params?: unknown[] }> = [];
  const mockTransaction = vi.fn(async (fn: (client: { query: typeof mockQuery }) => Promise<unknown>) => fn({ query: mockQuery }));
  const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    queryCalls.push({ sql, params });

    if (sql.includes('UPDATE message_receipts mr') && sql.includes("last_delivery_status = 'escalated'")) {
      return options.dueRows ?? [];
    }
    if (sql.includes('FROM message_receipts mr') && sql.includes('LEFT JOIN users u')) {
      return options.contextRows ?? [];
    }
    return [];
  });

  vi.doMock('../db/pool.js', () => ({
    query: mockQuery,
    transaction: mockTransaction,
  }));

  vi.doMock('../core/config.js', () => ({
    config: {
      APP_URL: 'https://app.example.com',
      RECEIPT_ESCALATION_BATCH_SIZE: 50,
      RECEIPT_ESCALATION_POLL_INTERVAL_MS: 60_000,
    },
  }));

  const mod = await import('../receipt-escalation-worker.js');
  return { ...mod, queryCalls, mockTransaction };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../db/pool.js');
  vi.doUnmock('../core/config.js');
});

describe('receipt-escalation-worker', () => {
  it('queues an escalation email for overdue unacknowledged receipts', async () => {
    const { processReceiptEscalationBatch, queryCalls } = await loadReceiptEscalationWorker({
      dueRows: [
        {
          id: 41,
          notification_id: 'notif-1',
          user_id: 'user-1',
          trade_id: 'trade-1',
          source_system: 'stock',
          escalation_level: 1,
        },
      ],
      contextRows: [
        {
          id: 41,
          email: 'user@example.com',
          title: 'Buy signal: NVDA',
          body: 'Please review this trade suggestion.',
          notification_id: 'notif-1',
          trade_id: 'trade-1',
        },
      ],
    });

    await processReceiptEscalationBatch();

    const emailBatchCall = queryCalls.find(call => call.sql.includes('INSERT INTO email_queue'));
    expect(emailBatchCall).toBeDefined();
    expect(JSON.parse(String(emailBatchCall?.params?.[0]))).toEqual([
      {
        user_id: 'user-1',
        email: 'user@example.com',
        subject: '【待确认提醒】Buy signal: NVDA',
        body_html: expect.any(String),
        priority: 1,
      },
    ]);

    const receiptBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_receipts AS mr'));
    expect(receiptBatchCall).toBeDefined();
    expect(JSON.parse(String(receiptBatchCall?.params?.[0]))).toEqual([
      {
        receipt_id: 41,
        mark_sent: true,
        last_delivery_error: null,
      },
    ]);
  });

  it('records a delivery error when an overdue receipt has no email fallback target', async () => {
    const { processReceiptEscalationBatch, queryCalls } = await loadReceiptEscalationWorker({
      dueRows: [
        {
          id: 42,
          notification_id: 'notif-2',
          user_id: 'user-2',
          trade_id: null,
          source_system: 'stock',
          escalation_level: 2,
        },
      ],
      contextRows: [
        {
          id: 42,
          email: null,
          title: 'System reminder',
          body: 'Please open the notification center.',
          notification_id: 'notif-2',
          trade_id: null,
        },
      ],
    });

    await processReceiptEscalationBatch();

    const receiptBatchCall = queryCalls.find(call => call.sql.includes('UPDATE message_receipts AS mr'));
    expect(receiptBatchCall).toBeDefined();
    expect(JSON.parse(String(receiptBatchCall?.params?.[0]))).toEqual([
      {
        receipt_id: 42,
        mark_sent: false,
        last_delivery_error: 'escalation-email-missing',
      },
    ]);
    expect(queryCalls.some(call => call.sql.includes('INSERT INTO email_queue'))).toBe(false);
  });
});