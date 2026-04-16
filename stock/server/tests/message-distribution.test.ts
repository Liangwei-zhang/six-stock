import { afterEach, describe, expect, it, vi } from 'vitest';

interface LoadOptions {
  outboxMode?: 'off' | 'shadow' | 'active';
}

async function loadMessageDistribution(options: LoadOptions = {}) {
  vi.resetModules();
  const mockClientQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes('INSERT INTO notifications')) {
      return { rows: [{ id: 'notif-1' }] };
    }
    if (sql.includes('INSERT INTO message_receipts')) {
      const raw = params?.[0];
      if (typeof raw === 'string' && raw.trim().startsWith('[')) {
        const rows = JSON.parse(raw) as Array<{ notification_id?: string }>;
        return {
          rows: rows.map((row, index) => ({
            id: `receipt-${index + 1}`,
            notification_id: row.notification_id ?? `notif-${index + 1}`,
          })),
        };
      }
      return {
        rows: [{
          id: 'receipt-1',
          notification_id: typeof raw === 'string' ? raw : 'notif-1',
        }],
      };
    }
    return { rows: [] };
  });
  const mockTransaction = vi.fn(async (fn: (client: { query: typeof mockClientQuery }) => Promise<unknown>) => {
    return fn({ query: mockClientQuery });
  });

  vi.doMock('../db/pool.js', () => ({
    transaction: mockTransaction,
  }));

  vi.doMock('../core/config.js', () => ({
    messageOutboxShadowEnabled: options.outboxMode === 'shadow',
    messageOutboxActiveEnabled: options.outboxMode === 'active',
  }));

  const mod = await import('../services/messageDistribution.js');
  return { ...mod, mockClientQuery, mockTransaction };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../db/pool.js');
  vi.doUnmock('../core/config.js');
});

describe('messageDistribution', () => {
  it('writes both in-app and email deliveries when email payload is provided', async () => {
    const { distributeUserMessage, mockClientQuery, mockTransaction } = await loadMessageDistribution();

    await distributeUserMessage({
      userId: 'user-1',
      signalId: 'signal-1',
      tradeId: 'trade-1',
      inApp: {
        type: 'buy_signal',
        title: 'Buy signal: NVDA',
        body: 'NVDA scored 91/100.',
      },
      email: {
        email: 'user@example.com',
        subject: 'Buy signal | NVDA',
        bodyHtml: '<p>NVDA scored 91/100.</p>',
        priority: 3,
      },
    });

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockClientQuery).toHaveBeenCalledTimes(3);
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO notifications'),
      ['user-1', 'signal-1', 'trade-1', 'buy_signal', 'Buy signal: NVDA', 'NVDA scored 91/100.'],
    );
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO message_receipts'),
      [
        'notif-1',
        'user-1',
        'signal-1',
        'trade-1',
        'stock',
        'buy_signal',
        ['in_app', 'push', 'email'],
        true,
        expect.any(String),
        'in_app',
        'queued',
        expect.any(String),
      ],
    );
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO email_queue'),
      ['user-1', 'user@example.com', 'Buy signal | NVDA', '<p>NVDA scored 91/100.</p>', 3],
    );
  });

  it('can restrict delivery to in-app even when email content exists', async () => {
    const { distributeUserMessage, mockClientQuery } = await loadMessageDistribution();

    await distributeUserMessage({
      userId: 'user-2',
      signalId: 'signal-2',
      tradeId: 'trade-2',
      channels: ['in_app'],
      inApp: {
        type: 'sell_signal',
        title: 'Sell signal: AAPL',
        body: 'AAPL is trimming at resistance.',
      },
      email: {
        email: 'user@example.com',
        subject: 'Take profit suggestion | AAPL',
        bodyHtml: '<p>AAPL is trimming at resistance.</p>',
      },
    });

    expect(mockClientQuery).toHaveBeenCalledTimes(2);
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO notifications'),
      ['user-2', 'signal-2', 'trade-2', 'sell_signal', 'Sell signal: AAPL', 'AAPL is trimming at resistance.'],
    );
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO message_receipts'),
      [
        'notif-1',
        'user-2',
        'signal-2',
        'trade-2',
        'stock',
        'sell_signal',
        ['in_app'],
        true,
        expect.any(String),
        'in_app',
        'stored',
        expect.any(String),
      ],
    );
  });

  it('fails before opening a transaction when email delivery lacks an email payload', async () => {
    const { distributeUserMessage, mockClientQuery, mockTransaction } = await loadMessageDistribution();

    await expect(
      distributeUserMessage({
        userId: 'user-3',
        signalId: 'signal-3',
        tradeId: 'trade-3',
        channels: ['in_app', 'email'],
        inApp: {
          type: 'system',
          title: 'System message',
          body: 'Body',
        },
      }),
    ).rejects.toThrow('Email payload is required when the email channel is enabled');

    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockClientQuery).not.toHaveBeenCalled();
  });

  it('mirrors the request into message_outbox in shadow mode before channel delivery', async () => {
    const { distributeUserMessage, mockClientQuery } = await loadMessageDistribution({ outboxMode: 'shadow' });

    await distributeUserMessage({
      userId: 'user-4',
      signalId: 'signal-4',
      tradeId: 'trade-4',
      sourceSystem: 'stock',
      inApp: {
        type: 'buy_signal',
        title: 'Buy signal: MSFT',
        body: 'MSFT scored 84/100.',
      },
      email: {
        email: 'user@example.com',
        subject: 'Buy signal | MSFT',
        bodyHtml: '<p>MSFT scored 84/100.</p>',
      },
    });

    expect(mockClientQuery).toHaveBeenCalledTimes(4);
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO notifications'),
      ['user-4', 'signal-4', 'trade-4', 'buy_signal', 'Buy signal: MSFT', 'MSFT scored 84/100.'],
    );
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO message_receipts'),
      [
        'notif-1',
        'user-4',
        'signal-4',
        'trade-4',
        'stock',
        'buy_signal',
        ['in_app', 'push', 'email'],
        true,
        expect.any(String),
        'in_app',
        'queued',
        expect.any(String),
      ],
    );
    const shadowOutboxCall = mockClientQuery.mock.calls[2];
    expect(shadowOutboxCall?.[0]).toContain('INSERT INTO message_outbox');
    expect(shadowOutboxCall?.[1]?.slice(0, 6)).toEqual([
      'stock',
      'user-4',
      'signal-4',
      'trade-4',
      'shadowed',
      ['push', 'email'],
    ]);
    expect(JSON.parse(shadowOutboxCall?.[1]?.[6] as string)).toEqual({
      version: 3,
      channels: ['in_app', 'push', 'email'],
      receipt: {
        id: 'receipt-1',
        ackRequired: true,
        ackDeadlineAt: expect.any(String),
      },
      notification: {
        id: 'notif-1',
        signalId: 'signal-4',
        tradeId: 'trade-4',
      },
      inApp: {
        type: 'buy_signal',
        title: 'Buy signal: MSFT',
        body: 'MSFT scored 84/100.',
      },
      email: {
        email: 'user@example.com',
        subject: 'Buy signal | MSFT',
        bodyHtml: '<p>MSFT scored 84/100.</p>',
        priority: 5,
      },
    });
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining('INSERT INTO email_queue'),
      ['user-4', 'user@example.com', 'Buy signal | MSFT', '<p>MSFT scored 84/100.</p>', 5],
    );
  });

  it('queues pending outbox work in active mode and defers email delivery to the worker', async () => {
    const { distributeUserMessage, mockClientQuery } = await loadMessageDistribution({ outboxMode: 'active' });

    await distributeUserMessage({
      userId: 'user-5',
      signalId: 'signal-5',
      tradeId: 'trade-5',
      sourceSystem: 'stock',
      inApp: {
        type: 'sell_signal',
        title: 'Sell signal: TSLA',
        body: 'TSLA is trimming risk.',
      },
      email: {
        email: 'user@example.com',
        subject: 'Take profit suggestion | TSLA',
        bodyHtml: '<p>TSLA is trimming risk.</p>',
      },
    });

    expect(mockClientQuery).toHaveBeenCalledTimes(3);
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO notifications'),
      ['user-5', 'signal-5', 'trade-5', 'sell_signal', 'Sell signal: TSLA', 'TSLA is trimming risk.'],
    );
    expect(mockClientQuery).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO message_receipts'),
      [
        'notif-1',
        'user-5',
        'signal-5',
        'trade-5',
        'stock',
        'sell_signal',
        ['in_app', 'push', 'email'],
        true,
        expect.any(String),
        'in_app',
        'queued',
        expect.any(String),
      ],
    );
    const activeOutboxCall = mockClientQuery.mock.calls[2];
    expect(activeOutboxCall?.[0]).toContain('INSERT INTO message_outbox');
    expect(activeOutboxCall?.[1]?.slice(0, 6)).toEqual([
      'stock',
      'user-5',
      'signal-5',
      'trade-5',
      'pending',
      ['push', 'email'],
    ]);
    expect(JSON.parse(activeOutboxCall?.[1]?.[6] as string)).toEqual({
      version: 3,
      channels: ['in_app', 'push', 'email'],
      receipt: {
        id: 'receipt-1',
        ackRequired: true,
        ackDeadlineAt: expect.any(String),
      },
      notification: {
        id: 'notif-1',
        signalId: 'signal-5',
        tradeId: 'trade-5',
      },
      inApp: {
        type: 'sell_signal',
        title: 'Sell signal: TSLA',
        body: 'TSLA is trimming risk.',
      },
      email: {
        email: 'user@example.com',
        subject: 'Take profit suggestion | TSLA',
        bodyHtml: '<p>TSLA is trimming risk.</p>',
        priority: 5,
      },
    });
  });

  it('batches multiple distributions into one transaction in active outbox mode', async () => {
    const { distributeUserMessages, mockClientQuery, mockTransaction } = await loadMessageDistribution({ outboxMode: 'active' });

    await distributeUserMessages([
      {
        userId: 'user-6',
        signalId: 'signal-6',
        tradeId: 'trade-6',
        sourceSystem: 'stock',
        inApp: {
          type: 'buy_signal',
          title: 'Buy signal: AMD',
          body: 'AMD scored 88/100.',
        },
        email: {
          email: 'amd@example.com',
          subject: 'Buy signal | AMD',
          bodyHtml: '<p>AMD scored 88/100.</p>',
        },
      },
      {
        userId: 'user-7',
        signalId: 'signal-7',
        tradeId: 'trade-7',
        sourceSystem: 'stock',
        inApp: {
          type: 'sell_signal',
          title: 'Sell signal: META',
          body: 'META is trimming risk.',
        },
        email: {
          email: 'meta@example.com',
          subject: 'Take profit suggestion | META',
          bodyHtml: '<p>META is trimming risk.</p>',
        },
      },
    ]);

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockClientQuery).toHaveBeenCalledTimes(3);

    const notificationBatchCall = mockClientQuery.mock.calls[0];
    expect(notificationBatchCall?.[0]).toContain('jsonb_to_recordset');
    const notificationRows = JSON.parse(notificationBatchCall?.[1]?.[0] as string);
    expect(notificationRows).toHaveLength(2);
    expect(notificationRows[0]).toMatchObject({
      user_id: 'user-6',
      signal_id: 'signal-6',
      trade_id: 'trade-6',
      type: 'buy_signal',
      title: 'Buy signal: AMD',
    });
    expect(notificationRows[1]).toMatchObject({
      user_id: 'user-7',
      signal_id: 'signal-7',
      trade_id: 'trade-7',
      type: 'sell_signal',
      title: 'Sell signal: META',
    });

    const receiptBatchCall = mockClientQuery.mock.calls[1];
    const receiptRows = JSON.parse(receiptBatchCall?.[1]?.[0] as string);
    expect(receiptRows).toHaveLength(2);
    expect(receiptRows[0]).toMatchObject({
      user_id: 'user-6',
      message_type: 'buy_signal',
      channels: ['in_app', 'push', 'email'],
      last_delivery_status: 'queued',
    });
    expect(receiptRows[1]).toMatchObject({
      user_id: 'user-7',
      message_type: 'sell_signal',
      channels: ['in_app', 'push', 'email'],
      last_delivery_status: 'queued',
    });

    const outboxBatchCall = mockClientQuery.mock.calls[2];
    const outboxRows = JSON.parse(outboxBatchCall?.[1]?.[0] as string);
    expect(outboxRows).toHaveLength(2);
    expect(outboxRows[0]).toMatchObject({
      source_system: 'stock',
      user_id: 'user-6',
      signal_id: 'signal-6',
      trade_id: 'trade-6',
      status: 'pending',
      channels: ['push', 'email'],
    });
    expect(outboxRows[0].payload).toMatchObject({
      channels: ['in_app', 'push', 'email'],
      receipt: {
        id: 'receipt-1',
      },
      notification: {
        signalId: 'signal-6',
        tradeId: 'trade-6',
      },
    });
    expect(outboxRows[1].payload).toMatchObject({
      receipt: {
        id: 'receipt-2',
      },
      notification: {
        signalId: 'signal-7',
        tradeId: 'trade-7',
      },
    });
  });
});