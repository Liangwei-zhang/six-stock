import type { IMarketDB, OHLCVRecord } from '../core/types';
import { fetchViaServer, writeHeaders } from '../services/serverBridge';

const DB_NAME = 'MarketDB_v3';
const DB_VERSION = 1;

export const SIX_MONTHS_MS = 6 * 30 * 24 * 3600_000;

let idb: IDBDatabase | null = null;
let serverDbAvailable: boolean | null = null;
let serverDbCheckedAt = 0;
let serverDbProbe: Promise<boolean> | null = null;

function openIDB(): Promise<IDBDatabase> {
  if (idb) {
    return Promise.resolve(idb);
  }
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      idb = request.result;
      resolve(idb);
    };

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains('ohlcv')) {
        const store = database.createObjectStore('ohlcv', { keyPath: ['symbol', 'timestamp'] });
        store.createIndex('by_symbol', 'symbol', { unique: false });
      }

      if (!database.objectStoreNames.contains('watchlist')) {
        database.createObjectStore('watchlist', { keyPath: 'symbol' });
      }

      if (!database.objectStoreNames.contains('quote_cache')) {
        const store = database.createObjectStore('quote_cache', { keyPath: 'symbol' });
        store.createIndex('by_expires', 'expiresAt', { unique: false });
      }
    };
  });
}

function idbTx(
  storeName: string,
  mode: IDBTransactionMode,
  handler: (store: IDBObjectStore) => IDBRequest | void,
): Promise<any> {
  return openIDB().then(database => new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    transaction.onerror = () => reject(transaction.error);

    const request = handler(store);
    if (request) {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      return;
    }

    transaction.oncomplete = () => resolve(undefined);
  }));
}

async function serverPost(path: string, body: unknown): Promise<boolean> {
  if (!await supportsServerDb()) {
    return false;
  }

  try {
    const response = await fetchViaServer(path, {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify(body),
    }, 8000);
    if (response.status === 503) {
      markServerDbUnavailable();
      return false;
    }
    return response.ok;
  } catch {
    return false;
  }
}

async function serverGet<T>(path: string): Promise<T | null> {
  if (!await supportsServerDb()) {
    return null;
  }

  try {
    const response = await fetchViaServer(path, { method: 'GET' }, 8000);
    if (!response.ok) {
      if (response.status === 503) {
        markServerDbUnavailable();
      }
      return null;
    }
    return response.json() as Promise<T>;
  } catch {
    return null;
  }
}

function markServerDbUnavailable(): void {
  serverDbAvailable = false;
  serverDbCheckedAt = Date.now();
}

async function supportsServerDb(): Promise<boolean> {
  const now = Date.now();
  if (serverDbAvailable !== null && now - serverDbCheckedAt < 60_000) {
    return serverDbAvailable;
  }

  if (!serverDbProbe) {
    serverDbProbe = (async () => {
      try {
        const response = await fetchViaServer('/health', { method: 'GET' }, 2000);
        if (!response.ok) {
          serverDbAvailable = false;
          serverDbCheckedAt = Date.now();
          return false;
        }

        const payload = await response.json() as {
          db?: { available?: boolean };
        };
        serverDbAvailable = payload?.db?.available === true;
        serverDbCheckedAt = Date.now();
        return serverDbAvailable;
      } catch {
        serverDbAvailable = false;
        serverDbCheckedAt = Date.now();
        return false;
      } finally {
        serverDbProbe = null;
      }
    })();
  }

  return serverDbProbe;
}

class MarketDB implements IMarketDB {
  async saveOHLCV(records: OHLCVRecord[]): Promise<void> {
    if (!records.length) {
      return;
    }

    try {
      const database = await openIDB();
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('ohlcv', 'readwrite');
        const store = transaction.objectStore('ohlcv');

        for (const record of records) {
          store.put(record);
        }

        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
    } catch (error) {
      console.warn('[MarketDB] IDB write error:', error);
    }

    void serverPost('/db/ohlcv', records);
  }

  async queryOHLCV(symbol: string, fromTs = 0): Promise<OHLCVRecord[]> {
    const serverRows = await serverGet<OHLCVRecord[]>(
      `/db/ohlcv/${encodeURIComponent(symbol)}?from=${fromTs}`,
    );

    if (serverRows && serverRows.length > 0) {
      void this.saveOHLCV(serverRows);
      return serverRows
        .filter(record => record.timestamp >= fromTs)
        .sort((left, right) => left.timestamp - right.timestamp);
    }

    return this.queryIDB(symbol, fromTs);
  }

  private async queryIDB(symbol: string, fromTs: number): Promise<OHLCVRecord[]> {
    try {
      const database = await openIDB();
      return new Promise((resolve, reject) => {
        const transaction = database.transaction('ohlcv', 'readonly');
        const index = transaction.objectStore('ohlcv').index('by_symbol');
        const request = index.getAll(IDBKeyRange.only(symbol));

        request.onsuccess = () => {
          resolve(
            (request.result as OHLCVRecord[])
              .filter(record => record.timestamp >= fromTs)
              .sort((left, right) => left.timestamp - right.timestamp),
          );
        };
        request.onerror = () => reject(request.error);
      });
    } catch {
      return [];
    }
  }

  async deleteOHLCV(symbol: string): Promise<void> {
    try {
      const database = await openIDB();
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('ohlcv', 'readwrite');
        const index = transaction.objectStore('ohlcv').index('by_symbol');
        const request = index.getAllKeys(IDBKeyRange.only(symbol));

        request.onsuccess = () => {
          for (const key of request.result as IDBValidKey[]) {
            transaction.objectStore('ohlcv').delete(key);
          }
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        };
        request.onerror = () => reject(request.error);
      });
    } catch {
      // ignore local cache delete failures
    }

    void serverPost(`/db/ohlcv/${encodeURIComponent(symbol)}/delete`, {});
  }

  async pruneOHLCV(symbol: string, maxAgeMs = SIX_MONTHS_MS): Promise<void> {
    const cutoff = Date.now() - maxAgeMs;

    try {
      const database = await openIDB();
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('ohlcv', 'readwrite');
        const store = transaction.objectStore('ohlcv');
        const index = store.index('by_symbol');
        const request = index.getAll(IDBKeyRange.only(symbol));

        request.onsuccess = () => {
          for (const record of request.result as OHLCVRecord[]) {
            if (record.timestamp < cutoff) {
              store.delete([record.symbol, record.timestamp]);
            }
          }
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        };
        request.onerror = () => reject(request.error);
      });
    } catch {
      // ignore local prune failures
    }
  }

  async cacheQuote(symbol: string, quote: unknown, ttlMs = 60_000): Promise<void> {
    try {
      await idbTx('quote_cache', 'readwrite', store =>
        store.put({ symbol, quote, expiresAt: Date.now() + ttlMs }),
      );
    } catch {
      // ignore quote cache failures
    }
  }

  async getCachedQuote<T = unknown>(symbol: string): Promise<T | null> {
    try {
      const entry: any = await idbTx('quote_cache', 'readonly', store => store.get(symbol));
      if (!entry || Date.now() > entry.expiresAt) {
        return null;
      }
      return entry.quote as T;
    } catch {
      return null;
    }
  }

  async evictExpiredQuotes(): Promise<void> {
    try {
      const database = await openIDB();
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('quote_cache', 'readwrite');
        const index = transaction.objectStore('quote_cache').index('by_expires');
        const request = index.getAllKeys(IDBKeyRange.upperBound(Date.now()));

        request.onsuccess = () => {
          for (const key of request.result as IDBValidKey[]) {
            transaction.objectStore('quote_cache').delete(key);
          }
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        };
        request.onerror = () => reject(request.error);
      });
    } catch {
      // ignore cleanup failures
    }
  }
}

export const marketDB = new MarketDB();
