import type { IDataSourceAdapter, QuoteData } from '../core/types';
import type { StockData, AssetType } from '../types';
import { fetchViaServer } from '../services/serverBridge';
import { readJsonIfAvailable } from '../utils/http';

function toPair(symbol: string): string {
  return symbol.endsWith('USDT') ? symbol : `${symbol}USDT`;
}

export class BinanceAdapter implements IDataSourceAdapter {
  readonly id = 'binance';
  readonly name = 'Binance';
  readonly priority = 1;
  readonly supportedAssetTypes: AssetType[] = ['crypto'];

  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetchViaServer('/api/binance/api/v3/ping', { method: 'GET' }, 4000);
      return response.ok;
    } catch {
      return false;
    }
  }

  async fetchHistory(symbol: string): Promise<StockData[]> {
    const pair = toPair(symbol);
    const path = `/api/binance/api/v3/klines?symbol=${pair}&interval=1d&limit=180`;
    const response = await fetchViaServer(path, { method: 'GET' }, 8000);

    if (!response.ok) {
      throw new Error(`Binance HTTP ${response.status}`);
    }

    const rows = await readJsonIfAvailable<any[][]>(response);
    if (!rows) {
      throw new Error('Binance proxy returned non-JSON response');
    }

    const result: StockData[] = [];
    for (const row of rows) {
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const previous = result[result.length - 1];
      const change = previous ? close - previous.close : 0;

      result.push({
        symbol,
        name: symbol,
        price: close,
        close,
        open,
        high,
        low,
        volume: Number(row[5]),
        change,
        changePercent: previous ? (change / previous.close) * 100 : 0,
        timestamp: Number(row[0]),
      });
    }

    return result;
  }

  async fetchQuote(symbol: string): Promise<QuoteData | null> {
    const pair = toPair(symbol);
    const path = `/api/binance/api/v3/ticker/24hr?symbol=${pair}`;

    try {
      const response = await fetchViaServer(path, { method: 'GET' }, 5000);
      if (!response.ok) {
        return null;
      }

      const payload = await readJsonIfAvailable<Record<string, unknown>>(response);
      if (!payload) {
        return null;
      }

      return {
        symbol,
        price: Number(payload.lastPrice),
        change: Number(payload.priceChange),
        changePercent: Number(payload.priceChangePercent),
        volume: Number(payload.volume),
        timestamp: Date.now(),
      };
    } catch {
      return null;
    }
  }
}
