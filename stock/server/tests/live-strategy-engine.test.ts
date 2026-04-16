import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StrategyResult } from '../../src/core/types.js';
import type { StockData } from '../../src/types/index.js';

const cacheStore = new Map<string, unknown>();
const mockQuery = vi.fn();
const mockQueryOne = vi.fn();

vi.mock('../core/cache.js', () => ({
  getCache: vi.fn(async (key: string) => cacheStore.get(key) ?? null),
  setCache: vi.fn(async (key: string, value: unknown) => {
    cacheStore.set(key, value);
  }),
}));

vi.mock('../db/pool.js', () => ({
  query: mockQuery,
  queryOne: mockQueryOne,
}));

function createPluginModule(id: string, name: string, resultFactory: (symbol: string, data: StockData[]) => StrategyResult) {
  return {
    default: class {},
    [classNameFor(id)]: class {
      id = id;
      name = name;
      version = '1.0.0';
      description = `${name} plugin`;
      author = 'test';
      analyze(data: StockData[], symbol: string) {
        return resultFactory(symbol, data);
      }
    },
  };
}

function classNameFor(id: string) {
  switch (id) {
    case 'smc-pro': return 'SMCProPlugin';
    case 'smc-gen3': return 'SMCGen3Plugin';
    case 'trend-follow': return 'TrendFollowPlugin';
    case 'mean-reversion': return 'MeanReversionPlugin';
    case 'volume-breakout': return 'VolumeBreakoutPlugin';
    case 'macd-crossover': return 'MacdCrossoverPlugin';
    default: return 'CompositeEnsemblePlugin';
  }
}

function makeResult(pluginId: string, buyScore: number, probability: number, reasons: string[]): StrategyResult {
  return {
    symbol: 'AAPL',
    price: 120,
    indicators: {} as any,
    buySignal: {
      signal: true,
      level: buyScore >= 75 ? 'high' : buyScore >= 60 ? 'medium' : 'low',
      score: buyScore,
      reasons,
    },
    sellSignal: {
      signal: false,
      level: null,
      score: 10,
      reasons: [],
    },
    prediction: {
      type: 'bottom',
      probability,
      signals: reasons,
      recommendation: 'watch',
    },
    pluginId,
    computedAt: Date.now(),
    metadata: {},
  };
}

vi.mock('../../src/plugins/smc-pro.js', () =>
  createPluginModule('smc-pro', 'SMC Pro', () => makeResult('smc-pro', 82, 0.82, ['smc strong'])) as any);
vi.mock('../../src/plugins/trend-follow.js', () =>
  createPluginModule('trend-follow', 'Trend Follow', () => makeResult('trend-follow', 63, 0.61, ['trend ok'])) as any);
vi.mock('../../src/plugins/mean-reversion.js', () =>
  createPluginModule('mean-reversion', 'Mean Reversion', () => makeResult('mean-reversion', 59, 0.58, ['mean weak'])) as any);
vi.mock('../../src/plugins/volume-breakout.js', () =>
  createPluginModule('volume-breakout', 'Volume Breakout', () => makeResult('volume-breakout', 68, 0.66, ['volume'])) as any);
vi.mock('../../src/plugins/macd-crossover.js', () =>
  createPluginModule('macd-crossover', 'MACD', () => makeResult('macd-crossover', 55, 0.55, ['macd'])) as any);
vi.mock('../../src/plugins/smc-gen3.js', () =>
  createPluginModule('smc-gen3', 'SMC Gen3', () => makeResult('smc-gen3', 72, 0.73, ['smc gen3'])) as any);
vi.mock('../../src/plugins/composite-ensemble.js', () =>
  createPluginModule('composite-ensemble', 'Composite', () => makeResult('composite-ensemble', 70, 0.69, ['ensemble'])) as any);

function buildHistory(): StockData[] {
  const history: StockData[] = [];
  let price = 100;
  for (let i = 0; i < 80; i += 1) {
    price += 0.7;
    history.push({
      symbol: 'AAPL',
      name: 'AAPL',
      price,
      close: price,
      change: 0.7,
      changePercent: 0.6,
      volume: 1_000_000 + i * 100,
      open: price - 0.4,
      high: price + 0.8,
      low: price - 0.9,
      timestamp: Date.UTC(2025, 0, 1 + i),
    });
  }
  return history;
}

describe('liveStrategyEngine', () => {
  beforeEach(() => {
    cacheStore.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it('selects the strongest candidate using ranking, regime and evidence', async () => {
    mockQuery.mockResolvedValueOnce([
      {
        strategy_id: 'trend-follow',
        rank: 1,
        score: 120,
        win_rate: 0.55,
        total_return_pct: 0.1,
        trade_count: 30,
        computed_at: '2026-03-31T00:00:00Z',
      },
      {
        strategy_id: 'smc-pro',
        rank: 2,
        score: 110,
        win_rate: 0.64,
        total_return_pct: 0.14,
        trade_count: 28,
        computed_at: '2026-03-31T00:00:00Z',
      },
    ]);

    mockQueryOne
      .mockResolvedValueOnce({
        recent_symbol_count: '3',
        recent_symbol_success_rate: '0.33',
        recent_symbol_avg_return: '0.01',
        base_symbol_count: '12',
        base_symbol_success_rate: '0.45',
        recent_global_count: '15',
        recent_global_success_rate: '0.48',
        recent_global_avg_return: '0.01',
      })
      .mockResolvedValueOnce({
        recent_symbol_count: '8',
        recent_symbol_success_rate: '0.75',
        recent_symbol_avg_return: '0.04',
        base_symbol_count: '24',
        base_symbol_success_rate: '0.61',
        recent_global_count: '18',
        recent_global_success_rate: '0.7',
        recent_global_avg_return: '0.03',
      });

    const { analyzeWithPreferredStrategy } = await import('../services/liveStrategyEngine.js');
    const result = await analyzeWithPreferredStrategy('AAPL', buildHistory(), '1d');

    expect(result).not.toBeNull();
    expect(result?.selection.strategyId).toBe('smc-pro');
    expect(result?.selection.regime).toBe('trend_up');
    expect(result?.selection.confidenceBucket).toBe('high');
    expect(result?.candidates[0].strategyId).toBe('smc-pro');
    expect(result?.alertDecision.buyAllowed).toBe(true);
    expect(result?.alertDecision.suppressedReasons).toEqual([]);
  });

  it('suppresses buy decisions when evidence shows strong degradation', async () => {
    mockQuery.mockResolvedValueOnce([
      {
        strategy_id: 'smc-pro',
        rank: 1,
        score: 105,
        win_rate: 0.57,
        total_return_pct: 0.09,
        trade_count: 22,
        computed_at: '2026-03-31T00:00:00Z',
      },
    ]);

    mockQueryOne.mockResolvedValueOnce({
      recent_symbol_count: '7',
      recent_symbol_success_rate: '0.18',
      recent_symbol_avg_return: '-0.05',
      base_symbol_count: '30',
      base_symbol_success_rate: '0.62',
      recent_global_count: '18',
      recent_global_success_rate: '0.35',
      recent_global_avg_return: '-0.03',
    });

    const { analyzeWithPreferredStrategy } = await import('../services/liveStrategyEngine.js');
    const result = await analyzeWithPreferredStrategy('AAPL', buildHistory(), '1d');

    expect(result).not.toBeNull();
    expect(result?.selection.strategyId).toBe('smc-pro');
    expect(result?.alertDecision.buyAllowed).toBe(false);
    expect(result?.alertDecision.suppressedReasons).toContain('strategy-degradation-detected');
    expect(result?.alertDecision.suppressedReasons).toContain('recent-regime-confidence-evidence-weak');
  });
});
