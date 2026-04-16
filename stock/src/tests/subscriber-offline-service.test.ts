import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSubscriberOfflineQueue,
  flushSubscriberOfflineQueue,
  loadSubscriberOfflineState,
  mergeSubscriberRemoteSnapshot,
  queueAccountDraftUpdate,
  queuePortfolioDelete,
  queuePortfolioSave,
  queueWatchlistAdd,
  queueWatchlistDelete,
  queueWatchlistUpdate,
} from '../modules/subscriber/services/subscriberOfflineService';

describe('subscriber offline service', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('collapses local watchlist add, update, and delete before sync', () => {
    const added = queueWatchlistAdd('user-1', { symbol: 'aapl', notify: true });
    const tempId = added.watchlist[0]?.id;

    expect(added.watchlist[0]).toMatchObject({
      symbol: 'AAPL',
      notify: true,
      pending: true,
    });
    expect(added.pending).toHaveLength(1);

    const updated = queueWatchlistUpdate('user-1', String(tempId), { notify: false });
    expect(updated.watchlist[0]).toMatchObject({
      id: tempId,
      symbol: 'AAPL',
      notify: false,
      pending: true,
    });
    expect(updated.pending).toHaveLength(1);

    const deleted = queueWatchlistDelete('user-1', String(tempId));
    expect(deleted.watchlist).toHaveLength(0);
    expect(deleted.pending).toHaveLength(0);
  });

  it('keeps pending local changes on top of fresh remote snapshots', () => {
    mergeSubscriberRemoteSnapshot('user-1', {
      account: {
        totalCapital: 50000,
        currency: 'USD',
        locale: 'zh-TW',
        timezone: 'Asia/Taipei',
      },
      watchlist: [{
        id: 'watch-1',
        symbol: 'AAPL',
        notify: true,
        min_score: 65,
        created_at: '2026-04-02T10:00:00Z',
      }],
    });

    queueWatchlistUpdate('user-1', 'watch-1', { notify: false });

    const merged = mergeSubscriberRemoteSnapshot('user-1', {
      watchlist: [{
        id: 'watch-1',
        symbol: 'AAPL',
        notify: true,
        min_score: 65,
        created_at: '2026-04-02T10:00:00Z',
      }],
    });

    expect(merged.watchlist[0]).toMatchObject({
      id: 'watch-1',
      symbol: 'AAPL',
      notify: false,
      pending: true,
    });
  });

  it('rewrites temp ids after watchlist sync and replays follow-up updates', async () => {
    const added = queueWatchlistAdd('user-1', { symbol: 'msft', notify: true });
    const tempId = String(added.watchlist[0]?.id);
    queueWatchlistUpdate('user-1', tempId, { notify: false });

    const apiFetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/watchlist' && options?.method === 'POST') {
        return {
          id: 'watch-remote-1',
          symbol: 'MSFT',
          notify: false,
          min_score: 65,
          created_at: '2026-04-02T10:30:00Z',
        };
      }

      throw new Error(`Unexpected call: ${path}`);
    });

    const result = await flushSubscriberOfflineQueue('user-1', apiFetch as any);
    const state = loadSubscriberOfflineState('user-1');

    expect(result.error).toBeNull();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith('/api/watchlist', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        symbol: 'MSFT',
        notify: false,
        min_score: 65,
      }),
    }));
    expect(state?.pending).toHaveLength(0);
    expect(state?.watchlist[0]).toMatchObject({
      id: 'watch-remote-1',
      symbol: 'MSFT',
      notify: false,
      pending: false,
    });
  });

  it('flushes queued watchlist deletes to the backend', async () => {
    mergeSubscriberRemoteSnapshot('user-watch-delete', {
      watchlist: [{
        id: 'watch-1',
        symbol: 'AAPL',
        notify: true,
        min_score: 65,
        created_at: '2026-04-02T10:00:00Z',
      }],
    });

    const queued = queueWatchlistDelete('user-watch-delete', 'watch-1');
    expect(queued.watchlist).toHaveLength(0);
    expect(queued.pending).toEqual([{ type: 'watchlist-delete', id: 'watch-1' }]);

    const apiFetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/watchlist/watch-1' && options?.method === 'DELETE') {
        return { message: 'Deleted successfully' };
      }

      throw new Error(`Unexpected call: ${path}`);
    });

    const result = await flushSubscriberOfflineQueue('user-watch-delete', apiFetch as any);

    expect(result.error).toBeNull();
    expect(apiFetch).toHaveBeenCalledWith('/api/watchlist/watch-1', expect.objectContaining({ method: 'DELETE' }));
    expect(loadSubscriberOfflineState('user-watch-delete')?.pending).toHaveLength(0);
    expect(loadSubscriberOfflineState('user-watch-delete')?.watchlist).toHaveLength(0);
  });

  it('reuses the same in-flight flush for concurrent callers', async () => {
    queueWatchlistAdd('user-1', { symbol: 'tsla', notify: true });

    let releaseRequest: (() => void) | undefined;
    const apiFetch = vi.fn((path: string, options?: RequestInit) => {
      if (path === '/api/watchlist' && options?.method === 'POST') {
        return new Promise(resolve => {
          releaseRequest = () => resolve({
            id: 'watch-remote-2',
            symbol: 'TSLA',
            notify: true,
            min_score: 65,
            created_at: '2026-04-02T10:45:00Z',
          });
        });
      }

      return Promise.reject(new Error(`Unexpected call: ${path}`));
    });

    const first = flushSubscriberOfflineQueue('user-1', apiFetch as any);
    const second = flushSubscriberOfflineQueue('user-1', apiFetch as any);

    expect(apiFetch).toHaveBeenCalledTimes(1);

    const resolveRequest = releaseRequest;
    if (!resolveRequest) {
      throw new Error('Expected watchlist flush request to be in flight');
    }
    resolveRequest();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.error).toBeNull();
    expect(secondResult.error).toBeNull();
    expect(firstResult.flushedCount).toBe(1);
    expect(secondResult.flushedCount).toBe(1);
    expect(loadSubscriberOfflineState('user-1')?.pending).toHaveLength(0);
  });

  it('records validation failures and supports manual queue clearing', async () => {
    queueWatchlistAdd('user-1', { symbol: 'amd', notify: true });

    const result = await flushSubscriberOfflineQueue('user-1', vi.fn(async () => {
      throw new Error('Watchlist limit reached (5 symbols)');
    }) as any);

    expect(result.state.meta).toMatchObject({
      lastSyncAttemptAt: expect.any(String),
      lastSyncErrorAt: expect.any(String),
      lastSyncErrorCategory: 'validation',
      lastSyncErrorMessage: 'Watchlist limit reached (5 symbols)',
    });

    const cleared = clearSubscriberOfflineQueue('user-1');
    expect(cleared.pending).toHaveLength(0);
    expect(cleared.meta.lastQueueClearedAt).toBeTruthy();
    expect(cleared.meta.lastSyncErrorCategory).toBeNull();
    expect(cleared.meta.lastSyncErrorMessage).toBeNull();
  });

  it('stores only the latest account draft and collapses unsynced portfolio additions', () => {
    queueAccountDraftUpdate('user-1', {
      total_capital: 50000,
      currency: 'USD',
      locale: 'en-US',
      timezone: 'America/New_York',
    });
    const accountState = queueAccountDraftUpdate('user-1', {
      total_capital: 80000,
      currency: 'TWD',
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
    });
    const portfolioAdded = queuePortfolioSave('user-1', {
      symbol: 'NVDA',
      shares: 10,
      avg_cost: 100,
    });
    const tempId = String(portfolioAdded.portfolio[0]?.id);
    const portfolioUpdated = queuePortfolioSave('user-1', {
      symbol: 'NVDA',
      shares: 12,
      avg_cost: 101,
    });
    const portfolioDeleted = queuePortfolioDelete('user-1', tempId);

    expect(accountState.account).toMatchObject({
      totalCapital: 80000,
      currency: 'TWD',
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
    });
    expect(accountState.pending.filter(item => item.type === 'account-upsert')).toHaveLength(1);
    expect(portfolioUpdated.portfolio[0]).toMatchObject({
      symbol: 'NVDA',
      shares: 12,
      avg_cost: 101,
      pending: true,
    });
    expect(portfolioDeleted.portfolio).toHaveLength(0);
    expect(portfolioDeleted.pending.filter(item => item.type.startsWith('portfolio'))).toHaveLength(0);
  });

  it('drops invalid account-upsert payloads before enqueueing sync', () => {
    const invalidState = queueAccountDraftUpdate('user-account-invalid', {
      total_capital: 0,
      currency: 'abc',
    });

    expect(invalidState.pending.filter(item => item.type === 'account-upsert')).toHaveLength(0);

    const validState = queueAccountDraftUpdate('user-account-invalid', {
      total_capital: 35000,
      currency: 'usd',
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
    });

    expect(validState.pending.filter(item => item.type === 'account-upsert')).toHaveLength(1);
    expect(validState.pending[0]).toMatchObject({
      type: 'account-upsert',
      payload: {
        total_capital: 35000,
        currency: 'USD',
        locale: 'zh-TW',
        timezone: 'Asia/Taipei',
      },
    });
  });

  it('normalizes new portfolio drafts before enqueuing sync operations', () => {
    const state = queuePortfolioSave('user-normalize', {
      symbol: ' sol ',
      shares: 0,
      avg_cost: 0,
      target_profit: 15,
      stop_loss: 8,
      notes: null,
    });

    expect(state.portfolio[0]).toMatchObject({
      symbol: 'SOL',
      shares: 1,
      avg_cost: 1,
      target_profit: 0.15,
      stop_loss: 0.08,
      pending: true,
    });

    const pending = state.pending.find(item => item.type === 'portfolio-add');
    expect(pending).toMatchObject({
      type: 'portfolio-add',
      payload: {
        symbol: 'SOL',
        shares: 1,
        avg_cost: 1,
        target_profit: 0.15,
        stop_loss: 0.08,
        notify: true,
        notes: null,
      },
    });
  });

  it('flushes queued portfolio deletes to the backend', async () => {
    mergeSubscriberRemoteSnapshot('user-portfolio-delete', {
      portfolio: [{
        id: 'portfolio-1',
        symbol: 'ORCL',
        shares: 4,
        avg_cost: 90,
        total_capital: 360,
        target_profit: 0.15,
        stop_loss: 0.08,
        notify: true,
        notes: null,
        updated_at: '2026-04-07T12:00:00.000Z',
      }],
    });

    const queued = queuePortfolioDelete('user-portfolio-delete', 'portfolio-1');
    expect(queued.portfolio).toHaveLength(0);
    expect(queued.pending).toEqual([{ type: 'portfolio-delete', id: 'portfolio-1' }]);

    const apiFetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/portfolio/portfolio-1' && options?.method === 'DELETE') {
        return { message: 'Deleted' };
      }

      throw new Error(`Unexpected call: ${path}`);
    });

    const result = await flushSubscriberOfflineQueue('user-portfolio-delete', apiFetch as any);

    expect(result.error).toBeNull();
    expect(apiFetch).toHaveBeenCalledWith('/api/portfolio/portfolio-1', expect.objectContaining({ method: 'DELETE' }));
    expect(loadSubscriberOfflineState('user-portfolio-delete')?.pending).toHaveLength(0);
    expect(loadSubscriberOfflineState('user-portfolio-delete')?.portfolio).toHaveLength(0);
  });

  it('blocks new portfolio drafts beyond the current plan limit while still allowing updates', () => {
    mergeSubscriberRemoteSnapshot('user-plan-limit', {
      account: {
        plan: 'free',
      },
      portfolio: [
        {
          id: 'portfolio-1',
          symbol: 'AAPL',
          shares: 5,
          avg_cost: 100,
          total_capital: 500,
          target_profit: 0.15,
          stop_loss: 0.08,
          notify: true,
          notes: null,
          updated_at: '2026-04-07T12:00:00.000Z',
        },
        {
          id: 'portfolio-2',
          symbol: 'MSFT',
          shares: 3,
          avg_cost: 200,
          total_capital: 600,
          target_profit: 0.15,
          stop_loss: 0.08,
          notify: true,
          notes: null,
          updated_at: '2026-04-07T12:00:00.000Z',
        },
        {
          id: 'portfolio-3',
          symbol: 'ORCL',
          shares: 4,
          avg_cost: 90,
          total_capital: 360,
          target_profit: 0.15,
          stop_loss: 0.08,
          notify: true,
          notes: null,
          updated_at: '2026-04-07T12:00:00.000Z',
        },
      ],
    });

    expect(() => queuePortfolioSave('user-plan-limit', {
      symbol: 'NVDA',
      shares: 1,
      avg_cost: 120,
    })).toThrow('目前方案最多可持有 3 個標的，請先移除舊持倉或升級方案。');

    const updated = queuePortfolioSave('user-plan-limit', {
      symbol: 'ORCL',
      shares: 6,
      avg_cost: 95,
    });

    expect(updated.portfolio.find(item => item.symbol === 'ORCL')).toMatchObject({
      shares: 6,
      avg_cost: 95,
      pending: true,
    });
  });

  it('pauses auto retry after validation errors until queue changes', async () => {
    const added = queueWatchlistAdd('user-validation', { symbol: 'amd', notify: true });
    const tempId = String(added.watchlist[0]?.id);

    const apiFetch = vi.fn(async () => {
      throw new Error('Watchlist limit reached (5 symbols)');
    });

    const first = await flushSubscriberOfflineQueue('user-validation', apiFetch as any);
    expect(first.error).toBeInstanceOf(Error);
    expect(first.state.pending).toHaveLength(1);
    expect(apiFetch).toHaveBeenCalledTimes(1);

    const second = await flushSubscriberOfflineQueue('user-validation', apiFetch as any);
    expect(second.error).toBeNull();
    expect(second.state.pending).toHaveLength(1);
    expect(apiFetch).toHaveBeenCalledTimes(1);

    queueWatchlistUpdate('user-validation', tempId, { notify: false });
    await flushSubscriberOfflineQueue('user-validation', apiFetch as any);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('allows manual retry to bypass paused validation state', async () => {
    queueWatchlistAdd('user-force-retry', { symbol: 'amd', notify: true });

    const apiFetch = vi.fn()
      .mockRejectedValueOnce(new Error('Watchlist limit reached (5 symbols)'))
      .mockResolvedValueOnce({
        id: 'watch-remote-force-1',
        symbol: 'AMD',
        notify: true,
        min_score: 65,
        created_at: '2026-04-05T10:00:00Z',
      });

    const first = await flushSubscriberOfflineQueue('user-force-retry', apiFetch as any);
    expect(first.error).toBeInstanceOf(Error);
    expect(first.state.pending).toHaveLength(1);

    const forced = await flushSubscriberOfflineQueue('user-force-retry', apiFetch as any, { force: true });
    expect(forced.error).toBeNull();
    expect(forced.flushedCount).toBe(1);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(loadSubscriberOfflineState('user-force-retry')?.pending).toHaveLength(0);
  });

  it('normalizes legacy pending portfolio payloads before flush', async () => {
    localStorage.setItem('subscriber_offline_v1:user-legacy', JSON.stringify({
      version: 1,
      account: {
        name: null,
        email: 'legacy@example.com',
        totalCapital: 50000,
        currency: 'USD',
        locale: 'zh-TW',
        timezone: 'Asia/Taipei',
      },
      watchlist: [],
      portfolio: [{
        id: 'local:portfolio:legacy-1',
        symbol: 'sol',
        shares: '2',
        avg_cost: '120',
        total_capital: '240',
        target_profit: '15',
        stop_loss: '8',
        notify: 'true',
        notes: null,
        updated_at: '2026-04-03T12:00:00.000Z',
      }],
      pending: [{
        type: 'portfolio-add',
        tempId: 'local:portfolio:legacy-1',
        payload: {
          symbol: 'sol',
          shares: '2',
          avg_cost: '120',
          target_profit: '15',
          stop_loss: '8',
          notify: 'true',
          notes: null,
          updated_at: '2026-04-03T12:00:00.000Z',
        },
      }],
      meta: {},
    }));

    const apiFetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/portfolio' && options?.method === 'POST') {
        expect(options.body).toBeDefined();
        const payload = JSON.parse(String(options.body));
        expect(payload).toEqual({
          symbol: 'SOL',
          shares: 2,
          avg_cost: 120,
          target_profit: 0.15,
          stop_loss: 0.08,
          notify: true,
          notes: null,
        });

        return {
          id: 'portfolio-remote-1',
          symbol: 'SOL',
          shares: 2,
          avg_cost: 120,
          total_capital: 240,
          target_profit: 0.15,
          stop_loss: 0.08,
          notify: true,
          notes: null,
          updated_at: '2026-04-03T12:01:00.000Z',
        };
      }

      throw new Error(`Unexpected call: ${path}`);
    });

    const result = await flushSubscriberOfflineQueue('user-legacy', apiFetch as any);
    const state = loadSubscriberOfflineState('user-legacy');

    expect(result.error).toBeNull();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(state?.pending).toHaveLength(0);
    expect(state?.portfolio[0]).toMatchObject({
      id: 'portfolio-remote-1',
      symbol: 'SOL',
      shares: 2,
      avg_cost: 120,
      target_profit: 0.15,
      stop_loss: 0.08,
      notify: true,
      pending: false,
    });
  });
});