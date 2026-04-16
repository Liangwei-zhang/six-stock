import { pool, query } from '../db/pool.js';
import { getCache, setCache } from '../core/cache.js';
import { publishRuntimeHeartbeat, type RuntimeHeartbeatUpdate, type RuntimeWorkerState } from '../core/runtimeHeartbeat.js';
import { processBuySignal } from './buyScanner.js';
import { processSellSignal } from './sellScanner.js';
import { analyzeWithPreferredStrategy } from '../services/liveStrategyEngine.js';
import { loadActiveSymbols } from '../services/activeSymbols.js';
import { filterValidOhlcvRows } from '../services/ohlcvGuards.js';
import { submitScannerTradingAgentsReview } from '../services/tradingAgentsOrchestrator.js';
import type { StockData } from '../../src/types/index.js';

const SCANNER_INTERVAL_MS = 5 * 60 * 1000;
const SCANNER_WORKER_ID = `scanner_${process.pid}`;
const YAHOO_BASE = 'https://query1.finance.yahoo.com/v8/finance/chart';
let consecutiveErrors = 0;

interface Bar {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

interface ScannerAnalysis {
  buyScore: number;
  reasons: string[];
  smcTopProb: number;
  analysis: Record<string, unknown>;
  buyAllowed: boolean;
  suppressionReasons: string[];
  strategyId: string;
  regime: string;
}

interface ScannerDecisionLog {
  symbol: string;
  strategyId: string;
  regime: string;
  buyAllowed: boolean;
  combinedScore: number;
  suppressionReasons: string[];
  at: string;
}

async function yahooChartRequest(symbol: string, params: string): Promise<any> {
  const url = `${YAHOO_BASE}/${encodeURIComponent(symbol)}?${params}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status} for ${symbol}`);
  return res.json();
}

async function fetchYahooHistory(symbol: string): Promise<Bar[]> {
  const json = await yahooChartRequest(symbol, 'interval=1d&range=6mo&includePrePost=false');
  const result = json?.chart?.result?.[0];
  if (!result) return [];

  const timestamps: number[] = result.timestamp ?? [];
  const quote = result.indicators?.quote?.[0] ?? {};
  const opens: Array<number | null> = quote.open ?? [];
  const highs: Array<number | null> = quote.high ?? [];
  const lows: Array<number | null> = quote.low ?? [];
  const closes: Array<number | null> = quote.close ?? [];
  const volumes: Array<number | null> = quote.volume ?? [];

  const bars: Bar[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = closes[i];
    if (!close || !Number.isFinite(close)) continue;
    bars.push({
      ts: timestamps[i] * 1000,
      o: opens[i] ?? close,
      h: highs[i] ?? close,
      l: lows[i] ?? close,
      c: close,
      v: volumes[i] ?? 0,
    });
  }
  const filtered = filterValidOhlcvRows(
    bars.map(bar => ({ ...bar, symbol })),
  );
  if (filtered.invalid.length > 0) {
    console.warn(`[Scanner] yahoo-history filtered ${filtered.invalid.length} invalid bars for ${symbol}`);
  }
  return filtered.valid.map(({ symbol: _symbol, ...bar }) => bar);
}

async function fetchPrice(symbol: string): Promise<number | null> {
  const cacheKey = `price:${symbol}`;
  const cached = await getCache(cacheKey);
  if (cached !== null) return cached as number;

  try {
    const json = await yahooChartRequest(symbol, 'interval=1d&range=1d');
    const price = json?.chart?.result?.[0]?.meta?.regularMarketPrice as number | undefined;
    if (price && Number.isFinite(price) && price > 0) {
      setCache(cacheKey, price, 60);
      return price;
    }
  } catch (error) {
    console.warn(`[Scanner] fetchPrice(${symbol}) failed: ${(error as Error).message}`);
  }

  return null;
}

async function fetchOHLCV(symbol: string): Promise<Bar[]> {
  const cacheKey = `ohlcv:${symbol}`;
  const cached = await getCache(cacheKey);
  if (cached) return cached as Bar[];

  try {
    const rows = await query<{ ts: string; o: string; h: string; l: string; c: string; v: string }>(
      `SELECT ts, o, h, l, c, v
       FROM ohlcv
       WHERE symbol = $1
         AND tf = '1d'
       ORDER BY ts DESC
       LIMIT 180`,
      [symbol],
    );

    if (rows.length >= 60) {
      const bars = rows
        .map((row) => ({
          ts: new Date(row.ts).getTime(),
          o: Number(row.o),
          h: Number(row.h),
          l: Number(row.l),
          c: Number(row.c),
          v: Number(row.v),
        }))
        .sort((a, b) => a.ts - b.ts);
      const filtered = filterValidOhlcvRows(
        bars.map(bar => ({ ...bar, symbol })),
      );
      if (filtered.invalid.length > 0) {
        console.warn(`[Scanner] db-history filtered ${filtered.invalid.length} invalid bars for ${symbol}`);
      }
      const validBars = filtered.valid.map(({ symbol: _symbol, ...bar }) => bar);
      if (validBars.length >= 60) {
        setCache(cacheKey, validBars, 300);
        return validBars;
      }
    }
  } catch {
    // fall through to Yahoo
  }

  try {
    const bars = await fetchYahooHistory(symbol);
    if (bars.length > 0) {
      const values = bars
        .map((bar) => `('${symbol}','1d','${new Date(bar.ts).toISOString()}',${bar.o},${bar.h},${bar.l},${bar.c},${bar.v})`)
        .join(',');
      await pool.query(
        `INSERT INTO ohlcv(symbol, tf, ts, o, h, l, c, v)
         VALUES ${values}
         ON CONFLICT (symbol, tf, ts) DO NOTHING`,
      ).catch(() => {});
      setCache(cacheKey, bars, 300);
      return bars;
    }
  } catch (error) {
    console.warn(`[Scanner] fetchOHLCV(${symbol}) failed: ${(error as Error).message}`);
  }

  return [];
}

function barsToStockData(symbol: string, bars: Bar[]): StockData[] {
  return bars.map((bar, index) => {
    const prevClose = index > 0 ? bars[index - 1].c : bar.c;
    const change = bar.c - prevClose;
    return {
      symbol,
      name: symbol,
      price: bar.c,
      close: bar.c,
      change,
      changePercent: prevClose > 0 ? (change / prevClose) * 100 : 0,
      volume: bar.v,
      open: bar.o,
      high: bar.h,
      low: bar.l,
      timestamp: bar.ts,
    };
  });
}

async function analyzeSymbol(symbol: string): Promise<ScannerAnalysis | null> {
  const bars = await fetchOHLCV(symbol);
  if (bars.length < 60) return null;

  const history = barsToStockData(symbol, bars);
  const live = await analyzeWithPreferredStrategy(symbol, history, '1d');
  if (!live) return null;

  const reasons = live.result.buySignal.reasons.length > 0
    ? live.result.buySignal.reasons
    : live.result.prediction.signals;

  return {
    buyScore: live.alertDecision.combinedScore,
    reasons,
    smcTopProb: live.topProbability,
    buyAllowed: live.alertDecision.buyAllowed,
    suppressionReasons: live.alertDecision.suppressedReasons,
    strategyId: live.result.pluginId,
    regime: live.marketRegime.regime,
    analysis: {
      currentPrice: history.at(-1)?.close ?? null,
      pluginId: live.result.pluginId,
      pluginName: live.selection.strategyName,
      selectionSource: live.selection.source,
      marketRegime: live.marketRegime.regime,
      regimeReasons: live.marketRegime.reasons,
      alertDecision: live.alertDecision,
      candidates: live.candidates,
      ranking: {
        rank: live.selection.rank,
        score: live.selection.score,
        winRate: live.selection.winRate,
        totalReturnPct: live.selection.totalReturnPct,
        tradeCount: live.selection.tradeCount,
        computedAt: live.selection.computedAt,
        combinedScore: live.selection.combinedScore,
        degradationPenalty: live.selection.degradationPenalty,
      },
      buySignal: live.result.buySignal,
      sellSignal: live.result.sellSignal,
      prediction: live.result.prediction,
      metadata: live.result.metadata,
    },
  };
}

async function getActiveSymbols(): Promise<string[]> {
  return loadActiveSymbols({ refreshSource: 'Scanner' });
}

async function publishScannerHeartbeat(
  state: RuntimeWorkerState,
  overrides: Partial<RuntimeHeartbeatUpdate> = {},
): Promise<void> {
  await publishRuntimeHeartbeat('scanner', {
    ...overrides,
    workerId: SCANNER_WORKER_ID,
    state,
    pollIntervalMs: SCANNER_INTERVAL_MS,
    consecutiveErrors,
  });
}

async function runScanCycle(): Promise<Record<string, unknown>> {
  const startedAt = Date.now();
  console.log(`[Scanner] cycle started ${new Date().toISOString()}`);

  const symbols = await getActiveSymbols();
  console.log(`[Scanner] active symbols: ${symbols.length}`);

  let buySignals = 0;
  let sellChecks = 0;
  const regimeSummary = new Map<string, number>();
  const strategySummary = new Map<string, number>();
  const suppressionSummary = new Map<string, number>();
  const cycleDecisions: ScannerDecisionLog[] = [];

  for (const symbol of symbols) {
    try {
      const analysis = await analyzeSymbol(symbol);
      if (!analysis) continue;

      regimeSummary.set(analysis.regime, (regimeSummary.get(analysis.regime) ?? 0) + 1);
      strategySummary.set(analysis.strategyId, (strategySummary.get(analysis.strategyId) ?? 0) + 1);
      cycleDecisions.push({
        symbol,
        strategyId: analysis.strategyId,
        regime: analysis.regime,
        buyAllowed: analysis.buyAllowed,
        combinedScore: Number(analysis.buyScore.toFixed(3)),
        suppressionReasons: analysis.suppressionReasons,
        at: new Date().toISOString(),
      });

      const livePrice = await fetchPrice(symbol);
      const currentPrice = livePrice ?? Number(analysis.analysis.currentPrice ?? 0);
      if (!currentPrice) continue;

      if (analysis.buyAllowed && analysis.buyScore >= 28) {
        await processBuySignal({
          symbol,
          score: analysis.buyScore,
          price: currentPrice,
          reasons: analysis.reasons,
          analysis: analysis.analysis,
        });
        buySignals++;
        console.log(`[Scanner] buy-pass ${symbol} strategy=${analysis.strategyId} regime=${analysis.regime} score=${analysis.buyScore.toFixed(2)}`);
        void submitScannerTradingAgentsReview({
          ticker: symbol,
          combinedScore: analysis.buyScore,
          strategyId: analysis.strategyId,
          regime: analysis.regime,
          currentPrice,
          reasons: analysis.reasons,
          selectionSource: typeof analysis.analysis.selectionSource === 'string'
            ? analysis.analysis.selectionSource
            : undefined,
        }).then((result) => {
          if (result.status === 'accepted') {
            console.log(`[TradingAgents] submitted ${symbol} request=${result.requestId} job=${result.jobId}`);
          }
        });
      } else {
        for (const reason of analysis.suppressionReasons) {
          suppressionSummary.set(reason, (suppressionSummary.get(reason) ?? 0) + 1);
        }
        console.log(
          `[Scanner] buy-suppressed ${symbol} strategy=${analysis.strategyId} regime=${analysis.regime} ` +
          `score=${analysis.buyScore.toFixed(2)} reasons=${analysis.suppressionReasons.join(',') || 'none'}`,
        );
      }

      await processSellSignal({
        symbol,
        currentPrice,
        smcTopProbability: analysis.smcTopProb,
        score: Math.max(analysis.buyScore, analysis.smcTopProb * 100),
        reasons: analysis.reasons,
        analysis: analysis.analysis,
      });
      sellChecks++;
    } catch (error) {
      console.error(`[Scanner] ${symbol} failed: ${(error as Error).message}`);
    }
  }

  const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[Scanner] cycle finished, ${symbols.length} symbols, ` +
    `${buySignals} buy candidates, ${sellChecks} sell checks, ${elapsedSeconds}s elapsed`,
  );
  console.log(`[Scanner] regime summary ${JSON.stringify(Object.fromEntries(regimeSummary))}`);
  console.log(`[Scanner] strategy summary ${JSON.stringify(Object.fromEntries(strategySummary))}`);
  console.log(`[Scanner] suppression summary ${JSON.stringify(Object.fromEntries(suppressionSummary))}`);

  const cycleSummary = {
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    elapsedSeconds: Number(elapsedSeconds),
    symbolCount: symbols.length,
    buySignals,
    sellChecks,
    regimeSummary: Object.fromEntries(regimeSummary),
    strategySummary: Object.fromEntries(strategySummary),
    suppressionSummary: Object.fromEntries(suppressionSummary),
  };

  const existing = await getCache('scanner:recent-decisions');
  const previousDecisions = Array.isArray(existing) ? existing as ScannerDecisionLog[] : [];
  const mergedDecisions = [...cycleDecisions, ...previousDecisions].slice(0, 500);

  await Promise.allSettled([
    setCache('scanner:last-cycle', cycleSummary, 60 * 60 * 24),
    setCache('scanner:recent-decisions', mergedDecisions, 60 * 60 * 24),
  ]);

  return cycleSummary;
}

async function executeScanCycle(): Promise<void> {
  const startedAt = Date.now();
  await publishScannerHeartbeat('processing', {
    lastStartedAt: new Date(startedAt).toISOString(),
  });

  try {
    const cycleSummary = await runScanCycle();
    consecutiveErrors = 0;
    await publishScannerHeartbeat('idle', {
      lastStartedAt: typeof cycleSummary.startedAt === 'string' ? cycleSummary.startedAt : new Date(startedAt).toISOString(),
      lastFinishedAt: typeof cycleSummary.finishedAt === 'string' ? cycleSummary.finishedAt : new Date().toISOString(),
      lastDurationMs: Date.now() - startedAt,
      lastError: null,
      details: cycleSummary,
    });
  } catch (error) {
    consecutiveErrors++;
    await publishScannerHeartbeat('error', {
      lastStartedAt: new Date(startedAt).toISOString(),
      lastFinishedAt: new Date().toISOString(),
      lastDurationMs: Date.now() - startedAt,
      lastError: error instanceof Error ? error.message : 'unknown-scanner-error',
    });
    throw error;
  }
}

async function startScanner(): Promise<void> {
  console.log('[Scanner] starting');
  await publishScannerHeartbeat('starting', {
    details: { intervalMs: SCANNER_INTERVAL_MS },
  });

  await executeScanCycle().catch((error) => {
    console.error(`[Scanner] initial cycle failed: ${error.message}`);
  });

  setInterval(async () => {
    await executeScanCycle().catch((error) => {
      console.error(`[Scanner] cycle failed: ${error.message}`);
    });
  }, SCANNER_INTERVAL_MS);

  const shutdown = () => {
    console.log('[Scanner] shutting down');
    void publishScannerHeartbeat('stopping', {
      lastFinishedAt: new Date().toISOString(),
    }).finally(() => process.exit(0));
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startScanner();
