import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();

vi.mock('../db/pool.js', () => ({
  query: mockQuery,
}));

describe('tradeSuggestions batching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQuery.mockResolvedValue([]);
  });

  it('inserts multiple pending trades in a single batch query', async () => {
    const { insertPendingTrades } = await import('../services/tradeSuggestions.js');

    await insertPendingTrades([
      {
        id: 'trade-1',
        userId: 'user-1',
        symbol: 'AAPL',
        action: 'buy',
        suggestedShares: 10,
        suggestedPrice: 180.5,
        suggestedAmount: 1805,
        signalId: 'signal-1',
        linkToken: 'token-1',
        linkSig: 'sig-1',
        expiresAt: '2026-04-02T12:00:00.000Z',
      },
      {
        id: 'trade-2',
        userId: 'user-2',
        symbol: 'MSFT',
        action: 'sell',
        suggestedShares: 4,
        suggestedPrice: 420.25,
        suggestedAmount: 1681,
        signalId: 'signal-2',
        linkToken: 'token-2',
        linkSig: 'sig-2',
        expiresAt: '2026-04-02T12:00:00.000Z',
        extra: {
          stage: 'tp1',
        },
      },
    ]);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO trade_log'),
      [expect.any(String)],
    );

    const payload = JSON.parse(mockQuery.mock.calls[0]?.[1]?.[0] as string);
    expect(payload).toHaveLength(2);
    expect(payload[0]).toMatchObject({
      id: 'trade-1',
      user_id: 'user-1',
      symbol: 'AAPL',
      action: 'buy',
      signal_id: 'signal-1',
    });
    expect(payload[1]).toMatchObject({
      id: 'trade-2',
      user_id: 'user-2',
      symbol: 'MSFT',
      action: 'sell',
      signal_id: 'signal-2',
      extra: {
        stage: 'tp1',
      },
    });
  });
});