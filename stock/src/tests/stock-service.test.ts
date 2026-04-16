import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WatchlistItem } from '../types';

const mockGetWatchlist = vi.fn();
const mockUpsertWatchlistItem = vi.fn();
const mockRemoveWatchlistItem = vi.fn();
const mockPruneOldHistory = vi.fn();
const mockQueryOHLCV = vi.fn();
const mockSaveOHLCV = vi.fn();
const mockGetCachedQuote = vi.fn();
const mockCacheQuote = vi.fn();
const mockFetchHistory = vi.fn();
const mockFetchQuote = vi.fn();
const mockGetSymbolInfo = vi.fn();

vi.mock('../services/storageService', () => ({
  SIX_MONTHS_MS: 6 * 30 * 24 * 3600 * 1000,
  getWatchlist: mockGetWatchlist,
  upsertWatchlistItem: mockUpsertWatchlistItem,
  removeWatchlistItem: mockRemoveWatchlistItem,
  pruneOldHistory: mockPruneOldHistory,
}));

vi.mock('../db/market-db', () => ({
  marketDB: {
    queryOHLCV: mockQueryOHLCV,
    saveOHLCV: mockSaveOHLCV,
    getCachedQuote: mockGetCachedQuote,
    cacheQuote: mockCacheQuote,
  },
}));

vi.mock('../core/data-source-registry', () => ({
  dataSourceRegistry: {
    fetchHistory: mockFetchHistory,
    fetchQuote: mockFetchQuote,
  },
}));

vi.mock('../services/searchService', () => ({
  getSymbolInfo: mockGetSymbolInfo,
}));

describe('stockService subscriber sync', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.clearAllMocks();

    mockGetWatchlist.mockResolvedValue([
      {
        symbol: 'LOCAL',
        name: 'Local Only',
        addedAt: 1,
        assetType: 'equity',
        exchange: 'NMS',
        syncSource: 'local',
      },
    ]);
    mockQueryOHLCV.mockResolvedValue([]);
    mockFetchHistory.mockResolvedValue([]);
    mockFetchQuote.mockResolvedValue(null);
    mockGetCachedQuote.mockResolvedValue(null);
    mockGetSymbolInfo.mockImplementation(async (symbol: string) => ({
      symbol,
      name: `${symbol} Inc.`,
      assetType: symbol === 'QQQ' ? 'etf' : 'equity',
      exchange: 'NMS',
    }));
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('loads the subscriber watchlist and portfolio into the desktop universe', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/watchlist')) {
        return new Response(JSON.stringify([
          {
            id: 'watch-1',
            symbol: 'AAPL',
            name: 'Apple Inc.',
            asset_type: 'equity',
            created_at: '2026-04-05T10:00:00.000Z',
          },
          {
            id: 'watch-2',
            symbol: 'QQQ',
            name: 'Invesco QQQ Trust',
            asset_type: 'etf',
            created_at: '2026-04-05T11:00:00.000Z',
          },
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (url.includes('/api/portfolio')) {
        return new Response(JSON.stringify([
          {
            id: 'portfolio-1',
            symbol: 'AAPL',
            name: 'Apple Inc.',
            asset_type: 'equity',
            updated_at: '2026-04-05T12:00:00.000Z',
          },
          {
            id: 'portfolio-2',
            symbol: 'MSFT',
            name: 'Microsoft Corp.',
            asset_type: 'equity',
            updated_at: '2026-04-05T12:30:00.000Z',
          },
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      throw new Error(`Unexpected fetch url: ${url}`);
    }));

    const { stockService } = await import('../services/stockService');

    await stockService.init({ token: 'subscriber-token', userId: 'user-1' });

    expect(stockService.usesSubscriberUniverse()).toBe(true);
    expect(stockService.getAvailableStocks()).toEqual(['AAPL', 'QQQ', 'MSFT']);
    expect(stockService.getWatchlistItem('AAPL')?.syncSource).toBe('subscriber_both');
    expect(stockService.getWatchlistItem('AAPL')?.remoteId).toBe('watch-1');
    expect(stockService.getWatchlistItem('MSFT')?.syncSource).toBe('subscriber_portfolio');
  });

  it('restores the local desktop watchlist after subscriber sync is cleared', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/watchlist')) {
        return new Response(JSON.stringify([
          {
            id: 'watch-1',
            symbol: 'AAPL',
            name: 'Apple Inc.',
            asset_type: 'equity',
            created_at: '2026-04-05T10:00:00.000Z',
          },
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (url.includes('/api/portfolio')) {
        return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      throw new Error(`Unexpected fetch url: ${url}`);
    }));

    const { stockService } = await import('../services/stockService');

    await stockService.init({ token: 'subscriber-token', userId: 'user-1' });
    expect(stockService.getAvailableStocks()).toEqual(['AAPL']);

    await stockService.syncSubscriberUniverse(null);

    expect(stockService.usesSubscriberUniverse()).toBe(false);
    expect(stockService.getAvailableStocks()).toEqual(['LOCAL']);
    expect(stockService.getWatchlistItem('LOCAL')?.syncSource).toBe('local');
  });

  it('treats 401 subscriber endpoints as auth failure and falls back to the local desktop watchlist', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => (
      new Response(JSON.stringify({ error: '未授權，請先登入' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    )));

    const { stockService } = await import('../services/stockService');

    const status = await stockService.init({ token: 'expired-token', userId: 'user-1' });

    expect(status).toBe('auth_failed');
    expect(stockService.usesSubscriberUniverse()).toBe(false);
    expect(stockService.getAvailableStocks()).toEqual(['LOCAL']);
  });
});