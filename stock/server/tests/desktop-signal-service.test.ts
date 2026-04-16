import { describe, expect, it } from 'vitest';
import {
  buildBuySignalFromDesktop,
  buildSellSignalFromDesktop,
} from '../services/desktopSignalService.js';

describe('desktopSignalService', () => {
  it('maps desktop bottom alerts into buy distribution signals', () => {
    const signal = buildBuySignalFromDesktop({
      source: 'desktop',
      emittedAt: 123,
      alert: {
        symbol: 'aapl',
        type: 'bottom',
        price: 182.35,
        score: 88,
        reasons: ['RSI rebound', 'Volume expansion'],
      },
      analysis: {
        prediction: { probability: 0.91 },
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.symbol).toBe('AAPL');
    expect(signal?.score).toBe(88);
    expect(signal?.reasons).toEqual(['RSI rebound', 'Volume expansion']);
    expect(signal?.analysis.source).toBe('desktop');
    expect(signal?.analysis.strategy).toEqual({ prediction: { probability: 0.91 } });
  });

  it('maps desktop sell alerts into sell distribution signals with a minimum top probability', () => {
    const signal = buildSellSignalFromDesktop({
      alert: {
        symbol: 'tsla',
        type: 'sell',
        price: 250.12,
        score: 62,
        reasons: ['Momentum fading'],
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.symbol).toBe('TSLA');
    expect(signal?.score).toBe(62);
    expect(signal?.reasons).toEqual(['Momentum fading']);
    expect(signal?.smcTopProbability).toBeGreaterThanOrEqual(0.75);
  });

  it('ignores opposite-side desktop alerts when building buy or sell distribution signals', () => {
    expect(
      buildBuySignalFromDesktop({
        alert: {
          symbol: 'MSFT',
          type: 'sell',
          price: 410,
          score: 80,
        },
      }),
    ).toBeNull();

    expect(
      buildSellSignalFromDesktop({
        alert: {
          symbol: 'MSFT',
          type: 'buy',
          price: 410,
          score: 80,
        },
      }),
    ).toBeNull();
  });
});
