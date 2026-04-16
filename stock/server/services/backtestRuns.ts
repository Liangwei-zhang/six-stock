import type { PoolClient } from 'pg';
import { queryOne, query, transaction } from '../db/pool.js';
import { pluginRegistry } from '../../src/plugins/index.js';
import {
  collectPluginSignalDetails,
  rankPluginsByTradeBacktest,
  runPluginBacktest,
  type PluginTradeBacktestOptions,
} from '../../src/services/backtestStats.js';
import type { IStrategyPlugin } from '../../src/core/types.js';
import type { StockData } from '../../src/types/index.js';
import type { Trade } from '../../src/services/tradingSimulator.js';

type OhlcvRow = {
  ts: string;
  o: string | number;
  h: string | number;
  l: string | number;
  c: string | number;
  v: string | number;
};

export interface BacktestRunInput {
  symbol: string;
  timeframe?: string;
  dateFrom?: string;
  dateTo?: string;
  strategyId?: string;
  options?: PluginTradeBacktestOptions;
  createdBy?: string;
}

export interface BacktestRunSummary {
  runId: string;
  symbol: string;
  strategyId: string;
  pluginCount: number;
  totalBars: number;
  topStrategyId: string | null;
}

function toNumber(value: string | number): number {
  return typeof value === 'number' ? value : Number(value);
}

function normalizeHistory(symbol: string, rows: OhlcvRow[]): StockData[] {
  return rows.map((row, index) => {
    const close = toNumber(row.c);
    const prevClose = index > 0 ? toNumber(rows[index - 1].c) : close;
    const change = close - prevClose;
    return {
      symbol,
      name: symbol,
      price: close,
      close,
      change,
      changePercent: prevClose > 0 ? (change / prevClose) * 100 : 0,
      volume: toNumber(row.v),
      open: toNumber(row.o),
      high: toNumber(row.h),
      low: toNumber(row.l),
      timestamp: new Date(row.ts).getTime(),
    };
  });
}

function getPlugins(strategyId?: string): IStrategyPlugin[] {
  const plugins = pluginRegistry.list();
  if (!strategyId) return plugins;
  const plugin = pluginRegistry.getPlugin(strategyId);
  if (!plugin) {
    throw new Error(`Unknown strategy: ${strategyId}`);
  }
  return [plugin];
}

async function createRunRecord(input: BacktestRunInput): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO backtest_runs (
       strategy_id,
       strategy_version,
       scope_type,
       scope_value,
       timeframe,
       date_from,
       date_to,
       params_json,
       position_rules_json,
       status,
       started_at,
       created_by
     )
     VALUES (
       $1, '1.0.0', 'symbol', $2, $3, $4, $5, $6::jsonb, $7::jsonb, 'running', now(), $8
     )
     RETURNING id`,
    [
      input.strategyId ?? 'multi-strategy',
      input.symbol,
      input.timeframe ?? '1d',
      input.dateFrom ?? '1970-01-01',
      input.dateTo ?? new Date().toISOString().slice(0, 10),
      JSON.stringify({
        lookbackBars: input.options?.lookbackBars,
        minBuyScore: input.options?.minBuyScore,
        minSellScore: input.options?.minSellScore,
        minPredProb: input.options?.minPredProb,
        allowShort: input.options?.allowShort,
        includePredictions: input.options?.includePredictions,
      }),
      JSON.stringify({
        initialBalance: input.options?.initialBalance,
        positionPct: input.options?.positionPct,
        feeRate: input.options?.feeRate,
        stopMultiplier: input.options?.stopMultiplier,
        profitMultiplier: input.options?.profitMultiplier,
        maxHoldBars: input.options?.maxHoldBars,
      }),
      input.createdBy ?? null,
    ],
  );

  if (!row) {
    throw new Error('Failed to create backtest run');
  }

  return row.id;
}

async function loadHistory(
  symbol: string,
  timeframe: string,
  dateFrom?: string,
  dateTo?: string,
): Promise<StockData[]> {
  const params: unknown[] = [symbol, timeframe];
  const filters = ['symbol = $1', 'tf = $2'];

  if (dateFrom) {
    params.push(dateFrom);
    filters.push(`ts::date >= $${params.length}::date`);
  }
  if (dateTo) {
    params.push(dateTo);
    filters.push(`ts::date <= $${params.length}::date`);
  }

  const rows = await query<OhlcvRow>(
    `SELECT ts, o, h, l, c, v
     FROM ohlcv
     WHERE ${filters.join(' AND ')}
     ORDER BY ts ASC`,
    params,
  );

  return normalizeHistory(symbol, rows);
}

async function insertMetricRows(
  client: PoolClient,
  runId: string,
  symbol: string,
  timeframe: string,
  dateFrom: string,
  dateTo: string,
  results: ReturnType<typeof rankPluginsByTradeBacktest>,
  history: StockData[],
  options: PluginTradeBacktestOptions,
): Promise<void> {
  const latestPrice = history.at(-1)?.close ?? 0;

  for (const [index, result] of results.entries()) {
    const signalSummary = runPluginBacktest(
      pluginRegistry.getPlugin(result.pluginId)!,
      symbol,
      history,
      {
        lookbackBars: options.lookbackBars,
        holdBars: options.maxHoldBars && options.maxHoldBars > 0 ? options.maxHoldBars : 5,
        minSignalScore: options.minBuyScore ?? 55,
        includePredictions: options.includePredictions ?? true,
      },
    );

    await client.query(
      `INSERT INTO backtest_metrics (
         run_id, symbol, strategy_id, trade_count, win_count, loss_count, win_rate,
         total_return_pct, total_pnl, avg_win_pct, avg_loss_pct, profit_factor,
         sharpe, max_drawdown_pct, avg_holding_days, score, extra
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10, $11, $12,
         $13, $14, $15, $16, $17::jsonb
       )`,
      [
        runId,
        symbol,
        result.pluginId,
        result.tradeStats?.totalTrades ?? 0,
        result.tradeStats?.winningTrades ?? 0,
        result.tradeStats?.losingTrades ?? 0,
        result.tradeStats?.winRate ?? 0,
        result.totalReturnPct,
        result.tradeStats?.totalPnL ?? 0,
        result.tradeStats?.avgWin ?? null,
        result.tradeStats?.avgLoss ? -result.tradeStats.avgLoss : null,
        result.tradeStats?.profitFactor ?? null,
        result.tradeStats?.sharpeRatio ?? null,
        result.tradeStats?.maxDrawdown ?? null,
        null,
        (result.tradeStats?.totalPnL ?? 0) + (result.tradeStats?.sharpeRatio ?? 0) * 100,
        JSON.stringify({
          finalBalance: result.finalBalance,
          equityValue: result.equityValue,
          signalStats: signalSummary.stats,
        }),
      ],
    );

    await client.query(
      `INSERT INTO strategy_rankings (
         symbol, timeframe, window_from, window_to, strategy_id, strategy_version,
         rank, score, win_rate, total_return_pct, sharpe, max_drawdown_pct,
         trade_count, source_run_id, computed_at, extra
       )
       VALUES (
         $1, $2, $3::date, $4::date, $5, '1.0.0',
         $6, $7, $8, $9, $10, $11,
         $12, $13, now(), $14::jsonb
       )
       ON CONFLICT (symbol, timeframe, window_from, window_to, strategy_id, strategy_version)
       DO UPDATE SET
         rank = EXCLUDED.rank,
         score = EXCLUDED.score,
         win_rate = EXCLUDED.win_rate,
         total_return_pct = EXCLUDED.total_return_pct,
         sharpe = EXCLUDED.sharpe,
         max_drawdown_pct = EXCLUDED.max_drawdown_pct,
         trade_count = EXCLUDED.trade_count,
         source_run_id = EXCLUDED.source_run_id,
         computed_at = EXCLUDED.computed_at,
         extra = EXCLUDED.extra`,
      [
        symbol,
        timeframe,
        dateFrom,
        dateTo,
        result.pluginId,
        index + 1,
        (result.tradeStats?.totalPnL ?? 0) + (result.tradeStats?.sharpeRatio ?? 0) * 100,
        result.tradeStats?.winRate ?? 0,
        result.totalReturnPct / 100,
        result.tradeStats?.sharpeRatio ?? null,
        result.tradeStats?.maxDrawdown ?? null,
        result.tradeStats?.totalTrades ?? 0,
        runId,
        JSON.stringify({
          finalBalance: result.finalBalance,
          equityValue: result.equityValue,
          latestPrice,
        }),
      ],
    );

    for (const trade of result.trades) {
      await client.query(
        `INSERT INTO backtest_trades (
           run_id, symbol, strategy_id, entry_ts, entry_price, entry_reason,
           entry_signal_score, position_size, exit_ts, exit_price, exit_reason,
           pnl_amount, pnl_pct, extra
         )
         VALUES (
           $1, $2, $3, to_timestamp($4 / 1000.0), $5, $6,
           $7, $8, to_timestamp($9 / 1000.0), $10, $11,
           $12, $13, $14::jsonb
         )`,
        [
          runId,
          symbol,
          result.pluginId,
          trade.entryDate ?? trade.date,
          trade.entryPrice ?? trade.price,
          'signal',
          null,
          trade.quantity,
          trade.date,
          trade.price,
          trade.exitReason ?? 'signal',
          trade.pnl ?? 0,
          trade.pnlPercent ? trade.pnlPercent / 100 : null,
          JSON.stringify({
            fee: trade.fee,
            total: trade.total,
            side: trade.positionSide ?? 'long',
          }),
        ],
      );
    }

    const signalDetails = collectPluginSignalDetails(
      pluginRegistry.getPlugin(result.pluginId)!,
      symbol,
      history,
      {
        lookbackBars: options.lookbackBars,
        holdBars: options.maxHoldBars && options.maxHoldBars > 0 ? options.maxHoldBars : 5,
        minConfidence: options.minPredProb ?? 0.65,
        minSignalScore: Math.min(options.minBuyScore ?? 55, options.minSellScore ?? 55),
        includePredictions: options.includePredictions ?? true,
      },
    );

    for (const detail of signalDetails) {
      await client.query(
        `INSERT INTO signal_stats (
           strategy_id, signal_type, symbol, trigger_ts, trigger_price,
           signal_score, horizon_days, future_return_pct, max_upside_pct,
           max_downside_pct, is_success, market_regime, source_run_id, extra
         )
         VALUES (
           $1, $2, $3, to_timestamp($4 / 1000.0), $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13, $14::jsonb
        )`,
        [
          detail.pluginId,
          detail.signalType,
          detail.symbol,
          detail.triggerTs,
          detail.triggerPrice,
          detail.signalScore,
          detail.horizonBars,
          detail.futureReturn,
          detail.futureReturn > 0 ? detail.futureReturn : null,
          detail.futureReturn < 0 ? Math.abs(detail.futureReturn) : null,
          detail.isSuccess,
          detail.tripleConf ? 'triple_confirmed' : null,
          runId,
          JSON.stringify({
            probability: detail.probability,
            tripleConf: detail.tripleConf,
            hasSFP: detail.hasSFP,
            hasCHOCH: detail.hasCHOCH,
            hasFVG: detail.hasFVG,
          }),
        ],
      );
    }
  }
}

export async function runAndPersistBacktest(input: BacktestRunInput): Promise<BacktestRunSummary> {
  const timeframe = input.timeframe ?? '1d';
  const options: PluginTradeBacktestOptions = {
    lookbackBars: input.options?.lookbackBars ?? 80,
    initialBalance: input.options?.initialBalance ?? 100_000,
    positionPct: input.options?.positionPct ?? 0.1,
    feeRate: input.options?.feeRate ?? 0.001,
    stopMultiplier: input.options?.stopMultiplier ?? 2,
    profitMultiplier: input.options?.profitMultiplier ?? 3,
    maxHoldBars: input.options?.maxHoldBars ?? 0,
    minBuyScore: input.options?.minBuyScore ?? 55,
    minSellScore: input.options?.minSellScore ?? 55,
    minPredProb: input.options?.minPredProb ?? 0.65,
    allowShort: input.options?.allowShort ?? true,
    includePredictions: input.options?.includePredictions ?? true,
  };

  const runId = await createRunRecord(input);

  try {
    const history = await loadHistory(input.symbol, timeframe, input.dateFrom, input.dateTo);
    if (history.length < (options.lookbackBars ?? 80) + 10) {
      throw new Error(`Insufficient OHLCV history for ${input.symbol}`);
    }

    const plugins = getPlugins(input.strategyId);
    const results = rankPluginsByTradeBacktest(input.symbol, history, options, plugins);

    await transaction(async (client) => {
      await insertMetricRows(
        client,
        runId,
        input.symbol,
        timeframe,
        input.dateFrom ?? new Date(history[0].timestamp).toISOString().slice(0, 10),
        input.dateTo ?? new Date(history.at(-1)!.timestamp).toISOString().slice(0, 10),
        results,
        history,
        options,
      );

      await client.query(
        `UPDATE backtest_runs
         SET status = 'completed',
             finished_at = now(),
             extra = COALESCE(extra, '{}'::jsonb) || $2::jsonb
         WHERE id = $1`,
        [
          runId,
          JSON.stringify({
            pluginCount: results.length,
            totalBars: history.length,
            topStrategyId: results[0]?.pluginId ?? null,
          }),
        ],
      );
    });

    return {
      runId,
      symbol: input.symbol,
      strategyId: input.strategyId ?? 'multi-strategy',
      pluginCount: results.length,
      totalBars: history.length,
      topStrategyId: results[0]?.pluginId ?? null,
    };
  } catch (error) {
    await query(
      `UPDATE backtest_runs
       SET status = 'failed',
           finished_at = now(),
           extra = COALESCE(extra, '{}'::jsonb) || $2::jsonb
       WHERE id = $1`,
      [
        runId,
        JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
      ],
    );
    throw error;
  }
}
