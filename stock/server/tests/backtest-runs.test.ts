import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IStrategyPlugin } from '../../src/core/types.js';

const mockQuery = vi.fn();
const mockQueryOne = vi.fn();
const mockTransaction = vi.fn();

const mockRankPluginsByTradeBacktest = vi.fn();
const mockRunPluginBacktest = vi.fn();
const mockCollectPluginSignalDetails = vi.fn();

const mockPluginRegistry = {
  list: vi.fn(),
  getPlugin: vi.fn(),
};

vi.mock('../db/pool.js', () => ({
  query: mockQuery,
  queryOne: mockQueryOne,
  transaction: mockTransaction,
}));

vi.mock('../../src/services/backtestStats.js', () => ({
  rankPluginsByTradeBacktest: mockRankPluginsByTradeBacktest,
  runPluginBacktest: mockRunPluginBacktest,
  collectPluginSignalDetails: mockCollectPluginSignalDetails,
}));

vi.mock('../../src/plugins/index.js', () => ({
  pluginRegistry: mockPluginRegistry,
}));

function makeHistoryRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ts: new Date(Date.UTC(2025, 0, index + 1)).toISOString(),
    o: String(100 + index),
    h: String(101 + index),
    l: String(99 + index),
    c: String(100.5 + index),
    v: '1000000',
  }));
}

describe('runAndPersistBacktest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('persists run/trades/metrics/rankings/signal-stats and marks run completed', async () => {
    const plugin: IStrategyPlugin = {
      id: 'smc-pro',
      name: 'SMC Pro',
      version: '1.0.0',
      analyze: vi.fn(),
    };

    mockPluginRegistry.getPlugin.mockReturnValue(plugin);
    mockPluginRegistry.list.mockReturnValue([plugin]);
    mockQueryOne.mockResolvedValue({ id: 'run-1' });
    mockQuery.mockResolvedValueOnce(makeHistoryRows(130));

    mockRankPluginsByTradeBacktest.mockReturnValue([
      {
        pluginId: 'smc-pro',
        totalReturnPct: 12.4,
        finalBalance: 112400,
        equityValue: 112400,
        tradeStats: {
          totalTrades: 2,
          winningTrades: 1,
          losingTrades: 1,
          winRate: 0.5,
          totalPnL: 2400,
          avgWin: 0.08,
          avgLoss: 0.03,
          profitFactor: 1.3,
          sharpeRatio: 1.1,
          maxDrawdown: 0.09,
        },
        trades: [
          {
            date: Date.UTC(2025, 1, 20),
            entryDate: Date.UTC(2025, 1, 10),
            price: 128,
            entryPrice: 121,
            quantity: 10,
            pnl: 70,
            pnlPercent: 5.7,
            fee: 1.2,
            total: 1280,
            exitReason: 'signal',
            positionSide: 'long',
          },
        ],
      },
    ]);

    mockRunPluginBacktest.mockReturnValue({
      stats: { signalCount: 8, signalWinRate: 0.62 },
      details: [],
    });

    mockCollectPluginSignalDetails.mockReturnValue([
      {
        pluginId: 'smc-pro',
        signalType: 'buy',
        symbol: 'AAPL',
        triggerTs: Date.UTC(2025, 1, 10),
        triggerPrice: 121,
        signalScore: 78,
        horizonBars: 20,
        futureReturn: 0.12,
        isSuccess: true,
        probability: 0.81,
        tripleConf: true,
        hasSFP: true,
        hasCHOCH: true,
        hasFVG: true,
      },
    ]);

    const clientQuery = vi.fn().mockResolvedValue({ rows: [] });
    mockTransaction.mockImplementation(async (fn: (client: { query: typeof clientQuery }) => Promise<unknown>) => {
      await fn({ query: clientQuery });
      return undefined;
    });

    const { runAndPersistBacktest } = await import('../services/backtestRuns.js');
    const result = await runAndPersistBacktest({
      symbol: 'AAPL',
      strategyId: 'smc-pro',
      timeframe: '1d',
      dateFrom: '2025-01-01',
      dateTo: '2025-06-30',
      createdBy: 'admin@example.com',
    });

    expect(result.runId).toBe('run-1');
    expect(result.symbol).toBe('AAPL');
    expect(result.topStrategyId).toBe('smc-pro');

    const sqls = clientQuery.mock.calls.map(call => String(call[0]));
    expect(sqls.some(sql => sql.includes('INSERT INTO backtest_metrics'))).toBe(true);
    expect(sqls.some(sql => sql.includes('INSERT INTO strategy_rankings'))).toBe(true);
    expect(sqls.some(sql => sql.includes('INSERT INTO backtest_trades'))).toBe(true);
    expect(sqls.some(sql => sql.includes('INSERT INTO signal_stats'))).toBe(true);
    expect(
      sqls.some(
        sql => sql.includes('UPDATE backtest_runs') && sql.includes("status = 'completed'"),
      ),
    ).toBe(true);
  });

  it('marks run failed when backtest execution throws', async () => {
    const plugin: IStrategyPlugin = {
      id: 'smc-pro',
      name: 'SMC Pro',
      version: '1.0.0',
      analyze: vi.fn(),
    };

    mockPluginRegistry.getPlugin.mockReturnValue(plugin);
    mockQueryOne.mockResolvedValue({ id: 'run-failed' });
    mockQuery.mockResolvedValueOnce(makeHistoryRows(130));
    mockRankPluginsByTradeBacktest.mockImplementation(() => {
      throw new Error('rank failed');
    });

    const { runAndPersistBacktest } = await import('../services/backtestRuns.js');

    await expect(
      runAndPersistBacktest({
        symbol: 'TSLA',
        strategyId: 'smc-pro',
        timeframe: '1d',
      }),
    ).rejects.toThrow('rank failed');

    const failureUpdateCall = mockQuery.mock.calls.find(call =>
      String(call[0]).includes('UPDATE backtest_runs') &&
      String(call[0]).includes("status = 'failed'"),
    );
    expect(failureUpdateCall).toBeTruthy();
    expect(failureUpdateCall?.[1]?.[0]).toBe('run-failed');
  });
});

