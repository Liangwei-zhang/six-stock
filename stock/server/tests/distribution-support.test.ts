import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();
const mockQueryOne = vi.fn();

vi.mock('../db/pool.js', () => ({
  query: mockQuery,
  queryOne: mockQueryOne,
}));

describe('distributionSupport batching helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('groups pending actions by user in a single query', async () => {
    mockQuery.mockResolvedValue([
      { user_id: 'user-1', action: 'buy' },
      { user_id: 'user-1', action: 'add' },
      { user_id: 'user-2', action: 'sell' },
    ]);

    const { loadPendingTradeActions } = await import('../services/distributionSupport.js');
    const pending = await loadPendingTradeActions(['user-1', 'user-2'], 'AAPL', ['buy', 'add', 'sell']);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('SELECT DISTINCT user_id, action::text AS action'),
      [['user-1', 'user-2'], 'AAPL', ['buy', 'add', 'sell']],
    );
    expect(Array.from(pending.get('user-1') ?? [])).toEqual(['buy', 'add']);
    expect(Array.from(pending.get('user-2') ?? [])).toEqual(['sell']);
  });

  it('loads aggregated portfolio totals once for all users', async () => {
    mockQuery.mockResolvedValue([
      { user_id: 'user-1', total_capital: '1200.55' },
      { user_id: 'user-2', total_capital: '0' },
    ]);

    const { loadPortfolioTotals } = await import('../services/distributionSupport.js');
    const totals = await loadPortfolioTotals(['user-1', 'user-2']);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('SELECT user_id, COALESCE(SUM(total_capital), 0)::text AS total_capital'),
      [['user-1', 'user-2']],
    );
    expect(totals.get('user-1')).toBe(1200.55);
    expect(totals.get('user-2')).toBe(0);
  });
});