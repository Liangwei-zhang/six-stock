import { delCache, getCache, redis, setCache } from '../core/cache.js';
import { pool, query } from '../db/pool.js';

const ACTIVE_SYMBOLS_CACHE_KEY = 'active_symbols';
const ACTIVE_SYMBOLS_DIRTY_KEY = 'state:active_symbols:dirty';
const ACTIVE_SYMBOLS_REFRESH_LOCK_KEY = 'lock:active_symbols:refresh';
const ACTIVE_SYMBOLS_REFRESHED_KEY = 'state:active_symbols:refreshed';
const ACTIVE_SYMBOLS_CACHE_TTL_SEC = 60;
const ACTIVE_SYMBOLS_DIRTY_TTL_SEC = 7 * 24 * 60 * 60;
const ACTIVE_SYMBOLS_REFRESH_LOCK_TTL_SEC = 30;
const ACTIVE_SYMBOLS_REFRESHED_TTL_SEC = 60;
const ACTIVE_SYMBOLS_REFRESH_WAIT_MS = 2_000;
const ACTIVE_SYMBOLS_REFRESH_POLL_MS = 100;

let activeSymbolsDirty = false;
let initialRefreshPending = true;
let localRefreshInFlight = false;

interface LoadActiveSymbolsOptions {
  limit?: number;
  refreshSource?: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

async function readRemoteDirtyFlag(): Promise<boolean> {
  try {
    return (await redis.get(ACTIVE_SYMBOLS_DIRTY_KEY)) === '1';
  } catch {
    return activeSymbolsDirty;
  }
}

async function hasRecentRefresh(): Promise<boolean> {
  try {
    return Boolean(await redis.get(ACTIVE_SYMBOLS_REFRESHED_KEY));
  } catch {
    return false;
  }
}

async function writeDirtyFlag(dirty: boolean): Promise<void> {
  activeSymbolsDirty = dirty;

  if (!dirty) {
    try {
      await redis.del(ACTIVE_SYMBOLS_DIRTY_KEY);
    } catch {
      // Ignore Redis failures and rely on process-local state.
    }
    return;
  }

  try {
    await redis.setex(ACTIVE_SYMBOLS_DIRTY_KEY, ACTIVE_SYMBOLS_DIRTY_TTL_SEC, '1');
  } catch {
    // Ignore Redis failures and rely on process-local state.
  }
}

async function markRefreshCompleted(): Promise<void> {
  initialRefreshPending = false;
  try {
    await redis.setex(ACTIVE_SYMBOLS_REFRESHED_KEY, ACTIVE_SYMBOLS_REFRESHED_TTL_SEC, String(Date.now()));
  } catch {
    // Ignore Redis failures and rely on process-local state.
  }
}

async function shouldRefreshActiveSymbols(): Promise<boolean> {
  if (initialRefreshPending) {
    const recentlyRefreshed = await hasRecentRefresh();
    if (!recentlyRefreshed) {
      return true;
    }
    initialRefreshPending = false;
  }

  try {
    const remoteDirty = await redis.get(ACTIVE_SYMBOLS_DIRTY_KEY);
    if (remoteDirty === '1') {
      activeSymbolsDirty = true;
      return true;
    }

    activeSymbolsDirty = false;
    return false;
  } catch {
    return activeSymbolsDirty;
  }
}

async function acquireRefreshLock(): Promise<'redis' | 'local' | null> {
  try {
    const locked = await redis.set(
      ACTIVE_SYMBOLS_REFRESH_LOCK_KEY,
      String(Date.now()),
      'EX',
      ACTIVE_SYMBOLS_REFRESH_LOCK_TTL_SEC,
      'NX',
    );
    return locked ? 'redis' : null;
  } catch {
    if (localRefreshInFlight) return null;
    localRefreshInFlight = true;
    return 'local';
  }
}

async function releaseRefreshLock(lockType: 'redis' | 'local' | null): Promise<void> {
  if (lockType === 'redis') {
    try {
      await redis.del(ACTIVE_SYMBOLS_REFRESH_LOCK_KEY);
    } catch {
      // Ignore Redis failures and let TTL clear the lock.
    }
    return;
  }

  if (lockType === 'local') {
    localRefreshInFlight = false;
  }
}

async function isRefreshLockHeld(): Promise<boolean> {
  try {
    return Boolean(await redis.get(ACTIVE_SYMBOLS_REFRESH_LOCK_KEY));
  } catch {
    return localRefreshInFlight;
  }
}

async function waitForRefreshLockRelease(): Promise<void> {
  const attempts = Math.ceil(ACTIVE_SYMBOLS_REFRESH_WAIT_MS / ACTIVE_SYMBOLS_REFRESH_POLL_MS);
  for (let index = 0; index < attempts; index++) {
    if (!(await isRefreshLockHeld())) return;
    await delay(ACTIVE_SYMBOLS_REFRESH_POLL_MS);
  }
}

export async function markActiveSymbolsDirty(): Promise<void> {
  await delCache(ACTIVE_SYMBOLS_CACHE_KEY);
  await writeDirtyFlag(true);
}

export async function refreshActiveSymbolsIfDirty(refreshSource = 'ActiveSymbols'): Promise<boolean> {
  if (!(await shouldRefreshActiveSymbols())) {
    return false;
  }

  const lockType = await acquireRefreshLock();
  if (!lockType) {
    await waitForRefreshLockRelease();

    if (await hasRecentRefresh()) {
      initialRefreshPending = false;
    }
    if (!(await readRemoteDirtyFlag())) {
      activeSymbolsDirty = false;
    }
    return false;
  }

  try {
    if (!(await shouldRefreshActiveSymbols())) {
      return false;
    }

    await pool.query('REFRESH MATERIALIZED VIEW CONCURRENTLY active_symbols');
    await delCache(ACTIVE_SYMBOLS_CACHE_KEY);
    await writeDirtyFlag(false);
    await markRefreshCompleted();
    return true;
  } catch (error) {
    console.warn(`[${refreshSource}] active_symbols refresh failed: ${(error as Error).message}`);
    return false;
  } finally {
    await releaseRefreshLock(lockType);
  }
}

export async function loadActiveSymbols(options: LoadActiveSymbolsOptions = {}): Promise<string[]> {
  await refreshActiveSymbolsIfDirty(options.refreshSource ?? 'ActiveSymbols');

  if (!options.limit) {
    const cached = await getCache(ACTIVE_SYMBOLS_CACHE_KEY);
    if (isStringArray(cached)) {
      return cached;
    }
  }

  const rows = await query<{ symbol: string }>(
    options.limit
      ? `SELECT symbol
         FROM active_symbols
         ORDER BY symbol ASC
         LIMIT $1`
      : 'SELECT symbol FROM active_symbols',
    options.limit ? [options.limit] : undefined,
  );
  const symbols = rows.map((row) => row.symbol);

  if (!options.limit) {
    await setCache(ACTIVE_SYMBOLS_CACHE_KEY, symbols, ACTIVE_SYMBOLS_CACHE_TTL_SEC);
  }

  return symbols;
}