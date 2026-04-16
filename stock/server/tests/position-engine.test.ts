import { describe, expect, it } from 'vitest';
import { calcPosition } from '../scanner/positionEngine.js';
import { buildBuySignalFromDesktop, buildSellSignalFromDesktop } from '../services/desktopSignalService.js';

describe('positionEngine', () => {
  it('builds a staged buy plan while preserving an immediate suggestion', () => {
    const suggestion = calcPosition({
      totalCapital: 100000,
      availableCash: 60000,
      currentPrice: 100,
      score: 88,
      existingShares: 0,
      confirmationLevel: 'full',
    });

    expect(suggestion).not.toBeNull();
    expect(suggestion?.plan.length).toBeGreaterThan(1);
    expect(suggestion?.suggestedShares).toBe(suggestion?.plan[0].suggestedShares);
    expect(suggestion?.plan[0].label).toBe('Batch 1');
  });

  it('scales down target size for partial confirmation', () => {
    const full = calcPosition({
      totalCapital: 100000,
      availableCash: 60000,
      currentPrice: 100,
      score: 90,
      confirmationLevel: 'full',
    });
    const partial = calcPosition({
      totalCapital: 100000,
      availableCash: 60000,
      currentPrice: 100,
      score: 90,
      confirmationLevel: 'partial',
    });

    expect(full).not.toBeNull();
    expect(partial).not.toBeNull();
    expect((partial?.targetPct ?? 0)).toBeLessThan(full?.targetPct ?? 0);
  });
});

describe('desktop signal enrichment', () => {
  it('passes buy risk fields through from desktop alerts', () => {
    const signal = buildBuySignalFromDesktop({
      alert: {
        symbol: 'NVDA',
        type: 'buy',
        price: 100,
        score: 90,
        takeProfit: 120,
        stopLoss: 92,
        confirmationLevel: 'partial',
      },
    });

    expect(signal?.takeProfit).toBe(120);
    expect(signal?.stopLoss).toBe(92);
    expect(signal?.confirmationLevel).toBe('partial');
  });

  it('passes sell risk fields through from desktop alerts', () => {
    const signal = buildSellSignalFromDesktop({
      alert: {
        symbol: 'AAPL',
        type: 'top',
        price: 200,
        score: 78,
        takeProfit: 230,
        stopLoss: 185,
        confirmationLevel: 'full',
      },
    });

    expect(signal?.takeProfit).toBe(230);
    expect(signal?.stopLoss).toBe(185);
    expect(signal?.confirmationLevel).toBe('full');
  });
});
