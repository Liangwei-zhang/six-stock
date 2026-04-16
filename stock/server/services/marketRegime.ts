export type MarketRegime =
  | 'trend_up'
  | 'trend_down'
  | 'range'
  | 'high_volatility'
  | 'reversal';

type RegimeBar = {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export interface MarketRegimeSnapshot {
  regime: MarketRegime;
  reasons: string[];
  metrics: {
    ema9: number;
    ema21: number;
    atr14: number;
    bollWidth: number;
    adxLike: number;
    return20: number;
    volatility20: number;
  };
}

function ema(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const result = new Array<number>(values.length);
  result[0] = values[0];
  for (let i = 1; i < values.length; i += 1) {
    result[i] = values[i] * k + result[i - 1] * (1 - k);
  }
  return result;
}

function std(values: number[]): number {
  if (values.length === 0) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function avg(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function atr14(history: RegimeBar[]): number {
  if (history.length < 2) return 0;
  const trueRanges: number[] = [];
  for (let i = 1; i < history.length; i += 1) {
    const current = history[i];
    const prevClose = history[i - 1].close;
    trueRanges.push(
      Math.max(
        current.high - current.low,
        Math.abs(current.high - prevClose),
        Math.abs(current.low - prevClose),
      ),
    );
  }
  return avg(trueRanges.slice(-14));
}

function bollWidth20(closes: number[]): number {
  const window = closes.slice(-20);
  if (window.length < 20) return 0;
  const middle = avg(window);
  if (!middle) return 0;
  const deviation = std(window);
  return ((middle + deviation * 2) - (middle - deviation * 2)) / middle;
}

function adxLike(history: RegimeBar[]): number {
  if (history.length < 15) return 0;
  const directionalMoves: number[] = [];
  const trueRanges: number[] = [];

  for (let i = 1; i < history.length; i += 1) {
    const current = history[i];
    const previous = history[i - 1];
    const upMove = current.high - previous.high;
    const downMove = previous.low - current.low;
    directionalMoves.push(Math.abs(upMove - downMove));
    trueRanges.push(
      Math.max(
        current.high - current.low,
        Math.abs(current.high - previous.close),
        Math.abs(current.low - previous.close),
      ),
    );
  }

  const move = avg(directionalMoves.slice(-14));
  const range = avg(trueRanges.slice(-14));
  if (!range) return 0;
  return (move / range) * 100;
}

export function detectMarketRegime(history: RegimeBar[], _symbol: string): MarketRegimeSnapshot {
  const closes = history.map((bar) => bar.close);
  const latestClose = closes.at(-1) ?? 0;
  const ema9 = ema(closes, 9).at(-1) ?? latestClose;
  const ema21 = ema(closes, 21).at(-1) ?? latestClose;
  const atr = atr14(history);
  const bollWidth = bollWidth20(closes);
  const trendStrength = adxLike(history);

  const returns20 = closes.slice(-21).slice(1).map((close, index) => {
    const prev = closes.slice(-21)[index];
    return prev ? (close - prev) / prev : 0;
  });
  const volatility20 = std(returns20);
  const return20 = closes.length >= 21 ? ((latestClose - closes.at(-21)!) / closes.at(-21)!) * 100 : 0;

  const reasons: string[] = [];
  const bullishTrend = ema9 > ema21 && return20 > 3;
  const bearishTrend = ema9 < ema21 && return20 < -3;
  const highVolatility = bollWidth >= 0.12 || (latestClose > 0 && atr > latestClose * 0.05) || volatility20 > 0.035;
  const reversal =
    closes.length >= 6 &&
    ((bullishTrend && closes.at(-1)! < closes.at(-2)! && closes.at(-2)! > closes.at(-3)!) ||
      (bearishTrend && closes.at(-1)! > closes.at(-2)! && closes.at(-2)! < closes.at(-3)!));

  if (highVolatility) {
    reasons.push(`bollWidth=${bollWidth.toFixed(3)}`);
    reasons.push(`atr14=${atr.toFixed(2)}`);
    return {
      regime: 'high_volatility',
      reasons,
      metrics: { ema9, ema21, atr14: atr, bollWidth, adxLike: trendStrength, return20, volatility20 },
    };
  }

  if (reversal && trendStrength < 28) {
    reasons.push('swing-reversal');
    reasons.push(`return20=${return20.toFixed(1)}%`);
    return {
      regime: 'reversal',
      reasons,
      metrics: { ema9, ema21, atr14: atr, bollWidth, adxLike: trendStrength, return20, volatility20 },
    };
  }

  if (trendStrength >= 25 && bullishTrend) {
    reasons.push(`adxLike=${trendStrength.toFixed(1)}`);
    reasons.push('ema-bull-stack');
    return {
      regime: 'trend_up',
      reasons,
      metrics: { ema9, ema21, atr14: atr, bollWidth, adxLike: trendStrength, return20, volatility20 },
    };
  }

  if (trendStrength >= 25 && bearishTrend) {
    reasons.push(`adxLike=${trendStrength.toFixed(1)}`);
    reasons.push('ema-bear-stack');
    return {
      regime: 'trend_down',
      reasons,
      metrics: { ema9, ema21, atr14: atr, bollWidth, adxLike: trendStrength, return20, volatility20 },
    };
  }

  reasons.push(`adxLike=${trendStrength.toFixed(1)}`);
  reasons.push('sideways');
  return {
    regime: 'range',
    reasons,
    metrics: { ema9, ema21, atr14: atr, bollWidth, adxLike: trendStrength, return20, volatility20 },
  };
}
