import { SearchResult, AssetType } from '../types';

const US_EQUITIES: SearchResult[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'AMZN', name: 'Amazon.com, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'GOOGL', name: 'Alphabet Inc. Class A', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'GOOG', name: 'Alphabet Inc. Class C', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'META', name: 'Meta Platforms, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'TSLA', name: 'Tesla, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'AMD', name: 'Advanced Micro Devices, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'ORCL', name: 'Oracle Corporation', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'NFLX', name: 'Netflix, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'COST', name: 'Costco Wholesale Corporation', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'ADBE', name: 'Adobe Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'CRM', name: 'Salesforce, Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'PLTR', name: 'Palantir Technologies Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'INTC', name: 'Intel Corporation', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'MU', name: 'Micron Technology, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'QCOM', name: 'QUALCOMM Incorporated', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'TXN', name: 'Texas Instruments Incorporated', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'AMAT', name: 'Applied Materials, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'LRCX', name: 'Lam Research Corporation', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'ASML', name: 'ASML Holding N.V. ADR', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'UBER', name: 'Uber Technologies, Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'ABNB', name: 'Airbnb, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'COIN', name: 'Coinbase Global, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'HOOD', name: 'Robinhood Markets, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'SMCI', name: 'Super Micro Computer, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'RKLB', name: 'Rocket Lab USA, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'SOFI', name: 'SoFi Technologies, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'SHOP', name: 'Shopify Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'SNOW', name: 'Snowflake Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'PANW', name: 'Palo Alto Networks, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'CRWD', name: 'CrowdStrike Holdings, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'ZS', name: 'Zscaler, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'DDOG', name: 'Datadog, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'NET', name: 'Cloudflare, Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'NOW', name: 'ServiceNow, Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'JPM', name: 'JPMorgan Chase & Co.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'BAC', name: 'Bank of America Corporation', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'WFC', name: 'Wells Fargo & Company', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'GS', name: 'Goldman Sachs Group, Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'BRK-B', name: 'Berkshire Hathaway Inc. Class B', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'V', name: 'Visa Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'MA', name: 'Mastercard Incorporated', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'WMT', name: 'Walmart Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'HD', name: 'Home Depot, Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'MCD', name: 'McDonald\'s Corporation', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'NKE', name: 'NIKE, Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'KO', name: 'Coca-Cola Company', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'PEP', name: 'PepsiCo, Inc.', assetType: 'equity', exchange: 'NMS' },
  { symbol: 'XOM', name: 'Exxon Mobil Corporation', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'CVX', name: 'Chevron Corporation', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'BA', name: 'Boeing Company', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'CAT', name: 'Caterpillar Inc.', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'GE', name: 'GE Aerospace', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'UNH', name: 'UnitedHealth Group Incorporated', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'LLY', name: 'Eli Lilly and Company', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'JNJ', name: 'Johnson & Johnson', assetType: 'equity', exchange: 'NYQ' },
  { symbol: 'PFE', name: 'Pfizer Inc.', assetType: 'equity', exchange: 'NYQ' },
];

const CANADA_EQUITIES: SearchResult[] = [
  { symbol: 'SHOP.TO', name: 'Shopify Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'RY.TO', name: 'Royal Bank of Canada', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'TD.TO', name: 'Toronto-Dominion Bank', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'BNS.TO', name: 'Bank of Nova Scotia', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'BMO.TO', name: 'Bank of Montreal', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'CM.TO', name: 'Canadian Imperial Bank of Commerce', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'NA.TO', name: 'National Bank of Canada', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'ENB.TO', name: 'Enbridge Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'TRP.TO', name: 'TC Energy Corporation', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'SU.TO', name: 'Suncor Energy Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'CNQ.TO', name: 'Canadian Natural Resources Limited', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'CVE.TO', name: 'Cenovus Energy Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'TRI.TO', name: 'Thomson Reuters Corporation', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'CP.TO', name: 'Canadian Pacific Kansas City Limited', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'CNR.TO', name: 'Canadian National Railway Company', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'BAM.TO', name: 'Brookfield Asset Management Ltd.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'BN.TO', name: 'Brookfield Corporation', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'CSU.TO', name: 'Constellation Software Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'ATD.TO', name: 'Alimentation Couche-Tard Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'CPX.TO', name: 'Capital Power Corporation', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'GIBA.TO', name: 'CGI Inc. Class A', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'WCN.TO', name: 'Waste Connections, Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'EMA.TO', name: 'Emera Incorporated', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'FTS.TO', name: 'Fortis Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'MFC.TO', name: 'Manulife Financial Corporation', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'SLF.TO', name: 'Sun Life Financial Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'POW.TO', name: 'Power Corporation of Canada', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'T.TO', name: 'TELUS Corporation', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'BCE.TO', name: 'BCE Inc.', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'RCI-B.TO', name: 'Rogers Communications Inc. Class B', assetType: 'equity', exchange: 'TSX' },
  { symbol: 'SHOP', name: 'Shopify Inc. (NYSE)', assetType: 'equity', exchange: 'NYQ' },
];

const ETFS_AND_INDEXES: SearchResult[] = [
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', assetType: 'etf', exchange: 'PCX' },
  { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', assetType: 'etf', exchange: 'PCX' },
  { symbol: 'IVV', name: 'iShares Core S&P 500 ETF', assetType: 'etf', exchange: 'PCX' },
  { symbol: 'QQQ', name: 'Invesco QQQ Trust', assetType: 'etf', exchange: 'NMS' },
  { symbol: 'ONEQ', name: 'Fidelity Nasdaq Composite ETF', assetType: 'etf', exchange: 'NMS' },
  { symbol: 'IWM', name: 'iShares Russell 2000 ETF', assetType: 'etf', exchange: 'PCX' },
  { symbol: 'VTWO', name: 'Vanguard Russell 2000 ETF', assetType: 'etf', exchange: 'PCX' },
  { symbol: 'XIU.TO', name: 'iShares S&P/TSX 60 Index ETF', assetType: 'etf', exchange: 'TSX' },
  { symbol: 'VCN.TO', name: 'Vanguard FTSE Canada All Cap Index ETF', assetType: 'etf', exchange: 'TSX' },
  { symbol: 'XIC.TO', name: 'iShares Core S&P/TSX Capped Composite Index ETF', assetType: 'etf', exchange: 'TSX' },
  { symbol: '^GSPC', name: 'S&P 500 Index', assetType: 'index', exchange: 'SNP' },
  { symbol: '^IXIC', name: 'NASDAQ Composite Index', assetType: 'index', exchange: 'NIM' },
  { symbol: '^RUT', name: 'Russell 2000 Index', assetType: 'index', exchange: 'RUSSELL' },
  { symbol: '^DJI', name: 'Dow Jones Industrial Average', assetType: 'index', exchange: 'DJI' },
  { symbol: '^GSPTSE', name: 'S&P/TSX Composite Index', assetType: 'index', exchange: 'TSX' },
  { symbol: '^VIX', name: 'CBOE Volatility Index', assetType: 'index', exchange: 'CBT' },
];

const COMMODITIES_AND_CRYPTO: SearchResult[] = [
  { symbol: 'GC=F', name: 'Gold Futures (COMEX)', assetType: 'futures', exchange: 'CMX' },
  { symbol: 'SI=F', name: 'Silver Futures (COMEX)', assetType: 'futures', exchange: 'CMX' },
  { symbol: 'CL=F', name: 'WTI Crude Oil Futures', assetType: 'futures', exchange: 'NYM' },
  { symbol: 'BZ=F', name: 'Brent Crude Oil Futures', assetType: 'futures', exchange: 'NYM' },
  { symbol: 'NG=F', name: 'Natural Gas Futures', assetType: 'futures', exchange: 'NYM' },
  { symbol: 'HG=F', name: 'Copper Futures', assetType: 'futures', exchange: 'CMX' },
  { symbol: 'PL=F', name: 'Platinum Futures', assetType: 'futures', exchange: 'NYM' },
  { symbol: 'GLD', name: 'SPDR Gold Shares', assetType: 'etf', exchange: 'PCX' },
  { symbol: 'SLV', name: 'iShares Silver Trust', assetType: 'etf', exchange: 'PCX' },
  { symbol: 'USO', name: 'United States Oil Fund', assetType: 'etf', exchange: 'PCX' },
  { symbol: 'BTC', name: 'Bitcoin (BTC)', assetType: 'crypto', exchange: 'BINANCE' },
  { symbol: 'ETH', name: 'Ethereum (ETH)', assetType: 'crypto', exchange: 'BINANCE' },
  { symbol: 'SOL', name: 'Solana', assetType: 'crypto', exchange: 'BINANCE' },
  { symbol: 'BNB', name: 'BNB', assetType: 'crypto', exchange: 'BINANCE' },
  { symbol: 'XRP', name: 'XRP', assetType: 'crypto', exchange: 'BINANCE' },
  { symbol: 'DOGE', name: 'Dogecoin (DOGE)', assetType: 'crypto', exchange: 'BINANCE' },
  { symbol: 'ADA', name: 'Cardano (ADA)', assetType: 'crypto', exchange: 'BINANCE' },
  { symbol: 'AVAX', name: 'Avalanche (AVAX)', assetType: 'crypto', exchange: 'BINANCE' },
  { symbol: 'DOT', name: 'Polkadot (DOT)', assetType: 'crypto', exchange: 'BINANCE' },
];

export const POPULAR_ASSETS: SearchResult[] = Array.from(
  new Map(
    [...US_EQUITIES, ...CANADA_EQUITIES, ...ETFS_AND_INDEXES, ...COMMODITIES_AND_CRYPTO]
      .map(asset => [asset.symbol, asset]),
  ).values(),
);

let lastQuery = '';
let lastResults: SearchResult[] = [];
let lastTime = 0;
const CACHE_TTL = 30_000;

function includesIgnoreCase(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

export async function searchSymbols(query: string): Promise<SearchResult[]> {
  const q = query.trim();
  if (!q) {
    return POPULAR_ASSETS;
  }

  if (q === lastQuery && Date.now() - lastTime < CACHE_TTL) {
    return lastResults;
  }

  const normalized = q.toLowerCase();
  const results = POPULAR_ASSETS
    .filter(asset =>
      includesIgnoreCase(asset.symbol, normalized) ||
      includesIgnoreCase(asset.name, normalized) ||
      includesIgnoreCase(asset.exchange, normalized),
    )
    .sort((a, b) => {
      const aExact = a.symbol.toLowerCase() === normalized ? 3 : a.symbol.toLowerCase().startsWith(normalized) ? 2 : 0;
      const bExact = b.symbol.toLowerCase() === normalized ? 3 : b.symbol.toLowerCase().startsWith(normalized) ? 2 : 0;
      if (aExact !== bExact) return bExact - aExact;
      return a.symbol.localeCompare(b.symbol);
    });

  lastQuery = q;
  lastResults = results;
  lastTime = Date.now();
  return results;
}

export async function getSymbolInfo(symbol: string): Promise<SearchResult | null> {
  const normalized = symbol.trim().toUpperCase();
  return POPULAR_ASSETS.find(asset => asset.symbol.toUpperCase() === normalized) ?? null;
}

export function assetTypeLabel(t: AssetType): string {
  switch (t) {
    case 'equity': return 'Equity';
    case 'etf': return 'ETF';
    case 'futures': return 'Futures';
    case 'index': return 'Index';
    case 'crypto': return 'Crypto';
    default: return 'Other';
  }
}

export function assetTypeColor(t: AssetType): string {
  switch (t) {
    case 'equity': return 'green';
    case 'etf': return 'cyan';
    case 'futures': return 'gold';
    case 'index': return 'purple';
    case 'crypto': return 'orange';
    default: return 'default';
  }
}
