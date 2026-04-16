import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockPoolQuery = vi.fn();
const mockQuery = vi.fn();
const mockGetCache = vi.fn();
const mockSetCache = vi.fn();
const mockDelCache = vi.fn();

let dirtyFlag = false;
let refreshLock = false;
let recentRefresh = false;

const mockRedisGet = vi.fn(async (key: string) => {
  if (key === 'state:active_symbols:dirty') return dirtyFlag ? '1' : null;
  if (key === 'lock:active_symbols:refresh') return refreshLock ? '1' : null;
  if (key === 'state:active_symbols:refreshed') return recentRefresh ? String(Date.now()) : null;
  return null;
});

const mockRedisSet = vi.fn(async (key: string) => {
  if (key === 'lock:active_symbols:refresh') {
    if (refreshLock) return null;
    refreshLock = true;
    return 'OK';
  }
  return 'OK';
});

const mockRedisSetex = vi.fn(async (key: string, _ttl: number, _value: string) => {
  if (key === 'state:active_symbols:dirty') dirtyFlag = true;
  if (key === 'state:active_symbols:refreshed') recentRefresh = true;
  return 'OK';
});

const mockRedisDel = vi.fn(async (key: string) => {
  if (key === 'state:active_symbols:dirty') dirtyFlag = false;
  if (key === 'lock:active_symbols:refresh') refreshLock = false;
  return 1;
});

vi.mock('../db/pool.js', () => ({
  pool: {
    query: mockPoolQuery,
  },
  query: mockQuery,
}));

vi.mock('../core/cache.js', () => ({
  getCache: mockGetCache,
  setCache: mockSetCache,
  delCache: mockDelCache,
  redis: {
    get: mockRedisGet,
    set: mockRedisSet,
    setex: mockRedisSetex,
    del: mockRedisDel,
  },
}));

describe('activeSymbols service', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    dirtyFlag = false;
    refreshLock = false;
    recentRefresh = false;
    mockGetCache.mockResolvedValue(null);
    mockQuery.mockResolvedValue([{ symbol: 'AAPL' }, { symbol: 'MSFT' }]);
    mockPoolQuery.mockResolvedValue({ rows: [] });
  });

  it('refreshes once, caches the symbol list, and reuses cache afterwards', async () => {
    const { loadActiveSymbols } = await import('../services/activeSymbols.js');

    const first = await loadActiveSymbols({ refreshSource: 'TestScanner' });
    expect(first).toEqual(['AAPL', 'MSFT']);
    expect(mockPoolQuery).toHaveBeenCalledTimes(1);
    expect(mockPoolQuery).toHaveBeenCalledWith('REFRESH MATERIALIZED VIEW CONCURRENTLY active_symbols');
    expect(mockSetCache).toHaveBeenCalledWith('active_symbols', ['AAPL', 'MSFT'], 60);

    mockGetCache.mockResolvedValue(['AAPL', 'MSFT']);
    const second = await loadActiveSymbols({ refreshSource: 'TestScanner' });

    expect(second).toEqual(['AAPL', 'MSFT']);
    expect(mockPoolQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('marks the universe dirty and forces a new refresh on the next load', async () => {
    const { loadActiveSymbols, markActiveSymbolsDirty } = await import('../services/activeSymbols.js');

    await loadActiveSymbols({ refreshSource: 'TestScanner' });
    expect(mockPoolQuery).toHaveBeenCalledTimes(1);

    mockGetCache.mockResolvedValue(null);
    await markActiveSymbolsDirty();
    expect(mockDelCache).toHaveBeenCalledWith('active_symbols');
    expect(dirtyFlag).toBe(true);

    await loadActiveSymbols({ refreshSource: 'TestScanner' });
    expect(mockPoolQuery).toHaveBeenCalledTimes(2);
    expect(dirtyFlag).toBe(false);
  });
});