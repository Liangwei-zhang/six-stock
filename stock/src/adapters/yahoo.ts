import type { IDataSourceAdapter, QuoteData } from '../core/types';
import type { StockData, AssetType } from '../types';
import { fetchViaServer, resolveServerUrl } from '../services/serverBridge';
import { readJsonIfAvailable } from '../utils/http';

async function queryViaProxy(symbol: string, params: string): Promise<any> {
  const path = `/api/yahoo/${encodeURIComponent(symbol)}?${params}`;
  const response = await fetchViaServer(path, { method: 'GET' }, 8000);

  if (!response.ok) {
    const error = await readJsonIfAvailable<{ error?: string }>(response);
    throw new Error(error?.error ?? `Yahoo HTTP ${response.status}`);
  }

  const payload = await readJsonIfAvailable<any>(response);
  if (!payload) {
    throw new Error('Yahoo proxy returned non-JSON response');
  }

  return payload;
}

export class YahooAdapter implements IDataSourceAdapter {
  readonly id = 'yahoo';
  readonly name = 'Yahoo Finance';
  readonly priority = 10;
  readonly supportedAssetTypes: AssetType[] = ['equity', 'etf', 'index', 'futures', 'other'];

  async isAvailable(): Promise<boolean> {
    try {
      await resolveServerUrl();
      return true;
    } catch {
      return false;
    }
  }

  async fetchHistory(symbol: string): Promise<StockData[]> {
    const params = 'interval=1d&range=6mo&includePrePost=false';
    const payload = await queryViaProxy(symbol, params);

    const result = payload?.chart?.result?.[0];
    if (!result) {
      throw new Error('Yahoo: empty response');
    }

    const timestamps: number[] = result.timestamp ?? [];
    const quote = result.indicators?.quote?.[0] ?? {};
    const opens: Array<number | null> = quote.open ?? [];
    const highs: Array<number | null> = quote.high ?? [];
    const lows: Array<number | null> = quote.low ?? [];
    const closes: Array<number | null> = quote.close ?? [];
    const volumes: Array<number | null> = quote.volume ?? [];

    const rows: StockData[] = [];
    for (let index = 0; index < timestamps.length; index += 1) {
      const close = closes[index];
      if (!close || Number.isNaN(close)) {
        continue;
      }

      const previous = rows[rows.length - 1];
      const change = previous ? close - previous.close : 0;

      rows.push({
        symbol,
        name: symbol,
        price: close,
        close,
        open: opens[index] ?? close,
        high: highs[index] ?? close,
        low: lows[index] ?? close,
        volume: volumes[index] ?? 0,
        change,
        changePercent: previous ? (change / previous.close) * 100 : 0,
        timestamp: timestamps[index] * 1000,
      });
    }

    return rows;
  }

  async fetchQuote(symbol: string): Promise<QuoteData | null> {
    try {
      const params = 'interval=1d&range=5d&includePrePost=false';
      const payload = await queryViaProxy(symbol, params);
      const result = payload?.chart?.result?.[0];
      if (!result) {
        return null;
      }

      const meta = result.meta ?? {};
      const price = meta.regularMarketPrice ?? meta.previousClose ?? 0;
      const previousClose = meta.chartPreviousClose ?? meta.previousClose ?? price;

      return {
        symbol,
        price,
        change: price - previousClose,
        changePercent: previousClose ? ((price - previousClose) / previousClose) * 100 : 0,
        volume: meta.regularMarketVolume ?? 0,
        timestamp: Date.now(),
      };
    } catch {
      return null;
    }
  }
}
