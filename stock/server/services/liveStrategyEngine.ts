import type { IStrategyPlugin, StrategyResult } from '../../src/core/types.js';
import type { StockData } from '../../src/types/index.js';
import { CompositeEnsemblePlugin } from '../../src/plugins/composite-ensemble.js';
import { MacdCrossoverPlugin } from '../../src/plugins/macd-crossover.js';
import { MeanReversionPlugin } from '../../src/plugins/mean-reversion.js';
import { SMCGen3Plugin } from '../../src/plugins/smc-gen3.js';
import { SMCProPlugin } from '../../src/plugins/smc-pro.js';
import { TrendFollowPlugin } from '../../src/plugins/trend-follow.js';
import { VolumeBreakoutPlugin } from '../../src/plugins/volume-breakout.js';
import { getCache, setCache } from '../core/cache.js';
import { query, queryOne } from '../db/pool.js';
import { detectMarketRegime, type MarketRegime, type MarketRegimeSnapshot } from './marketRegime.js';

type StrategyRankingRow = {
  strategy_id: string;
  rank: number;
  score: string | number;
  win_rate: string | number | null;
  total_return_pct: string | number | null;
  trade_count: number;
  computed_at: string;
};

type SignalEvidenceRow = {
  recent_symbol_count: string;
  recent_symbol_success_rate: string | null;
  recent_symbol_avg_return: string | null;
  base_symbol_count: string;
  base_symbol_success_rate: string | null;
  recent_global_count: string;
  recent_global_success_rate: string | null;
  recent_global_avg_return: string | null;
};

type ConfidenceBucket = 'high' | 'medium' | 'low';
type SignalType = 'buy' | 'sell' | 'top' | 'bottom';

export interface LiveSignalEvidence {
  confidenceBucket: ConfidenceBucket;
  recentSymbolCount: number;
  recentSymbolSuccessRate: number;
  recentSymbolAvgReturn: number;
  baseSymbolCount: number;
  baseSymbolSuccessRate: number;
  recentGlobalCount: number;
  recentGlobalSuccessRate: number;
  recentGlobalAvgReturn: number;
}

export interface LiveAlertDecision {
  buyAllowed: boolean;
  suppressedReasons: string[];
  combinedScore: number;
  rankingScore: number;
  signalEvidenceScore: number;
  degradationPenalty: number;
  regimeBias: number;
  currentSignalScore: number;
}

export interface LiveStrategySelection {
  strategyId: string;
  strategyName: string;
  source: 'ranking' | 'fallback';
  rank: number | null;
  score: number | null;
  winRate: number | null;
  totalReturnPct: number | null;
  tradeCount: number | null;
  computedAt: string | null;
  combinedScore: number;
  regime: MarketRegime;
  confidenceBucket: ConfidenceBucket;
  evidence: LiveSignalEvidence;
  degradationPenalty: number;
}

export interface LiveStrategyCandidate {
  strategyId: string;
  strategyName: string;
  rank: number | null;
  rankingScore: number;
  combinedScore: number;
  regimeBias: number;
  confidenceBucket: ConfidenceBucket;
  degradationPenalty: number;
  evidence: LiveSignalEvidence;
}

export interface LiveStrategyAnalysis {
  selection: LiveStrategySelection;
  result: StrategyResult;
  topProbability: number;
  bottomProbability: number;
  marketRegime: MarketRegimeSnapshot;
  alertDecision: LiveAlertDecision;
  candidates: LiveStrategyCandidate[];
}

const DEFAULT_PLUGIN_ID = 'smc-pro';
const MAX_CANDIDATES = 5;

const pluginFactories: Record<string, () => IStrategyPlugin> = {
  'smc-pro': () => new SMCProPlugin(),
  'smc-gen3': () => new SMCGen3Plugin(),
  'trend-follow': () => new TrendFollowPlugin(),
  'mean-reversion': () => new MeanReversionPlugin(),
  'volume-breakout': () => new VolumeBreakoutPlugin(),
  'macd-crossover': () => new MacdCrossoverPlugin(),
  'composite-ensemble': () => new CompositeEnsemblePlugin(),
};

const pluginInstances = new Map<string, IStrategyPlugin>();

function toNumber(value: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'number' ? value : Number(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeRankingScore(value: number | null): number {
  if (value === null || !Number.isFinite(value)) return 0;
  return clamp(value, -300, 300) / 10;
}

function getPlugin(pluginId: string): IStrategyPlugin {
  const normalizedId = pluginFactories[pluginId] ? pluginId : DEFAULT_PLUGIN_ID;
  const existing = pluginInstances.get(normalizedId);
  if (existing) return existing;

  const plugin = pluginFactories[normalizedId]();
  pluginInstances.set(normalizedId, plugin);
  return plugin;
}

async function preparePlugin(plugin: IStrategyPlugin, symbol: string): Promise<void> {
  if (!plugin.init) return;
  try {
    await plugin.init(symbol);
  } catch {
    // ignore init failures
  }
}

async function loadRankingCandidates(symbol: string, timeframe: string): Promise<StrategyRankingRow[]> {
  const cacheKey = `live-ranking-candidates:${symbol}:${timeframe}`;
  const cached = await getCache(cacheKey);
  if (cached) {
    return cached as StrategyRankingRow[];
  }

  const rows = await query<StrategyRankingRow>(
    `WITH latest AS (
       SELECT
         strategy_id,
         rank,
         score,
         win_rate,
         total_return_pct,
         trade_count,
         computed_at,
         ROW_NUMBER() OVER (
           PARTITION BY strategy_id
           ORDER BY window_to DESC, computed_at DESC, rank ASC
         ) AS row_num
       FROM strategy_rankings
       WHERE symbol = $1
         AND timeframe = $2
     )
     SELECT strategy_id, rank, score, win_rate, total_return_pct, trade_count, computed_at
     FROM latest
     WHERE row_num = 1
     ORDER BY rank ASC, score DESC NULLS LAST, trade_count DESC, strategy_id ASC
     LIMIT $3`,
    [symbol, timeframe, MAX_CANDIDATES],
  );

  const candidates = rows.length > 0 ? rows : [{
    strategy_id: DEFAULT_PLUGIN_ID,
    rank: 1,
    score: 0,
    win_rate: null,
    total_return_pct: null,
    trade_count: 0,
    computed_at: new Date().toISOString(),
  }];

  setCache(cacheKey, candidates, 300);
  return candidates;
}

function detectConfidenceBucket(result: StrategyResult): ConfidenceBucket {
  const probability = result.prediction.probability ?? 0;
  const score = Math.max(result.buySignal.score ?? 0, result.sellSignal.score ?? 0);
  if (probability >= 0.8 || score >= 75) return 'high';
  if (probability >= 0.65 || score >= 60) return 'medium';
  return 'low';
}

function resolveSignalType(result: StrategyResult): SignalType {
  if (result.buySignal.signal) return 'buy';
  if (result.sellSignal.signal) return 'sell';
  if (result.prediction.type === 'top') return 'top';
  if (result.prediction.type === 'bottom') return 'bottom';
  return 'buy';
}

async function loadSignalEvidence(
  symbol: string,
  strategyId: string,
  signalType: SignalType,
  regime: MarketRegime,
  confidenceBucket: ConfidenceBucket,
): Promise<LiveSignalEvidence> {
  const cacheKey = `live-signal-evidence:${symbol}:${strategyId}:${signalType}:${regime}:${confidenceBucket}`;
  const cached = await getCache(cacheKey);
  if (cached) {
    return cached as LiveSignalEvidence;
  }

  const confidenceExpression = `CASE
    WHEN COALESCE(NULLIF(extra->>'probability', '')::numeric, 0) >= 0.8 OR COALESCE(signal_score, 0) >= 75 THEN 'high'
    WHEN COALESCE(NULLIF(extra->>'probability', '')::numeric, 0) >= 0.65 OR COALESCE(signal_score, 0) >= 60 THEN 'medium'
    ELSE 'low'
  END`;

  const row = await queryOne<SignalEvidenceRow>(
    `WITH filtered AS (
       SELECT symbol, trigger_ts, future_return_pct, is_success
       FROM signal_stats
       WHERE strategy_id = $1
         AND signal_type = $2
         AND market_regime = $3
         AND ${confidenceExpression} = $4
         AND trigger_ts >= now() - interval '365 day'
     )
     SELECT
       COUNT(*) FILTER (WHERE symbol = $5 AND trigger_ts >= now() - interval '90 day')::text AS recent_symbol_count,
       AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
         FILTER (WHERE symbol = $5 AND trigger_ts >= now() - interval '90 day')::text AS recent_symbol_success_rate,
       AVG(future_return_pct)
         FILTER (WHERE symbol = $5 AND trigger_ts >= now() - interval '90 day')::text AS recent_symbol_avg_return,
       COUNT(*) FILTER (WHERE symbol = $5)::text AS base_symbol_count,
       AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
         FILTER (WHERE symbol = $5)::text AS base_symbol_success_rate,
       COUNT(*) FILTER (WHERE trigger_ts >= now() - interval '90 day')::text AS recent_global_count,
       AVG(CASE WHEN is_success IS TRUE THEN 1.0 WHEN is_success IS FALSE THEN 0.0 END)
         FILTER (WHERE trigger_ts >= now() - interval '90 day')::text AS recent_global_success_rate,
       AVG(future_return_pct)
         FILTER (WHERE trigger_ts >= now() - interval '90 day')::text AS recent_global_avg_return
     FROM filtered`,
    [strategyId, signalType, regime, confidenceBucket, symbol],
  );

  const evidence: LiveSignalEvidence = {
    confidenceBucket,
    recentSymbolCount: Number(row?.recent_symbol_count ?? 0),
    recentSymbolSuccessRate: Number(row?.recent_symbol_success_rate ?? 0),
    recentSymbolAvgReturn: Number(row?.recent_symbol_avg_return ?? 0),
    baseSymbolCount: Number(row?.base_symbol_count ?? 0),
    baseSymbolSuccessRate: Number(row?.base_symbol_success_rate ?? 0),
    recentGlobalCount: Number(row?.recent_global_count ?? 0),
    recentGlobalSuccessRate: Number(row?.recent_global_success_rate ?? 0),
    recentGlobalAvgReturn: Number(row?.recent_global_avg_return ?? 0),
  };

  setCache(cacheKey, evidence, 300);
  return evidence;
}

function getRegimeBias(strategyId: string, regime: MarketRegime): number {
  switch (regime) {
    case 'trend_up':
      if (strategyId === 'trend-follow') return 10;
      if (strategyId === 'volume-breakout') return 7;
      if (strategyId === 'composite-ensemble') return 5;
      if (strategyId === 'mean-reversion') return -4;
      return 0;
    case 'trend_down':
      if (strategyId === 'macd-crossover') return 5;
      if (strategyId === 'smc-pro' || strategyId === 'smc-gen3') return 3;
      if (strategyId === 'trend-follow') return -3;
      return 0;
    case 'range':
      if (strategyId === 'mean-reversion') return 10;
      if (strategyId === 'macd-crossover') return 3;
      if (strategyId === 'trend-follow') return -5;
      return 0;
    case 'high_volatility':
      if (strategyId === 'smc-pro' || strategyId === 'smc-gen3') return 8;
      if (strategyId === 'composite-ensemble') return 5;
      if (strategyId === 'trend-follow') return -4;
      return 0;
    case 'reversal':
      if (strategyId === 'smc-pro') return 9;
      if (strategyId === 'macd-crossover') return 6;
      if (strategyId === 'mean-reversion') return 4;
      return 0;
    default:
      return 0;
  }
}

function getEvidenceScore(evidence: LiveSignalEvidence): number {
  const symbolWeight = evidence.recentSymbolCount >= 5
    ? evidence.recentSymbolSuccessRate * 30 + evidence.recentSymbolAvgReturn * 400
    : evidence.baseSymbolCount >= 10
      ? evidence.baseSymbolSuccessRate * 16
      : 0;

  const globalWeight = evidence.recentGlobalCount >= 12
    ? evidence.recentGlobalSuccessRate * 24 + evidence.recentGlobalAvgReturn * 280
    : evidence.recentGlobalCount >= 6
      ? evidence.recentGlobalSuccessRate * 10
      : 0;

  return clamp(symbolWeight + globalWeight, -25, 35);
}

function getDegradationPenalty(evidence: LiveSignalEvidence): { penalty: number; reasons: string[] } {
  const reasons: string[] = [];
  if (evidence.recentSymbolCount >= 5 && evidence.baseSymbolCount >= 20) {
    const delta = evidence.recentSymbolSuccessRate - evidence.baseSymbolSuccessRate;
    if (delta <= -0.18) {
      reasons.push(`recent-symbol-success-rate-drop:${(delta * 100).toFixed(1)}%`);
      return { penalty: 18, reasons };
    }
    if (delta <= -0.1) {
      reasons.push(`recent-symbol-success-rate-soft-drop:${(delta * 100).toFixed(1)}%`);
      return { penalty: 10, reasons };
    }
  }

  if (evidence.recentGlobalCount >= 12 && evidence.recentGlobalSuccessRate <= 0.4) {
    reasons.push(`recent-global-success-rate:${(evidence.recentGlobalSuccessRate * 100).toFixed(1)}%`);
    return { penalty: 8, reasons };
  }

  return { penalty: 0, reasons };
}

function getCurrentSignalScore(result: StrategyResult): number {
  const buyScore = result.buySignal.score ?? 0;
  const predictionScore = (result.prediction.probability ?? 0) * 100;
  return clamp(buyScore * 0.7 + predictionScore * 0.3, 0, 100);
}

function buildAlertDecision(
  result: StrategyResult,
  combinedScore: number,
  rankingScore: number,
  signalEvidenceScore: number,
  degradationPenalty: number,
  regimeBias: number,
  evidence: LiveSignalEvidence,
): LiveAlertDecision {
  const suppressedReasons: string[] = [];
  const currentSignalScore = getCurrentSignalScore(result);

  if (!result.buySignal.signal) suppressedReasons.push('buy-signal-inactive');
  if ((result.buySignal.score ?? 0) < 55) suppressedReasons.push('buy-score-below-threshold');
  if (combinedScore < 28) suppressedReasons.push('combined-score-below-threshold');
  if (degradationPenalty >= 18) suppressedReasons.push('strategy-degradation-detected');
  if (evidence.recentGlobalCount >= 12 && evidence.recentGlobalSuccessRate < 0.42) {
    suppressedReasons.push('recent-regime-confidence-evidence-weak');
  }
  if (evidence.recentSymbolCount >= 5 && evidence.recentSymbolSuccessRate < 0.4) {
    suppressedReasons.push('symbol-pattern-history-weak');
  }

  return {
    buyAllowed: suppressedReasons.length === 0,
    suppressedReasons,
    combinedScore,
    rankingScore,
    signalEvidenceScore,
    degradationPenalty,
    regimeBias,
    currentSignalScore,
  };
}

export async function analyzeWithPreferredStrategy(
  symbol: string,
  history: StockData[],
  timeframe = '1d',
): Promise<LiveStrategyAnalysis | null> {
  if (history.length < 20) return null;

  const regimeSnapshot = detectMarketRegime(
    history.map((bar) => ({
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
    })),
    symbol,
  );

  const rankingCandidates = await loadRankingCandidates(symbol, timeframe);
  const candidates: Array<{
    row: StrategyRankingRow;
    plugin: IStrategyPlugin;
    result: StrategyResult;
    combinedScore: number;
    regimeBias: number;
    evidence: LiveSignalEvidence;
    confidenceBucket: ConfidenceBucket;
    degradationPenalty: number;
    source: 'ranking' | 'fallback';
  }> = [];

  for (const row of rankingCandidates) {
    const plugin = getPlugin(row.strategy_id);
    await preparePlugin(plugin, symbol);

    let result: StrategyResult;
    try {
      result = plugin.analyze(history, symbol);
    } catch {
      continue;
    }

    const confidenceBucket = detectConfidenceBucket(result);
    const signalType = resolveSignalType(result);
    const evidence = await loadSignalEvidence(symbol, result.pluginId, signalType, regimeSnapshot.regime, confidenceBucket);
    const regimeBias = getRegimeBias(result.pluginId, regimeSnapshot.regime);
    const { penalty: degradationPenalty } = getDegradationPenalty(evidence);

    const rankingComponent = normalizeRankingScore(toNumber(row.score ?? null))
      + Math.max(0, 18 - ((row.rank ?? 5) - 1) * 4)
      + (toNumber(row.win_rate ?? null) ?? 0) * 15
      + (toNumber(row.total_return_pct ?? null) ?? 0) * 80;
    const signalEvidenceScore = getEvidenceScore(evidence);
    const currentSignalScore = getCurrentSignalScore(result) * 0.22;
    const combinedScore = rankingComponent + signalEvidenceScore + regimeBias + currentSignalScore - degradationPenalty;

    candidates.push({
      row,
      plugin,
      result,
      combinedScore,
      regimeBias,
      evidence,
      confidenceBucket,
      degradationPenalty,
      source: 'ranking',
    });
  }

  if (candidates.length === 0) {
    const fallback = getPlugin(DEFAULT_PLUGIN_ID);
    await preparePlugin(fallback, symbol);
    const result = fallback.analyze(history, symbol);
    const confidenceBucket = detectConfidenceBucket(result);
    const evidence = await loadSignalEvidence(symbol, result.pluginId, resolveSignalType(result), regimeSnapshot.regime, confidenceBucket);
    const regimeBias = getRegimeBias(result.pluginId, regimeSnapshot.regime);
    const { penalty: degradationPenalty } = getDegradationPenalty(evidence);
    const combinedScore = getEvidenceScore(evidence) + regimeBias + getCurrentSignalScore(result) * 0.22 - degradationPenalty;

    candidates.push({
      row: {
        strategy_id: result.pluginId,
        rank: 1,
        score: 0,
        win_rate: null,
        total_return_pct: null,
        trade_count: 0,
        computed_at: new Date().toISOString(),
      },
      plugin: fallback,
      result,
      combinedScore,
      regimeBias,
      evidence,
      confidenceBucket,
      degradationPenalty,
      source: 'fallback',
    });
  }

  candidates.sort((a, b) => b.combinedScore - a.combinedScore);
  const winner = candidates[0];
  const rankingScore = normalizeRankingScore(toNumber(winner.row.score ?? null))
    + Math.max(0, 18 - ((winner.row.rank ?? 5) - 1) * 4)
    + (toNumber(winner.row.win_rate ?? null) ?? 0) * 15
    + (toNumber(winner.row.total_return_pct ?? null) ?? 0) * 80;
  const signalEvidenceScore = getEvidenceScore(winner.evidence);
  const alertDecision = buildAlertDecision(
    winner.result,
    winner.combinedScore,
    rankingScore,
    signalEvidenceScore,
    winner.degradationPenalty,
    winner.regimeBias,
    winner.evidence,
  );

  return {
    selection: {
      strategyId: winner.result.pluginId,
      strategyName: winner.plugin.name,
      source: winner.source,
      rank: winner.row.rank ?? null,
      score: toNumber(winner.row.score ?? null),
      winRate: toNumber(winner.row.win_rate ?? null),
      totalReturnPct: toNumber(winner.row.total_return_pct ?? null),
      tradeCount: winner.row.trade_count ?? null,
      computedAt: winner.row.computed_at ?? null,
      combinedScore: winner.combinedScore,
      regime: regimeSnapshot.regime,
      confidenceBucket: winner.confidenceBucket,
      evidence: winner.evidence,
      degradationPenalty: winner.degradationPenalty,
    },
    result: winner.result,
    topProbability: winner.result.prediction.type === 'top' ? winner.result.prediction.probability : 0,
    bottomProbability: winner.result.prediction.type === 'bottom' ? winner.result.prediction.probability : 0,
    marketRegime: regimeSnapshot,
    alertDecision,
    candidates: candidates.map((candidate) => ({
      strategyId: candidate.result.pluginId,
      strategyName: candidate.plugin.name,
      rank: candidate.row.rank ?? null,
      rankingScore: normalizeRankingScore(toNumber(candidate.row.score ?? null))
        + Math.max(0, 18 - ((candidate.row.rank ?? 5) - 1) * 4),
      combinedScore: candidate.combinedScore,
      regimeBias: candidate.regimeBias,
      confidenceBucket: candidate.confidenceBucket,
      degradationPenalty: candidate.degradationPenalty,
      evidence: candidate.evidence,
    })),
  };
}
