import { config, backtestRefreshEnabled } from '../core/config.js';
import { redis } from '../core/cache.js';
import { query } from '../db/pool.js';
import { loadActiveSymbols } from './activeSymbols.js';
import { runAndPersistBacktest } from './backtestRuns.js';

const LOCK_KEY = 'lock:backtest-refresh-cycle';

type StopFn = () => void;

let intervalHandle: NodeJS.Timeout | null = null;
let running = false;

function isoDate(daysAgo = 0): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

async function loadCandidateSymbols(limit: number): Promise<string[]> {
  return loadActiveSymbols({ limit, refreshSource: 'BacktestRefresh' });
}

async function loadStaleSymbols(symbols: string[]): Promise<string[]> {
  if (symbols.length === 0) return [];

  const rows = await query<{ scope_value: string }>(
    `SELECT symbol.scope_value
     FROM unnest($1::text[]) AS symbol(scope_value)
     LEFT JOIN LATERAL (
       SELECT finished_at
       FROM backtest_runs br
       WHERE br.scope_type = 'symbol'
         AND br.scope_value = symbol.scope_value
         AND br.timeframe = '1d'
         AND br.status = 'completed'
       ORDER BY br.finished_at DESC NULLS LAST, br.created_at DESC
       LIMIT 1
     ) latest ON true
     WHERE latest.finished_at IS NULL
        OR latest.finished_at < now() - ($2::int * interval '1 hour')`,
    [symbols, config.BACKTEST_REFRESH_STALE_HOURS],
  );

  return rows.map(row => row.scope_value);
}

async function runCycle(): Promise<void> {
  if (running) return;
  running = true;

  const ttlSeconds = Math.max(config.BACKTEST_REFRESH_INTERVAL_MINUTES * 60, 900);
  const locked = await redis.set(LOCK_KEY, String(Date.now()), 'EX', ttlSeconds, 'NX').catch(() => null);
  if (!locked) {
    running = false;
    console.log('[BacktestRefresh] cycle skipped, lock already held');
    return;
  }

  try {
    const candidateSymbols = await loadCandidateSymbols(config.BACKTEST_REFRESH_SYMBOL_LIMIT);
    const symbols = await loadStaleSymbols(candidateSymbols);

    if (symbols.length === 0) {
      console.log('[BacktestRefresh] no stale symbols need refresh');
      return;
    }

    console.log(`[BacktestRefresh] refreshing ${symbols.length} symbol(s): ${symbols.join(', ')}`);

    for (const symbol of symbols) {
      try {
        await runAndPersistBacktest({
          symbol,
          timeframe: '1d',
          dateFrom: isoDate(config.BACKTEST_REFRESH_LOOKBACK_DAYS),
          dateTo: isoDate(0),
          strategyId: config.BACKTEST_REFRESH_STRATEGY_ID || undefined,
          options: {
            lookbackBars: 80,
            initialBalance: 100_000,
            positionPct: 0.1,
            feeRate: 0.001,
            stopMultiplier: 2,
            profitMultiplier: 3,
            maxHoldBars: 30,
            minBuyScore: 55,
            minSellScore: 55,
            minPredProb: 0.65,
            includePredictions: true,
          },
        });
        console.log(`[BacktestRefresh] refreshed ${symbol}`);
      } catch (error) {
        console.error(`[BacktestRefresh] ${symbol} failed: ${(error as Error).message}`);
      }
    }
  } finally {
    running = false;
    await redis.del(LOCK_KEY).catch(() => undefined);
  }
}

export function startBacktestRefreshScheduler(): StopFn {
  if (!backtestRefreshEnabled) {
    console.log('[BacktestRefresh] scheduler disabled');
    return () => undefined;
  }

  const intervalMs = Math.max(config.BACKTEST_REFRESH_INTERVAL_MINUTES, 15) * 60_000;
  console.log(
    `[BacktestRefresh] scheduler enabled interval=${config.BACKTEST_REFRESH_INTERVAL_MINUTES}m ` +
    `symbolLimit=${config.BACKTEST_REFRESH_SYMBOL_LIMIT} staleHours=${config.BACKTEST_REFRESH_STALE_HOURS}`,
  );

  setTimeout(() => {
    void runCycle().catch((error) => {
      console.error(`[BacktestRefresh] initial cycle failed: ${(error as Error).message}`);
    });
  }, 15_000);

  intervalHandle = setInterval(() => {
    void runCycle().catch((error) => {
      console.error(`[BacktestRefresh] cycle failed: ${(error as Error).message}`);
    });
  }, intervalMs);

  return () => {
    if (intervalHandle) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
  };
}
