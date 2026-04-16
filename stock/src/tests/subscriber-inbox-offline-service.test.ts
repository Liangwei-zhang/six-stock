import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cacheSubscriberTradeSnapshot,
  clearSubscriberInboxQueue,
  flushSubscriberInboxQueue,
  loadSubscriberInboxState,
  mergeSubscriberNotificationSnapshot,
  queueNotificationAck,
  queueNotificationRead,
  queueTradeAdjust,
  queueTradeConfirm,
} from '../modules/subscriber/services/subscriberInboxOfflineService';

describe('subscriber inbox offline service', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('queues unread notification reads and marks them locally', () => {
    mergeSubscriberNotificationSnapshot('user-1', [{
      id: 'notice-1',
      title: 'Trade ready',
      type: 'trade',
      is_read: false,
      ack_required: false,
      created_at: '2026-04-03T10:00:00Z',
    }]);

    const state = queueNotificationRead('user-1', 'notice-1');

    expect(state.notifications[0]).toMatchObject({
      id: 'notice-1',
      is_read: true,
      pending: true,
    });
    expect(state.pending).toEqual([{ type: 'notification-read', id: 'notice-1' }]);
  });

  it('queues deep-link notification reads before inbox hydration', async () => {
    const queued = queueNotificationRead('user-1', 'notice-direct');

    expect(queued.notifications).toHaveLength(0);
    expect(queued.pending).toEqual([{ type: 'notification-read', id: 'notice-direct' }]);

    const merged = mergeSubscriberNotificationSnapshot('user-1', [{
      id: 'notice-direct',
      title: 'Open from push',
      type: 'trade',
      is_read: false,
      ack_required: false,
      created_at: '2026-04-03T10:15:00Z',
    }]);

    expect(merged.notifications[0]).toMatchObject({
      id: 'notice-direct',
      is_read: true,
      pending: true,
    });

    const apiFetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/notifications/notice-direct/read' && options?.method === 'PUT') {
        return {};
      }

      throw new Error(`Unexpected call: ${path}`);
    });

    const result = await flushSubscriberInboxQueue('user-1', apiFetch as any);
    const state = loadSubscriberInboxState('user-1');

    expect(result.error).toBeNull();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(state?.pending).toHaveLength(0);
    expect(state?.notifications[0]).toMatchObject({
      id: 'notice-direct',
      is_read: true,
      pending: false,
    });
  });

  it('preserves local notification acknowledgement overlay across remote hydration', () => {
    mergeSubscriberNotificationSnapshot('user-1', [{
      id: 'notice-1',
      title: 'Need ack',
      type: 'trade',
      is_read: false,
      ack_required: true,
      acknowledged_at: null,
      created_at: '2026-04-03T10:00:00Z',
    }]);

    const queued = queueNotificationAck('user-1', 'notice-1');
    const merged = mergeSubscriberNotificationSnapshot('user-1', [{
      id: 'notice-1',
      title: 'Need ack',
      type: 'trade',
      is_read: false,
      ack_required: true,
      acknowledged_at: null,
      created_at: '2026-04-03T10:00:00Z',
    }]);

    expect(queued.notifications[0]?.acknowledged_at).toBeTruthy();
    expect(merged.notifications[0]).toMatchObject({
      id: 'notice-1',
      is_read: true,
      pending: true,
    });
    expect(merged.notifications[0]?.acknowledged_at).toBe(queued.notifications[0]?.acknowledged_at);
  });

  it('replaces queued trade actions and keeps local adjustment values during refresh', () => {
    cacheSubscriberTradeSnapshot('user-1', {
      id: 'trade-1',
      symbol: 'AAPL',
      action: 'buy',
      suggested_shares: 10,
      suggested_price: 120,
      suggested_amount: 1200,
      status: 'pending',
      expiresAt: '2026-04-03T12:00:00Z',
      isExpired: false,
    });

    queueTradeConfirm('user-1', {
      id: 'trade-1',
      symbol: 'AAPL',
      action: 'buy',
      suggested_shares: 10,
      suggested_price: 120,
      suggested_amount: 1200,
      status: 'pending',
      expiresAt: '2026-04-03T12:00:00Z',
      isExpired: false,
    });

    const queued = queueTradeAdjust('user-1', {
      id: 'trade-1',
      symbol: 'AAPL',
      action: 'buy',
      suggested_shares: 10,
      suggested_price: 120,
      suggested_amount: 1200,
      status: 'pending',
      expiresAt: '2026-04-03T12:00:00Z',
      isExpired: false,
    }, {
      actual_shares: 12,
      actual_price: 121.5,
    });

    const refreshed = cacheSubscriberTradeSnapshot('user-1', {
      id: 'trade-1',
      symbol: 'AAPL',
      action: 'buy',
      suggested_shares: 10,
      suggested_price: 120,
      suggested_amount: 1200,
      status: 'pending',
      expiresAt: '2026-04-03T12:00:00Z',
      isExpired: false,
    });

    expect(queued.pending.filter(item => item.type.startsWith('trade-'))).toEqual([
      {
        type: 'trade-adjust',
        tradeId: 'trade-1',
        actual_shares: 12,
        actual_price: 121.5,
        actual_amount: 1458,
      },
    ]);
    expect(refreshed.trades['trade-1']).toMatchObject({
      pending_action: 'adjusted',
      pending: true,
      actual_shares: 12,
      actual_price: 121.5,
      actual_amount: 1458,
      status: 'pending',
    });
  });

  it('flushes acknowledgement and adjusted trade actions to the server', async () => {
    mergeSubscriberNotificationSnapshot('user-1', [{
      id: 'notice-1',
      title: 'Need ack',
      type: 'trade',
      is_read: false,
      ack_required: true,
      acknowledged_at: null,
      created_at: '2026-04-03T10:00:00Z',
    }]);

    queueNotificationAck('user-1', 'notice-1');
    queueTradeAdjust('user-1', {
      id: 'trade-1',
      symbol: 'MSFT',
      action: 'sell',
      suggested_shares: 5,
      suggested_price: 300,
      suggested_amount: 1500,
      status: 'pending',
      expiresAt: '2026-04-03T12:00:00Z',
      isExpired: false,
    }, {
      actual_shares: 4,
      actual_price: 305,
    });

    const apiFetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/notifications/notice-1/ack' && options?.method === 'PUT') {
        return { acknowledged_at: '2026-04-03T10:05:00Z' };
      }

      if (path === '/api/trade/trade-1/app-adjust' && options?.method === 'POST') {
        return { actual_amount: 1220 };
      }

      throw new Error(`Unexpected call: ${path}`);
    });

    const result = await flushSubscriberInboxQueue('user-1', apiFetch as any);
    const state = loadSubscriberInboxState('user-1');

    expect(result.error).toBeNull();
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(state?.pending).toHaveLength(0);
    expect(state?.notifications[0]).toMatchObject({
      id: 'notice-1',
      is_read: true,
      pending: false,
      acknowledged_at: '2026-04-03T10:05:00Z',
    });
    expect(state?.trades['trade-1']).toMatchObject({
      status: 'adjusted',
      pending: false,
      pending_action: null,
      actual_shares: 4,
      actual_price: 305,
      actual_amount: 1220,
    });
  });

  it('reuses the same in-flight inbox flush for concurrent callers', async () => {
    mergeSubscriberNotificationSnapshot('user-1', [{
      id: 'notice-2',
      title: 'Queued read',
      type: 'trade',
      is_read: false,
      ack_required: false,
      created_at: '2026-04-03T11:00:00Z',
    }]);
    queueNotificationRead('user-1', 'notice-2');

    let releaseRequest: (() => void) | undefined;
    const apiFetch = vi.fn((path: string, options?: RequestInit) => {
      if (path === '/api/notifications/notice-2/read' && options?.method === 'PUT') {
        return new Promise(resolve => {
          releaseRequest = () => resolve({});
        });
      }

      return Promise.reject(new Error(`Unexpected call: ${path}`));
    });

    const first = flushSubscriberInboxQueue('user-1', apiFetch as any);
    const second = flushSubscriberInboxQueue('user-1', apiFetch as any);

    expect(apiFetch).toHaveBeenCalledTimes(1);

    const resolveRequest = releaseRequest;
    if (!resolveRequest) {
      throw new Error('Expected inbox flush request to be in flight');
    }
    resolveRequest();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.error).toBeNull();
    expect(secondResult.error).toBeNull();
    expect(firstResult.flushedCount).toBe(1);
    expect(secondResult.flushedCount).toBe(1);
    expect(loadSubscriberInboxState('user-1')?.pending).toHaveLength(0);
  });

  it('records network failures and supports manual queue clearing', async () => {
    mergeSubscriberNotificationSnapshot('user-1', [{
      id: 'notice-3',
      title: 'Offline read',
      type: 'trade',
      is_read: false,
      ack_required: false,
      created_at: '2026-04-03T12:00:00Z',
    }]);
    queueNotificationRead('user-1', 'notice-3');

    const result = await flushSubscriberInboxQueue('user-1', vi.fn(async () => {
      throw new Error('Failed to fetch');
    }) as any);

    expect(result.state.meta).toMatchObject({
      lastSyncAttemptAt: expect.any(String),
      lastSyncErrorAt: expect.any(String),
      lastSyncErrorCategory: 'network',
      lastSyncErrorMessage: 'Failed to fetch',
    });

    const cleared = clearSubscriberInboxQueue('user-1');
    expect(cleared.pending).toHaveLength(0);
    expect(cleared.meta.lastQueueClearedAt).toBeTruthy();
    expect(cleared.meta.lastSyncErrorCategory).toBeNull();
    expect(cleared.meta.lastSyncErrorMessage).toBeNull();
  });
});
