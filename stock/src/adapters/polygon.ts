import type { IDataSourceAdapter, QuoteData } from '../core/types';
import type { StockData, AssetType } from '../types';

const BASE = 'https://api.polygon.io';
const INVALID_KEYS = new Set([
  '',
  'your_polygon_key_here',
  'change_me',
  'change_me_before_deploy',
  'undefined',
  'null',
]);

function normalizeApiKey(value: string | null | undefined): string {
  const key = (value ?? '').trim();
  if (!key) return '';
  return INVALID_KEYS.has(key.toLowerCase()) ? '' : key;
}

function getApiKey(): string {
  return normalizeApiKey(import.meta.env.VITE_POLYGON_API_KEY as string | undefined)
    || normalizeApiKey(localStorage.getItem('POLYGON_API_KEY'))
    || '';
}

function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}

async function fetchWithTimeout(url: string, ms = 10000): Promise<Response> {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(tid));
}

export class PolygonAdapter implements IDataSourceAdapter {
  readonly id = 'polygon';
  readonly name = 'Polygon.io';
  readonly priority = 2;
  readonly supportedAssetTypes: AssetType[] = ['equity', 'etf', 'index', 'futures'];

  async isAvailable(): Promise<boolean> {
    const key = getApiKey();
    if (!key) return false;
    try {
      const res = await fetchWithTimeout(`${BASE}/v1/marketstatus/now?apiKey=${key}`, 4000);
      return res.ok;
    } catch {
      return false;
    }
  }

  async fetchHistory(symbol: string): Promise<StockData[]> {
    const key = getApiKey();
    if (!key) throw new Error('Polygon API key not configured');

    const to = fmt(new Date());
    const from = fmt(new Date(Date.now() - 180 * 24 * 3600_000));
    const url = `${BASE}/v2/aggs/ticker/${symbol}/range/1/day/${from}/${to}?adjusted=true&sort=asc&limit=200&apiKey=${key}`;

    const res = await fetchWithTimeout(url);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as { error?: string }).error || `HTTP ${res.status}`);
    }

    const json = await res.json();
    if (!json.results?.length) return [];

    const result: StockData[] = [];
    for (const row of json.results) {
      const prev = result[result.length - 1];
      const change = prev ? row.c - prev.close : 0;
      result.push({
        symbol,
        name: symbol,
        price: row.c,
        close: row.c,
        open: row.o,
        high: row.h,
        low: row.l,
        volume: row.v,
        change,
        changePercent: prev ? (change / prev.close) * 100 : 0,
        timestamp: row.t,
      });
    }
    return result;
  }

  async fetchQuote(symbol: string): Promise<QuoteData | null> {
    const key = getApiKey();
    if (!key) return null;

    const url = `${BASE}/v2/snapshot/locale/us/markets/stocks/tickers/${symbol}?apiKey=${key}`;
    const res = await fetchWithTimeout(url, 5000);
    if (!res.ok) return null;

    const json = await res.json();
    const day = json?.ticker?.day;
    const prevDay = json?.ticker?.prevDay;
    if (!day) return null;

    const price = day.c || 0;
    const prev = prevDay?.c || price;
    return {
      symbol,
      price,
      change: price - prev,
      changePercent: prev ? ((price - prev) / prev) * 100 : 0,
      volume: day.v || 0,
      timestamp: Date.now(),
    };
  }
}
