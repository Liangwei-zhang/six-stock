/**
 * stockService.ts (v2) — 动态自选股 + 多数据源注册表
 *
 * 变化：
 *  - 历史 / 报价获取全部委托给 dataSourceRegistry（按优先级自动降级）
 *  - 历史数据同时写入 marketDB（IndexedDB + 服务端 SQLite）
 *  - 报价结果写入 marketDB 60s 缓存
 *  - 兜底：模拟数据（离线/盘后）
 */

import { dataSourceRegistry }  from '../core/data-source-registry';
import { marketDB }            from '../db/market-db';
import {
  getWatchlist, upsertWatchlistItem, removeWatchlistItem, pruneOldHistory,
  SIX_MONTHS_MS,
} from './storageService';
import { getSymbolInfo } from './searchService';
import { StockData, KLineData, WatchlistItem, SymbolMeta, DataSource, AssetType, WatchlistSyncSource } from '../types';

// ─── 模拟数据生成 ─────────────────────────────────────────────────────────────

const BASE_PRICES: Record<string, number> = {
  'GC=F': 2400, 'SI=F': 30, 'CL=F': 75, 'BZ=F': 80,
  'NG=F': 2.5,  'HG=F': 4.5, 'PL=F': 1000,
  '^GSPC': 5400, '^DJI': 39000, '^IXIC': 17000, '^VIX': 18,
  'GLD': 220, 'SLV': 27, 'USO': 75,
  'SPY': 540, 'QQQ': 440, 'IWM': 205, 'TLT': 94,
};

const BASE_VOLS: Record<string, number> = {
  'GC=F': 0.01, 'SI=F': 0.025, 'CL=F': 0.025, 'BZ=F': 0.025,
  'NG=F': 0.04, 'HG=F': 0.02,  'PL=F': 0.015,
  '^GSPC': 0.012, '^DJI': 0.012, '^IXIC': 0.015, '^VIX': 0.08,
};

const API_FALLBACK_BASE = (import.meta.env.VITE_API_FALLBACK_URL as string | undefined)?.trim() || '';

interface SubscriberUniverseAuth {
  token: string;
  userId: string;
}

interface RemoteWatchlistRow {
  id?: string;
  symbol: string;
  name?: string | null;
  name_zh?: string | null;
  asset_type?: string | null;
  exchange?: string | null;
  created_at?: string | null;
}

interface RemotePortfolioRow {
  id?: string;
  symbol: string;
  name?: string | null;
  name_zh?: string | null;
  asset_type?: string | null;
  exchange?: string | null;
  updated_at?: string | null;
}

type SubscriberUniverseLoadResult =
  | { status: 'ok'; items: WatchlistItem[] }
  | { status: 'auth_failed' }
  | { status: 'error' };

export type SubscriberUniverseSyncStatus = 'ok' | 'auth_failed' | 'error' | 'disabled';

function dayKey(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function genSimulated(symbol: string, name: string, basePrice = 100, vol = 0.02, days = 120): StockData[] {
  const data: StockData[] = [];
  let price = basePrice * (0.9 + Math.random() * 0.2);
  const now = Date.now(), dayMs = 86_400_000;
  let tDir = 1, tDown = 5 + Math.floor(Math.random() * 10);

  for (let i = days; i >= 0; i--) {
    const ts  = now - i * dayMs;
    const dow = new Date(ts).getDay();
    if (dow === 0 || dow === 6) continue;
    if (--tDown <= 0) { tDir = Math.random() > 0.45 ? 1 : -1; tDown = 5 + Math.floor(Math.random() * 10); }
    const o   = price * (1 + (Math.random() - 0.5) * 0.01);
    const c   = Math.max(0.01, o + tDir * vol * price * 0.4 + (Math.random() - 0.5) * vol * price);
    const h   = Math.max(o, c) * (1 + Math.random() * 0.015);
    const l   = Math.min(o, c) * (1 - Math.random() * 0.015);
    const pr  = data[data.length - 1];
    const chg = pr ? c - pr.close : 0;
    data.push({
      symbol, name, price: c, close: c,
      change: chg, changePercent: pr ? (chg / pr.close) * 100 : 0,
      volume: basePrice * 1e6 * (0.5 + Math.random() * 1.5) * 0.0001,
      open: o, high: h, low: l, timestamp: ts,
    });
    price = c;
  }
  return data;
}

function simTick(last: StockData, vol = 0.02): StockData {
  if (!isFinite(last.price) || last.price <= 0) return { ...last, timestamp: Date.now() };
  const chg   = (Math.random() - 0.5) * 2 * vol * last.price;
  const price = Math.max(0.01, last.price + chg);
  return {
    ...last, price, close: price,
    change: price - last.price,
    changePercent: ((price - last.price) / last.price) * 100,
    open:      last.price,
    high:      Math.max(last.price, price) * (1 + Math.random() * 0.005),
    low:       Math.min(last.price, price) * (1 - Math.random() * 0.005),
    timestamp: Date.now(),
  };
}

// StockData[] → OHLCVRecord[]
function toOHLCV(rows: StockData[], source: string) {
  return rows.map(r => ({
    symbol: r.symbol, timestamp: r.timestamp,
    open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume,
    source,
  }));
}

// OHLCVRecord[] → StockData[]
function fromOHLCV(rows: { symbol: string; timestamp: number; open: number; high: number; low: number; close: number; volume: number }[], name: string): StockData[] {
  return rows.map((r, i, arr) => {
    const prev = arr[i - 1];
    const chg  = prev ? r.close - prev.close : 0;
    return {
      symbol: r.symbol, name,
      price: r.close, close: r.close,
      open: r.open, high: r.high, low: r.low, volume: r.volume,
      change: chg, changePercent: prev ? (chg / prev.close) * 100 : 0,
      timestamp: r.timestamp,
    };
  });
}

function normalizeAssetType(value: unknown, fallback: AssetType = 'equity'): AssetType {
  switch (value) {
    case 'equity':
    case 'etf':
    case 'futures':
    case 'index':
    case 'crypto':
    case 'other':
      return value;
    default:
      return fallback;
  }
}

function parseTimestamp(value: string | null | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : fallback;
}

function cloneWatchlistItems(items: WatchlistItem[]): WatchlistItem[] {
  return items.map(item => ({ ...item }));
}

async function fetchSubscriberJson<T>(path: string, token: string): Promise<T> {
  const urls = [path];
  if (API_FALLBACK_BASE && path.startsWith('/api/')) {
    urls.push(`${API_FALLBACK_BASE}${path}`);
  }

  let lastResponse: Response | null = null;
  for (const url of urls) {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    lastResponse = response;

    if (response.ok) {
      return response.json() as Promise<T>;
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error(`subscriber-sync-auth:${response.status}`);
    }
  }

  throw new Error(`subscriber-sync-http:${lastResponse?.status ?? 0}`);
}

// ─── StockService ─────────────────────────────────────────────────────────────

class StockService {
  private watchlist   = new Map<string, WatchlistItem>();
  private data        = new Map<string, StockData[]>();
  private meta        = new Map<string, SymbolMeta>();
  private initialized = false;
  private localWatchlistSnapshot: WatchlistItem[] = [];
  private subscriberUniverseUserId: string | null = null;

  private buildDefaultWatchlist(): WatchlistItem[] {
    return [
      { symbol: 'AAPL', name: 'Apple', addedAt: Date.now(), assetType: 'equity', exchange: 'NMS', syncSource: 'local' },
      { symbol: 'TSLA', name: 'Tesla', addedAt: Date.now() + 1, assetType: 'equity', exchange: 'NMS', syncSource: 'local' },
      { symbol: 'BTC', name: 'Bitcoin', addedAt: Date.now() + 2, assetType: 'crypto', exchange: 'Binance', syncSource: 'local' },
    ];
  }

  private async loadLocalWatchlistSnapshot(): Promise<WatchlistItem[]> {
    let stored = await getWatchlist();
    if (!stored.length) {
      const defaults = this.buildDefaultWatchlist();
      for (const item of defaults) {
        await upsertWatchlistItem(item);
      }
      stored = defaults;
    }

    return stored.map(item => ({ ...item, syncSource: item.syncSource ?? 'local' }));
  }

  private async applyWatchlist(items: WatchlistItem[]): Promise<void> {
    const nextItems = cloneWatchlistItems(items);
    const nextSymbols = new Set(nextItems.map(item => item.symbol));

    for (const symbol of Array.from(this.watchlist.keys())) {
      if (!nextSymbols.has(symbol)) {
        this.watchlist.delete(symbol);
        this.data.delete(symbol);
        this.meta.delete(symbol);
      }
    }

    const added: WatchlistItem[] = [];

    for (const item of nextItems) {
      const previous = this.watchlist.get(item.symbol);
      this.watchlist.set(item.symbol, item);

      if (previous) {
        const series = this.data.get(item.symbol);
        if (series && series.length > 0 && series[0].name !== item.name) {
          this.data.set(item.symbol, series.map(row => ({ ...row, name: item.name })));
        }
        continue;
      }

      this.meta.set(item.symbol, { source: 'simulated', lastUpdated: 0 });
      added.push(item);
    }

    for (const item of added) {
      await this._loadFromDB(item);
    }

    void Promise.allSettled(added.map(item => this._fetchRealHistory(item)));
  }

  private async tryLoadSubscriberUniverse(auth: SubscriberUniverseAuth): Promise<SubscriberUniverseLoadResult> {
    try {
      const [watchlistRows, portfolioRows] = await Promise.all([
        fetchSubscriberJson<RemoteWatchlistRow[]>('/api/watchlist', auth.token),
        fetchSubscriberJson<RemotePortfolioRow[]>('/api/portfolio', auth.token),
      ]);

      const merged = new Map<string, WatchlistItem>();

      for (const [index, row] of watchlistRows.entries()) {
        const symbol = String(row.symbol ?? '').trim().toUpperCase();
        if (!symbol) continue;
        const info = await getSymbolInfo(symbol);
        merged.set(symbol, {
          symbol,
          name: row.name?.trim() || row.name_zh?.trim() || info?.name || symbol,
          addedAt: parseTimestamp(row.created_at, Date.now() + index),
          assetType: normalizeAssetType(row.asset_type, info?.assetType ?? 'equity'),
          exchange: row.exchange?.trim() || info?.exchange,
          remoteId: typeof row.id === 'string' ? row.id : undefined,
          syncSource: 'subscriber_watchlist',
        });
      }

      for (const [index, row] of portfolioRows.entries()) {
        const symbol = String(row.symbol ?? '').trim().toUpperCase();
        if (!symbol) continue;
        const info = await getSymbolInfo(symbol);
        const existing = merged.get(symbol);
        const syncSource: WatchlistSyncSource = existing ? 'subscriber_both' : 'subscriber_portfolio';
        merged.set(symbol, {
          symbol,
          name: existing?.name || row.name?.trim() || row.name_zh?.trim() || info?.name || symbol,
          addedAt: existing?.addedAt ?? parseTimestamp(row.updated_at, Date.now() + watchlistRows.length + index),
          assetType: existing?.assetType ?? normalizeAssetType(row.asset_type, info?.assetType ?? 'equity'),
          exchange: existing?.exchange ?? row.exchange?.trim() ?? info?.exchange,
          remoteId: existing?.remoteId,
          syncSource,
        });
      }

      return {
        status: 'ok',
        items: Array.from(merged.values()).sort((left, right) => (
          left.addedAt - right.addedAt || left.symbol.localeCompare(right.symbol)
        )),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith('subscriber-sync-auth:')) {
        return { status: 'auth_failed' };
      }
      console.warn('[stockService] subscriber universe sync failed:', error);
      return { status: 'error' };
    }
  }

  // ── 初始化 ──────────────────────────────────────────────────────────────────

  async init(auth: SubscriberUniverseAuth | null = null): Promise<SubscriberUniverseSyncStatus> {
    if (this.initialized) {
      if (auth) {
        return this.syncSubscriberUniverse(auth);
      }
      return 'disabled';
    }

    this.initialized = true;
    this.localWatchlistSnapshot = await this.loadLocalWatchlistSnapshot();

    let status: SubscriberUniverseSyncStatus;
    const subscriberResult = auth ? await this.tryLoadSubscriberUniverse(auth) : null;
    if (subscriberResult?.status === 'ok' && auth) {
      this.subscriberUniverseUserId = auth.userId;
      await this.applyWatchlist(subscriberResult.items);
      status = 'ok';
    } else {
      await this.applyWatchlist(this.localWatchlistSnapshot);
      status = subscriberResult?.status === 'auth_failed' ? 'auth_failed' : 'disabled';
    }

    setTimeout(() => {
      try {
        pruneOldHistory();
      } catch (e) {
        console.warn('[stockService] pruneOldHistory failed:', e);
      }
    }, 5000);

    return status;
  }

  async syncSubscriberUniverse(auth: SubscriberUniverseAuth | null): Promise<SubscriberUniverseSyncStatus> {
    if (!this.initialized) {
      return this.init(auth);
    }

    if (!auth?.token || !auth.userId) {
      if (this.subscriberUniverseUserId !== null) {
        this.subscriberUniverseUserId = null;
        await this.applyWatchlist(this.localWatchlistSnapshot);
      }
      return 'disabled';
    }

    const subscriberResult = await this.tryLoadSubscriberUniverse(auth);
    if (subscriberResult.status === 'auth_failed') {
      if (this.subscriberUniverseUserId !== null) {
        this.subscriberUniverseUserId = null;
        await this.applyWatchlist(this.localWatchlistSnapshot);
      }
      return 'auth_failed';
    }

    if (subscriberResult.status !== 'ok') {
      return 'error';
    }

    this.subscriberUniverseUserId = auth.userId;
    await this.applyWatchlist(subscriberResult.items);
    return 'ok';
  }

  // ── 从 DB 加载（IDB + SQLite）───────────────────────────────────────────────

  private async _loadFromDB(item: WatchlistItem): Promise<void> {
    const rows = await marketDB.queryOHLCV(item.symbol);
    if (rows.length >= 10) {
      this.data.set(item.symbol, fromOHLCV(rows.slice(-120), item.name));
      this.meta.set(item.symbol, { source: 'database', lastUpdated: rows[rows.length - 1].timestamp });
      return;
    }
    // DB 为空：用模拟数据先占位
    const base = BASE_PRICES[item.symbol] ?? 100;
    const vol  = BASE_VOLS[item.symbol]   ?? 0.02;
    this.data.set(item.symbol, genSimulated(item.symbol, item.name, base, vol));
    this.meta.set(item.symbol, { source: 'simulated', lastUpdated: 0 });
  }

  // ── 后台拉取真实历史，2 路并发 ───────────────────────────────────────────────

  private async _refreshAllHistories(): Promise<void> {
    const items = Array.from(this.watchlist.values());
    const CONCURRENCY = 2;
    for (let i = 0; i < items.length; i += CONCURRENCY) {
      await Promise.allSettled(
        items.slice(i, i + CONCURRENCY).map(item => this._fetchRealHistory(item)),
      );
      if (i + CONCURRENCY < items.length) await new Promise(r => setTimeout(r, 400));
    }
  }

  private async _fetchRealHistory(item: WatchlistItem): Promise<void> {
    try {
      const hist = await dataSourceRegistry.fetchHistory(item.symbol, item.assetType);
      if (!hist.length) return;
      this.data.set(item.symbol, hist.slice(-120));
      this.meta.set(item.symbol, { source: 'real', lastUpdated: Date.now() });
      // 异步写双层 DB
      marketDB.saveOHLCV(toOHLCV(hist, item.assetType)).catch(() => {});
    } catch (e) {
      console.warn(`[stockService] _fetchRealHistory failed for ${item.symbol}:`, e);
    }
  }

  // ── 公开：更新报价（每 20s）─────────────────────────────────────────────────

  async updateStocks(): Promise<void> {
    const symbols = Array.from(this.watchlist.keys());
    for (let i = 0; i < symbols.length; i++) {
      await this._updateSymbol(symbols[i]).catch(() => {});
      if (i < symbols.length - 1) await new Promise(r => setTimeout(r, 200));
    }
  }

  private async _updateSymbol(symbol: string): Promise<void> {
    const item = this.watchlist.get(symbol);
    if (!item) return;

    // 先查 60s 报价缓存
    type QuoteCache = { price: number; change: number; changePercent: number; volume: number };
    const cached = await marketDB.getCachedQuote<QuoteCache>(symbol);
    if (cached) {
      this._applyQuote(symbol, item.name, cached);
      return;
    }

    const quote = await dataSourceRegistry.fetchQuote(symbol, item.assetType);
    if (quote) {
      // 缓存 60s
      marketDB.cacheQuote(symbol, {
        price: quote.price, change: quote.change,
        changePercent: quote.changePercent, volume: quote.volume,
      }).catch(() => {});
      this._applyQuote(symbol, item.name, quote);
    } else {
      // 盘后/离线：模拟 tick（仅当没有真实数据时）
      const cur = this.data.get(symbol) ?? [];
      if (cur.length > 0 && this.meta.get(symbol)?.source !== 'real') {
        const vol  = BASE_VOLS[symbol] ?? 0.02;
        const next = simTick(cur[cur.length - 1], vol);
        this.data.set(symbol, [...cur.slice(0, -1), next].slice(-120));
      }
    }
  }

  private _applyQuote(symbol: string, name: string, quote: { price: number; change: number; changePercent: number; volume: number }): void {
    const cur  = this.data.get(symbol) ?? [];
    const prev = cur[cur.length - 1];
    const now = Date.now();
    const sameDayAsPrev = prev ? dayKey(prev.timestamp) === dayKey(now) : false;
    const entry: StockData = sameDayAsPrev && prev
      ? {
          ...prev,
          symbol,
          name,
          price: quote.price,
          close: quote.price,
          change: quote.change,
          changePercent: quote.changePercent,
          volume: quote.volume || prev.volume || 0,
          high: Math.max(prev.high, quote.price),
          low: Math.min(prev.low, quote.price),
          timestamp: now,
        }
      : {
          symbol, name,
          price: quote.price, close: quote.price,
          change: quote.change, changePercent: quote.changePercent,
          volume: quote.volume || prev?.volume || 0,
          open: quote.price,
          high: quote.price,
          low: quote.price,
          timestamp: now,
        };
    const nextSeries = sameDayAsPrev
      ? [...cur.slice(0, -1), entry]
      : [...cur, entry];
    this.data.set(symbol, nextSeries.slice(-120));
    this.meta.set(symbol, { source: 'real', lastUpdated: now });
  }

  // ── 添加 / 移除 ─────────────────────────────────────────────────────────────

  async addSymbol(item: WatchlistItem): Promise<void> {
    if (this.subscriberUniverseUserId) {
      console.warn('[stockService] addSymbol skipped because subscriber sync mode is active');
      return;
    }
    if (this.watchlist.has(item.symbol)) return;
    const normalizedItem = { ...item, syncSource: 'local' as const };
    this.watchlist.set(item.symbol, normalizedItem);
    this.meta.set(item.symbol, { source: 'simulated', lastUpdated: 0 });
    const base = BASE_PRICES[item.symbol] ?? 100;
    const vol  = BASE_VOLS[item.symbol]   ?? 0.02;
    this.data.set(item.symbol, genSimulated(item.symbol, item.name, base, vol));
    await upsertWatchlistItem(normalizedItem);
    await this._loadFromDB(normalizedItem);
    this.localWatchlistSnapshot = cloneWatchlistItems(this.getWatchlist());
    this._fetchRealHistory(normalizedItem);
  }

  async removeSymbol(symbol: string): Promise<void> {
    if (this.subscriberUniverseUserId) {
      console.warn('[stockService] removeSymbol skipped because subscriber sync mode is active');
      return;
    }
    this.watchlist.delete(symbol);
    this.data.delete(symbol);
    this.meta.delete(symbol);
    await removeWatchlistItem(symbol);
    this.localWatchlistSnapshot = cloneWatchlistItems(this.getWatchlist());
    // 保留 DB 历史（可按需启用清除）
    // await marketDB.deleteOHLCV(symbol);
  }

  // ── 只读访问 ─────────────────────────────────────────────────────────────────

  getWatchlist(): WatchlistItem[] {
    return Array.from(this.watchlist.values()).sort((a, b) => a.addedAt - b.addedAt);
  }

  getWatchlistItem(symbol: string): WatchlistItem | null {
    return this.watchlist.get(symbol) ?? null;
  }

  getStocks(): StockData[] {
    return this.getWatchlist()
      .map(item => { const d = this.data.get(item.symbol); return d?.length ? d[d.length - 1] : null; })
      .filter((d): d is StockData => d !== null);
  }

  getStockHistory(symbol: string): StockData[] { return this.data.get(symbol) ?? []; }

  getKLineData(symbol: string): KLineData[] {
    return this.getStockHistory(symbol).map(d => ({
      time: Math.floor(d.timestamp / 1000),
      open: d.open, high: d.high, low: d.low, close: d.price, volume: d.volume,
    }));
  }

  getSymbolMeta(symbol: string): SymbolMeta {
    return this.meta.get(symbol) ?? { source: 'simulated', lastUpdated: 0 };
  }

  getAvailableStocks(): string[] { return Array.from(this.watchlist.keys()); }
  usesSubscriberUniverse(): boolean { return this.subscriberUniverseUserId !== null; }
  hasSymbol(symbol: string): boolean { return this.watchlist.has(symbol); }
  isInitialized(): boolean { return this.initialized; }
}

export const stockService = new StockService();
