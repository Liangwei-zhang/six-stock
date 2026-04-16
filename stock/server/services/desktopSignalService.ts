import { processBuySignal, type BuySignal } from '../scanner/buyScanner.js';
import { processSellSignal, type SellSignal } from '../scanner/sellScanner.js';

export type DesktopAlertType = 'buy' | 'sell' | 'top' | 'bottom';
export type DesktopAlertLevel = 'high' | 'medium' | 'low';

export interface DesktopSignalAlert {
  symbol: string;
  type: DesktopAlertType;
  level?: DesktopAlertLevel;
  price: number;
  score: number;
  reasons?: string[];
  message?: string;
  timestamp?: number;
  takeProfit?: number;
  stopLoss?: number;
  confirmationLevel?: 'full' | 'partial';
}

export interface DesktopSignalPayload {
  source?: string;
  emittedAt?: number;
  alert: DesktopSignalAlert;
  analysis?: Record<string, unknown>;
}

const BUY_ALERT_TYPES = new Set<DesktopAlertType>(['buy', 'bottom']);
const SELL_ALERT_TYPES = new Set<DesktopAlertType>(['sell', 'top']);

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function normalizeReasons(alert: DesktopSignalAlert): string[] {
  const reasons = (alert.reasons ?? [])
    .map(reason => reason.trim())
    .filter(Boolean)
    .slice(0, 8);

  if (reasons.length > 0) return reasons;
  if (alert.message?.trim()) return [alert.message.trim()];
  return [`${alert.type.toUpperCase()} signal from desktop engine`];
}

function getPredictionProbability(analysis?: Record<string, unknown>): number | undefined {
  if (!analysis) return undefined;
  const prediction = analysis.prediction;
  if (!prediction || typeof prediction !== 'object' || Array.isArray(prediction)) return undefined;

  const probability = (prediction as Record<string, unknown>).probability;
  if (typeof probability !== 'number' || !Number.isFinite(probability)) return undefined;
  return clamp(probability, 0, 1);
}

function buildSignalAnalysis(payload: DesktopSignalPayload): Record<string, unknown> {
  return {
    source: payload.source ?? 'desktop',
    emittedAt: payload.emittedAt ?? Date.now(),
    alert: {
      type: payload.alert.type,
      level: payload.alert.level ?? null,
      message: payload.alert.message ?? null,
      timestamp: payload.alert.timestamp ?? null,
      takeProfit: payload.alert.takeProfit ?? null,
      stopLoss: payload.alert.stopLoss ?? null,
      confirmationLevel: payload.alert.confirmationLevel ?? null,
    },
    strategy: payload.analysis ?? {},
  };
}

export function buildBuySignalFromDesktop(payload: DesktopSignalPayload): BuySignal | null {
  const { alert } = payload;
  if (!BUY_ALERT_TYPES.has(alert.type)) return null;

  return {
    symbol: alert.symbol.trim().toUpperCase(),
    score: Math.round(clamp(alert.score, 0, 100)),
    price: alert.price,
    reasons: normalizeReasons(alert),
    analysis: buildSignalAnalysis(payload),
    takeProfit: alert.takeProfit,
    stopLoss: alert.stopLoss,
    confirmationLevel: alert.confirmationLevel,
  };
}

export function buildSellSignalFromDesktop(payload: DesktopSignalPayload): SellSignal | null {
  const { alert, analysis } = payload;
  if (!SELL_ALERT_TYPES.has(alert.type)) return null;

  const predictedProbability = getPredictionProbability(analysis) ?? 0;
  const scoreProbability = clamp(alert.score / 100, 0, 1);
  const minimumDesktopProbability = alert.type === 'top' ? 0.85 : 0.75;

  return {
    symbol: alert.symbol.trim().toUpperCase(),
    currentPrice: alert.price,
    score: Math.round(clamp(alert.score, 0, 100)),
    smcTopProbability: clamp(
      Math.max(predictedProbability, scoreProbability, minimumDesktopProbability),
      0,
      1,
    ),
    reasons: normalizeReasons(alert),
    analysis: buildSignalAnalysis(payload),
    takeProfit: alert.takeProfit,
    stopLoss: alert.stopLoss,
    confirmationLevel: alert.confirmationLevel,
  };
}

export async function distributeDesktopSignal(
  payload: DesktopSignalPayload,
): Promise<'buy' | 'sell' | 'ignored'> {
  const buySignal = buildBuySignalFromDesktop(payload);
  if (buySignal) {
    await processBuySignal(buySignal);
    return 'buy';
  }

  const sellSignal = buildSellSignalFromDesktop(payload);
  if (sellSignal) {
    await processSellSignal(sellSignal);
    return 'sell';
  }

  return 'ignored';
}
