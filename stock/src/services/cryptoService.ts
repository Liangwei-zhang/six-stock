import { StockData } from '../types/index.js';
import { fetchViaServer } from './serverBridge.js';
import { readJsonIfAvailable } from '../utils/http.js';

const CRYPTO_PAIRS: Record<string, string> = {
  BTC: 'BTCUSDT',
  ETH: 'ETHUSDT',
  SOL: 'SOLUSDT',
  BNB: 'BNBUSDT',
  XRP: 'XRPUSDT',
  DOGE: 'DOGEUSDT',
  ADA: 'ADAUSDT',
  AVAX: 'AVAXUSDT',
  DOT: 'DOTUSDT',
  MATIC: 'MATICUSDT',
};

function toPair(symbol: string): string {
  return CRYPTO_PAIRS[symbol] || `${symbol}USDT`;
}

export async function fetchCryptoKlines(
  symbol: string,
  interval = '1h',
  limit = 200
): Promise<StockData[]> {
  const pair = toPair(symbol);
  const path = `/api/binance/api/v3/klines?symbol=${pair}&interval=${interval}&limit=${limit}`;

  try {
    const response = await fetchViaServer(path, { method: 'GET' }, 8000);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const rows = await readJsonIfAvailable<any[][]>(response);
    if (!rows) {
      throw new Error('Binance proxy returned non-JSON response');
    }

    return rows.map((row: any[]) => ({
      symbol,
      name: symbol,
      price: Number(row[4]),
      close: Number(row[4]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      volume: Number(row[5]),
      change: Number(row[4]) - Number(row[1]),
      changePercent: ((Number(row[4]) - Number(row[1])) / Number(row[1])) * 100,
      timestamp: row[0],
    }));
  } catch (error) {
    console.warn(`[cryptoService] Failed to fetch ${symbol} klines:`, error);
    return [];
  }
}

export async function fetchCryptoTicker(symbol: string): Promise<{
  price: number;
  change: number;
  changePercent: number;
  volume: number;
  high24h: number;
  low24h: number;
} | null> {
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
      price: Number(payload.lastPrice),
      change: Number(payload.priceChange),
      changePercent: Number(payload.priceChangePercent),
      volume: Number(payload.volume),
      high24h: Number(payload.highPrice),
      low24h: Number(payload.lowPrice),
    };
  } catch (error) {
    console.warn(`[cryptoService] Failed to fetch ${symbol} ticker:`, error);
    return null;
  }
}

export async function fetchFundingRate(symbol: string): Promise<{
  rate: number;
  nextFundingTime: number;
} | null> {
  const pair = toPair(symbol);
  const path = `/api/binance/fapi/v1/premiumIndex?symbol=${pair}`;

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
      rate: Number(payload.lastFundingRate) * 100,
      nextFundingTime: Number(payload.nextFundingTime),
    };
  } catch (error) {
    console.warn(`[cryptoService] Failed to fetch ${symbol} funding rate:`, error);
    return null;
  }
}

export async function fetchOrderBook(symbol: string, limit = 20): Promise<{
  bids: [number, number][];
  asks: [number, number][];
} | null> {
  const pair = toPair(symbol);
  const path = `/api/binance/api/v3/depth?symbol=${pair}&limit=${limit}`;

  try {
    const response = await fetchViaServer(path, { method: 'GET' }, 5000);
    if (!response.ok) {
      return null;
    }

    const payload = await readJsonIfAvailable<{ bids: string[][]; asks: string[][] }>(response);
    if (!payload) {
      return null;
    }

    return {
      bids: payload.bids.map((bid: string[]) => [Number(bid[0]), Number(bid[1])]),
      asks: payload.asks.map((ask: string[]) => [Number(ask[0]), Number(ask[1])]),
    };
  } catch (error) {
    console.warn(`[cryptoService] Failed to fetch ${symbol} order book:`, error);
    return null;
  }
}

export async function estimateLiquidations(symbol: string): Promise<{
  buyLiquidation: number;
  sellLiquidation: number;
  buyWall: number;
  sellWall: number;
} | null> {
  const orderBook = await fetchOrderBook(symbol, 50);
  if (!orderBook) {
    return null;
  }

  const { bids, asks } = orderBook;
  let buyWall = 0;
  let sellWall = 0;

  for (let index = 0; index < Math.min(10, bids.length); index += 1) {
    buyWall += bids[index][1];
  }

  for (let index = 0; index < Math.min(10, asks.length); index += 1) {
    sellWall += asks[index][1];
  }

  const midPrice = (bids[0][0] + asks[0][0]) / 2;
  const liquidationRange = midPrice * 0.005;

  return {
    buyLiquidation: midPrice - liquidationRange,
    sellLiquidation: midPrice + liquidationRange,
    buyWall,
    sellWall,
  };
}

export function calculateOrderBookImbalance(orderBook: {
  bids: [number, number][];
  asks: [number, number][];
}): number {
  const totalBidVolume = orderBook.bids.reduce((sum, [, quantity]) => sum + quantity, 0);
  const totalAskVolume = orderBook.asks.reduce((sum, [, quantity]) => sum + quantity, 0);
  const total = totalBidVolume + totalAskVolume;

  if (total === 0) {
    return 0;
  }

  return (totalBidVolume - totalAskVolume) / total;
}

export function detectWhaleOrders(orderBook: {
  bids: [number, number][];
  asks: [number, number][];
}, thresholdBTC = 1): {
  whaleBuy: boolean;
  whaleSell: boolean;
  whaleSize: number;
} {
  const averageBidVolume = orderBook.bids.reduce((sum, [, quantity]) => sum + quantity, 0) / orderBook.bids.length;
  const averageAskVolume = orderBook.asks.reduce((sum, [, quantity]) => sum + quantity, 0) / orderBook.asks.length;
  const maxBid = Math.max(...orderBook.bids.map(([, quantity]) => quantity));
  const maxAsk = Math.max(...orderBook.asks.map(([, quantity]) => quantity));
  const whaleSize = Math.max(maxBid, maxAsk, thresholdBTC);
  const threshold = Math.max(averageBidVolume, averageAskVolume) * 10;

  return {
    whaleBuy: maxBid > threshold,
    whaleSell: maxAsk > threshold,
    whaleSize,
  };
}

export function getCryptoList(): { symbol: string; name: string }[] {
  return [
    { symbol: 'BTC', name: 'Bitcoin' },
    { symbol: 'ETH', name: 'Ethereum' },
    { symbol: 'SOL', name: 'Solana' },
    { symbol: 'BNB', name: 'BNB' },
    { symbol: 'XRP', name: 'XRP' },
    { symbol: 'DOGE', name: 'Dogecoin' },
    { symbol: 'ADA', name: 'Cardano' },
    { symbol: 'AVAX', name: 'Avalanche' },
    { symbol: 'DOT', name: 'Polkadot' },
    { symbol: 'MATIC', name: 'Polygon' },
  ];
}

export function isCryptoSymbol(symbol: string): boolean {
  return getCryptoList().some(crypto => crypto.symbol === symbol.toUpperCase());
}

export async function fetchCryptoHistory(symbol: string): Promise<StockData[]> {
  return fetchCryptoKlines(symbol, '1h', 200);
}

export async function fetchCryptoQuote(symbol: string): Promise<{
  price: number;
  change: number;
  changePercent: number;
  volume: number;
} | null> {
  return fetchCryptoTicker(symbol);
}
