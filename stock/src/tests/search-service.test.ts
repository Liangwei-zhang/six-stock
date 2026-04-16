import { describe, expect, it } from 'vitest';

import {
  POPULAR_ASSETS,
  assetTypeColor,
  assetTypeLabel,
  getSymbolInfo,
  searchSymbols,
} from '../services/searchService';

describe('searchService.ts assetTypeLabel', () => {
  it('returns correct labels for each asset type', () => {
    expect(assetTypeLabel('equity')).toBe('Equity');
    expect(assetTypeLabel('etf')).toBe('ETF');
    expect(assetTypeLabel('futures')).toBe('Futures');
    expect(assetTypeLabel('index')).toBe('Index');
    expect(assetTypeLabel('crypto')).toBe('Crypto');
    expect(assetTypeLabel('other')).toBe('Other');
  });
});

describe('searchService.ts assetTypeColor', () => {
  it('returns correct colors for each asset type', () => {
    expect(assetTypeColor('equity')).toBe('green');
    expect(assetTypeColor('etf')).toBe('cyan');
    expect(assetTypeColor('futures')).toBe('gold');
    expect(assetTypeColor('index')).toBe('purple');
    expect(assetTypeColor('crypto')).toBe('orange');
    expect(assetTypeColor('other')).toBe('default');
  });
});

describe('searchService.ts POPULAR_ASSETS', () => {
  it('contains a broad built-in asset universe', () => {
    expect(Array.isArray(POPULAR_ASSETS)).toBe(true);
    expect(POPULAR_ASSETS.length).toBeGreaterThan(50);
  });

  it('ensures every asset has required fields', () => {
    POPULAR_ASSETS.forEach(asset => {
      expect(typeof asset.symbol).toBe('string');
      expect(asset.symbol.length).toBeGreaterThan(0);
      expect(typeof asset.name).toBe('string');
      expect(asset.name.length).toBeGreaterThan(0);
      expect(typeof asset.assetType).toBe('string');
      expect(typeof asset.exchange).toBe('string');
    });
  });

  it('includes key US, Canadian, ETF, index, and crypto symbols', () => {
    expect(POPULAR_ASSETS.find(asset => asset.symbol === 'AAPL')).toBeDefined();
    expect(POPULAR_ASSETS.find(asset => asset.symbol === 'ORCL')).toBeDefined();
    expect(POPULAR_ASSETS.find(asset => asset.symbol === 'GLD')).toBeDefined();
    expect(POPULAR_ASSETS.find(asset => asset.symbol === 'BTC')).toBeDefined();
    expect(POPULAR_ASSETS.find(asset => asset.symbol === 'RY.TO')).toBeDefined();
    expect(POPULAR_ASSETS.find(asset => asset.symbol === 'SHOP.TO')).toBeDefined();
    expect(POPULAR_ASSETS.find(asset => asset.symbol === '^GSPTSE')).toBeDefined();
  });

  it('does not contain duplicate symbols', () => {
    const symbols = POPULAR_ASSETS.map(asset => asset.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
  });
});

describe('searchService.ts searchSymbols', () => {
  it('returns the built-in universe for empty query', async () => {
    const results = await searchSymbols('');
    expect(results).toEqual(POPULAR_ASSETS);
  });

  it('returns the built-in universe for whitespace query', async () => {
    const results = await searchSymbols('   ');
    expect(results).toEqual(POPULAR_ASSETS);
  });

  it('finds ORCL from the local symbol universe', async () => {
    const results = await searchSymbols('ORCL');
    expect(results.find(asset => asset.symbol === 'ORCL')).toBeDefined();
  });

  it('finds BTC by asset name keyword', async () => {
    const results = await searchSymbols('bitcoin');
    expect(results.find(asset => asset.symbol === 'BTC')).toBeDefined();
  });

  it('finds Canadian symbols by TSX exchange keyword', async () => {
    const results = await searchSymbols('TSX');
    expect(results.some(asset => asset.symbol.endsWith('.TO'))).toBe(true);
  });

  it('finds Royal Bank of Canada by company name', async () => {
    const results = await searchSymbols('royal bank');
    expect(results.find(asset => asset.symbol === 'RY.TO')).toBeDefined();
  });

  it('returns empty array for unknown query', async () => {
    const results = await searchSymbols('ZZZZUNKNOWN999');
    expect(results).toEqual([]);
  });

  it('returns stable cached results for repeated query', async () => {
    const first = await searchSymbols('TSLA');
    const second = await searchSymbols('TSLA');
    expect(second).toEqual(first);
  });
});

describe('searchService.ts getSymbolInfo', () => {
  it('returns a known crypto asset', async () => {
    const result = await getSymbolInfo('BTC');
    expect(result).not.toBeNull();
    expect(result?.symbol).toBe('BTC');
    expect(result?.assetType).toBe('crypto');
  });

  it('returns a known US stock', async () => {
    const result = await getSymbolInfo('AAPL');
    expect(result).not.toBeNull();
    expect(result?.assetType).toBe('equity');
  });

  it('returns a known Canadian stock', async () => {
    const result = await getSymbolInfo('RY.TO');
    expect(result).not.toBeNull();
    expect(result?.exchange).toBe('TSX');
  });

  it('returns null for unknown symbol', async () => {
    const result = await getSymbolInfo('XYZUNKNOWN999');
    expect(result).toBeNull();
  });
});
