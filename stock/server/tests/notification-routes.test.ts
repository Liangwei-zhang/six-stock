import express from 'express';
import http from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();
const mockQueryOne = vi.fn();
const mockDeliverPush = vi.fn();

vi.mock('../middleware/authMiddleware.js', () => ({
  authMiddleware: (req: any, _res: any, next: () => void) => {
    req.userId = 'user-1';
    next();
  },
}));

vi.mock('../db/pool.js', () => ({
  query: mockQuery,
  queryOne: mockQueryOne,
}));

vi.mock('../services/pushDeliveryService.js', () => ({
  deliverPush: mockDeliverPush,
}));

async function requestJson(
  port: number,
  path: string,
  method: 'GET' | 'PUT' | 'POST' = 'GET',
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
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
}

describe('notification routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends a test push to an active device subscription', async () => {
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM push_subscriptions')) {
        return {
          id: 'push-1',
          device_id: 'device-1',
          provider: 'webpush',
          endpoint: 'https://push.example.com/subscriptions/1',
          public_key: 'public-key',
          auth_key: 'auth-key',
          extra: null,
        };
      }
      return null;
    });

    mockDeliverPush.mockResolvedValue({
      deliveredCount: 1,
      invalidSubscriptionIds: [],
      errors: [],
    });

    const { default: notificationRouter } = await import('../routes/notification.js');
    const app = express();
    app.use(express.json());
    app.use('/api/notifications', notificationRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const result = await requestJson(port, '/api/notifications/push-subscriptions/device-1/test', 'POST');

      expect(result.status).toBe(200);
      expect(result.body.delivered).toBe(true);
      expect(mockDeliverPush).toHaveBeenCalledWith(
        [
          {
            id: 'push-1',
            device_id: 'device-1',
            provider: 'webpush',
            endpoint: 'https://push.example.com/subscriptions/1',
            public_key: 'public-key',
            auth_key: 'auth-key',
            extra: null,
          },
        ],
        {
          title: 'Stock 測試推送',
          body: '這台裝置已可接收即時提醒，接下來可以繼續驗證正式訊號推送流程。',
          url: '/app/notifications',
          tag: 'push-test-device-1',
        },
      );
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('SET last_seen_at = now()'),
        ['push-1'],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns notification receipt metadata and records acknowledgement', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM notifications n')) {
        return [
          {
            id: 'notif-1',
            signal_id: 'signal-1',
            trade_id: null,
            type: 'system',
            title: 'Action required',
            body: 'Please confirm you have seen this notice.',
            is_read: false,
            created_at: '2026-04-01T12:00:00Z',
            receipt_id: '41',
            ack_required: true,
            ack_deadline_at: '2026-04-01T12:30:00Z',
            opened_at: null,
            acknowledged_at: null,
            last_delivery_channel: 'push',
            last_delivery_status: 'sent',
            escalation_level: 1,
          },
        ];
      }
      return [];
    });

    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes('RETURNING id::text, acknowledged_at')) {
        return { id: '41', acknowledged_at: '2026-04-01T12:05:00Z' };
      }
      return null;
    });

    const { default: notificationRouter } = await import('../routes/notification.js');
    const app = express();
    app.use(express.json());
    app.use('/api/notifications', notificationRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const list = await requestJson(port, '/api/notifications?page=1&limit=20');
      expect(list.status).toBe(200);
      expect(list.body.total).toBe(1);
      expect(list.body.hasMore).toBe(false);
      expect(list.body.items[0].receipt_id).toBe('41');
      expect(list.body.items[0].ack_required).toBe(true);
      expect(list.body.items[0].last_delivery_status).toBe('sent');

      const ack = await requestJson(port, '/api/notifications/notif-1/ack', 'PUT');
      expect(ack.status).toBe(200);
      expect(ack.body.acknowledged).toBe(true);
      expect(ack.body.acknowledged_at).toBe('2026-04-01T12:05:00Z');
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE notifications'),
        ['notif-1', 'user-1'],
      );
      expect(mockQueryOne).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE message_receipts'),
        ['notif-1', 'user-1'],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('falls back to archived receipts for notification metadata and acknowledgement', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM notifications n')) {
        return [
          {
            id: 'notif-arch-1',
            signal_id: 'signal-arch-1',
            trade_id: null,
            type: 'system',
            title: 'Archived notice',
            body: 'This receipt has already been archived.',
            is_read: true,
            created_at: '2026-01-10T12:00:00Z',
            receipt_id: '541',
            ack_required: false,
            ack_deadline_at: null,
            opened_at: '2026-01-10T12:01:00Z',
            acknowledged_at: null,
            last_delivery_channel: 'email',
            last_delivery_status: 'sent',
            escalation_level: 0,
          },
        ];
      }
      return [];
    });

    mockQueryOne.mockImplementation(async (sql: string) => {
      if (sql.includes('UPDATE message_receipts_archive')) {
        return { id: '541', acknowledged_at: '2026-04-02T13:30:00Z' };
      }
      if (sql.includes('RETURNING id::text, acknowledged_at')) {
        return null;
      }
      return null;
    });

    const { default: notificationRouter } = await import('../routes/notification.js');
    const app = express();
    app.use(express.json());
    app.use('/api/notifications', notificationRouter);

    const server = app.listen(0);
    const port = (server.address() as any).port;

    try {
      const list = await requestJson(port, '/api/notifications?page=1&limit=20');
      expect(list.status).toBe(200);
      expect(list.body.hasMore).toBe(false);
      expect(list.body.items[0].receipt_id).toBe('541');
      expect(list.body.items[0].last_delivery_channel).toBe('email');

      const ack = await requestJson(port, '/api/notifications/notif-arch-1/ack', 'PUT');
      expect(ack.status).toBe(200);
      expect(ack.body.acknowledged).toBe(true);
      expect(ack.body.acknowledged_at).toBe('2026-04-02T13:30:00Z');
      expect(mockQueryOne).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE message_receipts_archive'),
        ['notif-arch-1', 'user-1'],
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});