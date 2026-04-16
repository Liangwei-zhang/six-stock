type ApiFetch = <T>(path: string, options?: RequestInit) => Promise<T>;

import {
  classifySubscriberSyncError,
  createDefaultSubscriberSyncMeta,
  normalizeSubscriberSyncErrorMessage,
  normalizeSubscriberSyncMeta,
  type SubscriberSyncMeta,
} from './subscriberSyncGovernance';
import { formatPortfolioLimitMessage, getMaxPortfolioCount } from './subscriberPlanLimits';

const STORAGE_KEY_PREFIX = 'subscriber_offline_v1:';
export const SUBSCRIBER_OFFLINE_STATE_EVENT = 'subscriber-offline-state';
const SERVER_SYNC_BACKOFF_MS = 8000;

const pendingFlushes = new Map<string, Promise<FlushResult>>();

export interface SubscriberAccountDraft {
  name: string | null;
  email: string | null;
  totalCapital: number;
  currency: string;
  locale: string;
  timezone: string;
  plan: string | null;
}

export interface SubscriberWatchlistItem {
  id: string;
  symbol: string;
  notify: boolean;
  min_score: number;
  created_at: string;
  pending?: boolean;
}

export interface SubscriberPortfolioItem {
  id: string;
  symbol: string;
  shares: number;
  avg_cost: number;
  total_capital: number;
  target_profit: number;
  stop_loss: number;
  notify: boolean;
  notes: string | null;
  updated_at: string;
  pending?: boolean;
}

type PendingOperation =
  | {
    type: 'account-upsert';
    payload: {
      name?: string | null;
      total_capital?: number;
      currency?: string;
      locale?: string;
      timezone?: string;
    };
  }
  | {
    type: 'watchlist-add';
    tempId: string;
    payload: {
      symbol: string;
      notify: boolean;
      min_score: number;
      created_at: string;
    };
  }
  | {
    type: 'watchlist-update';
    id: string;
    payload: {
      notify?: boolean;
      min_score?: number;
    };
  }
  | {
    type: 'watchlist-delete';
    id: string;
  }
  | {
    type: 'portfolio-add';
    tempId: string;
    payload: {
      symbol: string;
      shares: number;
      avg_cost: number;
      target_profit: number;
      stop_loss: number;
      notify: boolean;
      notes: string | null;
      updated_at: string;
    };
  }
  | {
    type: 'portfolio-update';
    id: string;
    payload: {
      shares?: number;
      avg_cost?: number;
      target_profit?: number;
      stop_loss?: number;
      notify?: boolean;
      notes?: string | null;
      updated_at?: string;
    };
  }
  | {
    type: 'portfolio-delete';
    id: string;
  };

export interface SubscriberOfflineState {
  version: 1;
  account: SubscriberAccountDraft;
  watchlist: SubscriberWatchlistItem[];
  portfolio: SubscriberPortfolioItem[];
  pending: PendingOperation[];
  meta: SubscriberSyncMeta;
}

interface SubscriberRemoteSnapshot {
  account?: Partial<SubscriberAccountDraft>;
  watchlist?: SubscriberWatchlistItem[];
  portfolio?: SubscriberPortfolioItem[];
}

interface FlushResult {
  state: SubscriberOfflineState;
  flushedCount: number;
  error: unknown | null;
}

interface FlushOptions {
  force?: boolean;
}

interface SubscriberOfflineStateEventDetail {
  userId: string;
  pendingCount: number;
}

interface QueuePortfolioInput {
  symbol: string;
  shares: number;
  avg_cost: number;
  target_profit?: number;
  stop_loss?: number;
  notify?: boolean;
  notes?: string | null;
}

type AccountUpsertPayload = {
  name?: string | null;
  total_capital?: number;
  currency?: string;
  locale?: string;
  timezone?: string;
};

const SUPPORTED_ACCOUNT_CURRENCIES = new Set(['USD', 'TWD', 'CNY', 'HKD', 'JPY', 'EUR', 'GBP']);

function normalizeAccountUpsertPayload(payloadInput: Record<string, unknown>): AccountUpsertPayload | null {
  const payload: AccountUpsertPayload = {};

  if (Object.prototype.hasOwnProperty.call(payloadInput, 'name')) {
    if (payloadInput.name === null || typeof payloadInput.name === 'string') {
      payload.name = payloadInput.name;
    }
  }

  if (Object.prototype.hasOwnProperty.call(payloadInput, 'total_capital')) {
    const totalCapital = Number(payloadInput.total_capital);
    if (Number.isFinite(totalCapital) && totalCapital > 0) {
      payload.total_capital = totalCapital;
    }
  }

  if (typeof payloadInput.currency === 'string' && payloadInput.currency.trim()) {
    const normalizedCurrency = payloadInput.currency.trim().toUpperCase();
    if (SUPPORTED_ACCOUNT_CURRENCIES.has(normalizedCurrency)) {
      payload.currency = normalizedCurrency;
    }
  }

  if (typeof payloadInput.locale === 'string' && payloadInput.locale.trim()) {
    payload.locale = payloadInput.locale.trim();
  }

  if (typeof payloadInput.timezone === 'string' && payloadInput.timezone.trim()) {
    payload.timezone = payloadInput.timezone.trim();
  }

  return Object.keys(payload).length > 0 ? payload : null;
}

function normalizePendingRate(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed >= 0.01 && parsed <= 1) return parsed;
  if (parsed > 1 && parsed <= 100) return parsed / 100;
  return fallback;
}

function normalizePendingOperation(operation: unknown): PendingOperation | null {
  if (!operation || typeof operation !== 'object') return null;

  const record = operation as Record<string, unknown>;
  const type = String(record.type ?? '');

  switch (type) {
    case 'account-upsert': {
      const payloadInput = (record.payload ?? {}) as Record<string, unknown>;
      const payload = normalizeAccountUpsertPayload(payloadInput);
      if (!payload) return null;

      return { type: 'account-upsert', payload };
    }

    case 'watchlist-add': {
      const tempId = String(record.tempId ?? createLocalId('watch'));
      const payloadInput = (record.payload ?? {}) as Record<string, unknown>;
      const symbol = String(payloadInput.symbol ?? '').trim().toUpperCase();
      if (!symbol) return null;

      const minScore = Number(payloadInput.min_score);
      const createdAt = typeof payloadInput.created_at === 'string' && payloadInput.created_at
        ? payloadInput.created_at
        : nowIso();

      return {
        type: 'watchlist-add',
        tempId,
        payload: {
          symbol,
          notify: payloadInput.notify !== undefined ? Boolean(payloadInput.notify) : true,
          min_score: Number.isFinite(minScore) ? Math.max(0, Math.min(100, Math.trunc(minScore))) : 65,
          created_at: createdAt,
        },
      };
    }

    case 'watchlist-update': {
      const id = String(record.id ?? '').trim();
      if (!id) return null;
      const payloadInput = (record.payload ?? {}) as Record<string, unknown>;
      const payload: { notify?: boolean; min_score?: number } = {};

      if (payloadInput.notify !== undefined) {
        payload.notify = Boolean(payloadInput.notify);
      }
      if (payloadInput.min_score !== undefined) {
        const minScore = Number(payloadInput.min_score);
        if (Number.isFinite(minScore)) {
          payload.min_score = Math.max(0, Math.min(100, Math.trunc(minScore)));
        }
      }

      return { type: 'watchlist-update', id, payload };
    }

    case 'watchlist-delete': {
      const id = String(record.id ?? '').trim();
      if (!id) return null;
      return { type: 'watchlist-delete', id };
    }

    case 'portfolio-add': {
      const tempId = String(record.tempId ?? createLocalId('portfolio'));
      const payloadInput = (record.payload ?? {}) as Record<string, unknown>;
      const symbol = String(payloadInput.symbol ?? '').trim().toUpperCase();
      if (!symbol) return null;

      const sharesParsed = Number(payloadInput.shares);
      const avgCostParsed = Number(payloadInput.avg_cost);
      const shares = Number.isFinite(sharesParsed) ? Math.max(1, Math.trunc(sharesParsed)) : 1;
      const avg_cost = Number.isFinite(avgCostParsed) && avgCostParsed > 0 ? avgCostParsed : 1;

      return {
        type: 'portfolio-add',
        tempId,
        payload: {
          symbol,
          shares,
          avg_cost,
          target_profit: normalizePendingRate(payloadInput.target_profit, 0.15),
          stop_loss: normalizePendingRate(payloadInput.stop_loss, 0.08),
          notify: payloadInput.notify !== undefined ? Boolean(payloadInput.notify) : true,
          notes: payloadInput.notes == null ? null : String(payloadInput.notes),
          updated_at: typeof payloadInput.updated_at === 'string' && payloadInput.updated_at
            ? payloadInput.updated_at
            : nowIso(),
        },
      };
    }

    case 'portfolio-update': {
      const id = String(record.id ?? '').trim();
      if (!id) return null;

      const payloadInput = (record.payload ?? {}) as Record<string, unknown>;
      const payload: {
        shares?: number;
        avg_cost?: number;
        target_profit?: number;
        stop_loss?: number;
        notify?: boolean;
        notes?: string | null;
        updated_at?: string;
      } = {};

      if (payloadInput.shares !== undefined) {
        const shares = Number(payloadInput.shares);
        if (Number.isFinite(shares)) payload.shares = Math.max(1, Math.trunc(shares));
      }
      if (payloadInput.avg_cost !== undefined) {
        const avgCost = Number(payloadInput.avg_cost);
        if (Number.isFinite(avgCost) && avgCost > 0) payload.avg_cost = avgCost;
      }
      if (payloadInput.target_profit !== undefined) {
        payload.target_profit = normalizePendingRate(payloadInput.target_profit, 0.15);
      }
      if (payloadInput.stop_loss !== undefined) {
        payload.stop_loss = normalizePendingRate(payloadInput.stop_loss, 0.08);
      }
      if (payloadInput.notify !== undefined) {
        payload.notify = Boolean(payloadInput.notify);
      }
      if (payloadInput.notes !== undefined) {
        payload.notes = payloadInput.notes == null ? null : String(payloadInput.notes);
      }
      if (payloadInput.updated_at !== undefined && typeof payloadInput.updated_at === 'string') {
        payload.updated_at = payloadInput.updated_at;
      }

      return { type: 'portfolio-update', id, payload };
    }

    case 'portfolio-delete': {
      const id = String(record.id ?? '').trim();
      if (!id) return null;
      return { type: 'portfolio-delete', id };
    }

    default:
      return null;
  }
}

function storageKey(userId: string): string {
  return `${STORAGE_KEY_PREFIX}${userId}`;
}

function hasStorage(): boolean {
  return typeof localStorage !== 'undefined';
}

function nowIso(): string {
  return new Date().toISOString();
}

function createLocalId(prefix: string): string {
  return `local:${prefix}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeAccountDraft(input?: Partial<SubscriberAccountDraft>): SubscriberAccountDraft {
  return {
    name: input?.name ?? null,
    email: input?.email ?? null,
    totalCapital: Number(input?.totalCapital ?? 0),
    currency: String(input?.currency ?? 'USD'),
    locale: String(input?.locale ?? 'zh-TW'),
    timezone: String(input?.timezone ?? 'Asia/Taipei'),
    plan: typeof input?.plan === 'string' && input.plan.trim() ? input.plan.trim() : null,
  };
}

function normalizeWatchlistItem(input: Partial<SubscriberWatchlistItem>): SubscriberWatchlistItem {
  return {
    id: String(input.id ?? createLocalId('watch')),
    symbol: String(input.symbol ?? '').trim().toUpperCase(),
    notify: Boolean(input.notify ?? true),
    min_score: Number(input.min_score ?? 65),
    created_at: String(input.created_at ?? nowIso()),
    pending: Boolean(input.pending ?? false),
  };
}

function normalizePortfolioItem(input: Partial<SubscriberPortfolioItem>): SubscriberPortfolioItem {
  const shares = Math.max(0, Math.trunc(Number(input.shares ?? 0)));
  const avgCost = Number(input.avg_cost ?? 0);
  const totalCapital = Number(
    input.total_capital
    ?? parseFloat((shares * avgCost).toFixed(2)),
  );

  return {
    id: String(input.id ?? createLocalId('portfolio')),
    symbol: String(input.symbol ?? '').trim().toUpperCase(),
    shares,
    avg_cost: avgCost,
    total_capital: totalCapital,
    target_profit: Number(input.target_profit ?? 0.15),
    stop_loss: Number(input.stop_loss ?? 0.08),
    notify: Boolean(input.notify ?? true),
    notes: input.notes == null ? null : String(input.notes),
    updated_at: String(input.updated_at ?? nowIso()),
    pending: Boolean(input.pending ?? false),
  };
}

function sortWatchlist(items: SubscriberWatchlistItem[]): SubscriberWatchlistItem[] {
  return [...items].sort((left, right) => +new Date(right.created_at) - +new Date(left.created_at));
}

function sortPortfolio(items: SubscriberPortfolioItem[]): SubscriberPortfolioItem[] {
  return [...items].sort((left, right) => right.total_capital - left.total_capital || left.symbol.localeCompare(right.symbol));
}

function createDefaultState(seed?: Partial<SubscriberAccountDraft>): SubscriberOfflineState {
  return {
    version: 1,
    account: normalizeAccountDraft(seed),
    watchlist: [],
    portfolio: [],
    pending: [],
    meta: createDefaultSubscriberSyncMeta(),
  };
}

function cloneState(state: SubscriberOfflineState): SubscriberOfflineState {
  return {
    ...state,
    account: { ...state.account },
    watchlist: state.watchlist.map(item => ({ ...item })),
    portfolio: state.portfolio.map(item => ({ ...item })),
    pending: state.pending.map(operation => JSON.parse(JSON.stringify(operation)) as PendingOperation),
    meta: { ...state.meta },
  };
}

function emitStateChanged(userId: string, state: SubscriberOfflineState): void {
  if (typeof window === 'undefined') return;

  window.dispatchEvent(new CustomEvent<SubscriberOfflineStateEventDetail>(SUBSCRIBER_OFFLINE_STATE_EVENT, {
    detail: {
      userId,
      pendingCount: state.pending.length,
    },
  }));
}

function writeState(userId: string, state: SubscriberOfflineState): SubscriberOfflineState {
  const next = refreshPendingFlags(state);
  if (hasStorage()) {
    localStorage.setItem(storageKey(userId), JSON.stringify(next));
  }
  emitStateChanged(userId, next);
  return next;
}

function clearSyncErrorMeta(state: SubscriberOfflineState): void {
  state.meta.lastSyncErrorAt = null;
  state.meta.lastSyncErrorCategory = null;
  state.meta.lastSyncErrorMessage = null;
  state.meta.lastQueueClearedAt = null;
}

function shouldPauseAutoRetry(state: SubscriberOfflineState): boolean {
  if (state.pending.length === 0 || !state.meta.lastSyncErrorAt || !state.meta.lastSyncErrorCategory) {
    return false;
  }

  if (state.meta.lastSyncErrorCategory === 'validation' || state.meta.lastSyncErrorCategory === 'auth') {
    // Validation/auth failures are unlikely to recover without user changes; keep queue as-is and avoid request spam.
    return true;
  }

  if (state.meta.lastSyncErrorCategory === 'server') {
    const elapsed = Date.now() - new Date(state.meta.lastSyncErrorAt).getTime();
    return Number.isFinite(elapsed) && elapsed < SERVER_SYNC_BACKOFF_MS;
  }

  return false;
}

function readStoredState(userId: string): SubscriberOfflineState | null {
  if (!hasStorage()) return null;

  const raw = localStorage.getItem(storageKey(userId));
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<SubscriberOfflineState>;
    const state: SubscriberOfflineState = {
      version: 1,
      account: normalizeAccountDraft(parsed.account),
      watchlist: sortWatchlist(Array.isArray(parsed.watchlist) ? parsed.watchlist.map(item => normalizeWatchlistItem(item)) : []),
      portfolio: sortPortfolio(Array.isArray(parsed.portfolio) ? parsed.portfolio.map(item => normalizePortfolioItem(item)) : []),
      pending: Array.isArray(parsed.pending)
        ? parsed.pending
          .map(operation => normalizePendingOperation(operation))
          .filter((operation): operation is PendingOperation => operation !== null)
        : [],
      meta: normalizeSubscriberSyncMeta(parsed.meta),
    };
    return refreshPendingFlags(state);
  } catch {
    return null;
  }
}

function isWatchlistPending(item: SubscriberWatchlistItem, pending: PendingOperation[]): boolean {
  return pending.some(operation => (
    (operation.type === 'watchlist-add' && operation.payload.symbol === item.symbol)
    || ((operation.type === 'watchlist-update' || operation.type === 'watchlist-delete') && operation.id === item.id)
  ));
}

function isPortfolioPending(item: SubscriberPortfolioItem, pending: PendingOperation[]): boolean {
  return pending.some(operation => (
    (operation.type === 'portfolio-add' && operation.payload.symbol === item.symbol)
    || ((operation.type === 'portfolio-update' || operation.type === 'portfolio-delete') && operation.id === item.id)
  ));
}

function refreshPendingFlags(state: SubscriberOfflineState): SubscriberOfflineState {
  return {
    ...state,
    watchlist: sortWatchlist(state.watchlist.map(item => ({
      ...item,
      pending: isWatchlistPending(item, state.pending),
    }))),
    portfolio: sortPortfolio(state.portfolio.map(item => ({
      ...item,
      pending: isPortfolioPending(item, state.pending),
    }))),
  };
}

function ensureState(userId: string, seed?: Partial<SubscriberAccountDraft>): SubscriberOfflineState {
  const existing = readStoredState(userId);
  if (existing) {
    if (!seed) return existing;
    const seeded = cloneState(existing);
    seeded.account = normalizeAccountDraft({
      ...seeded.account,
      ...seed,
    });
    return writeState(userId, seeded);
  }

  return writeState(userId, createDefaultState(seed));
}

function applyOperationOverlay(state: SubscriberOfflineState, operation: PendingOperation): SubscriberOfflineState {
  const next = cloneState(state);

  switch (operation.type) {
    case 'account-upsert': {
      next.account = normalizeAccountDraft({
        ...next.account,
        name: operation.payload.name === undefined ? next.account.name : operation.payload.name,
        totalCapital: operation.payload.total_capital ?? next.account.totalCapital,
        currency: operation.payload.currency ?? next.account.currency,
        locale: operation.payload.locale ?? next.account.locale,
        timezone: operation.payload.timezone ?? next.account.timezone,
      });
      return next;
    }
    case 'watchlist-add': {
      const item = normalizeWatchlistItem({
        id: operation.tempId,
        symbol: operation.payload.symbol,
        notify: operation.payload.notify,
        min_score: operation.payload.min_score,
        created_at: operation.payload.created_at,
        pending: true,
      });
      const existingIndex = next.watchlist.findIndex(current => current.symbol === item.symbol);
      if (existingIndex >= 0) {
        next.watchlist[existingIndex] = item;
      } else {
        next.watchlist.unshift(item);
      }
      return next;
    }
    case 'watchlist-update': {
      next.watchlist = next.watchlist.map(item => item.id === operation.id
        ? normalizeWatchlistItem({
          ...item,
          ...operation.payload,
          pending: true,
        })
        : item);
      return next;
    }
    case 'watchlist-delete': {
      next.watchlist = next.watchlist.filter(item => item.id !== operation.id);
      return next;
    }
    case 'portfolio-add': {
      const item = normalizePortfolioItem({
        id: operation.tempId,
        symbol: operation.payload.symbol,
        shares: operation.payload.shares,
        avg_cost: operation.payload.avg_cost,
        total_capital: parseFloat((operation.payload.shares * operation.payload.avg_cost).toFixed(2)),
        target_profit: operation.payload.target_profit,
        stop_loss: operation.payload.stop_loss,
        notify: operation.payload.notify,
        notes: operation.payload.notes,
        updated_at: operation.payload.updated_at,
        pending: true,
      });
      const existingIndex = next.portfolio.findIndex(current => current.symbol === item.symbol);
      if (existingIndex >= 0) {
        next.portfolio[existingIndex] = item;
      } else {
        next.portfolio.push(item);
      }
      return next;
    }
    case 'portfolio-update': {
      next.portfolio = next.portfolio.map(item => {
        if (item.id !== operation.id) return item;
        const shares = operation.payload.shares ?? item.shares;
        const avgCost = operation.payload.avg_cost ?? item.avg_cost;
        return normalizePortfolioItem({
          ...item,
          ...operation.payload,
          shares,
          avg_cost: avgCost,
          total_capital: parseFloat((shares * avgCost).toFixed(2)),
          updated_at: operation.payload.updated_at ?? nowIso(),
          pending: true,
        });
      });
      return next;
    }
    case 'portfolio-delete': {
      next.portfolio = next.portfolio.filter(item => item.id !== operation.id);
      return next;
    }
  }
}

function overlayPendingOperations(base: SubscriberOfflineState, pending: PendingOperation[]): SubscriberOfflineState {
  let next = cloneState(base);
  next.pending = pending.map(operation => JSON.parse(JSON.stringify(operation)) as PendingOperation);

  for (const operation of pending) {
    next = applyOperationOverlay(next, operation);
  }

  return refreshPendingFlags(next);
}

function rewritePendingIds(pending: PendingOperation[], kind: 'watchlist' | 'portfolio', tempId: string, realId: string): PendingOperation[] {
  return pending.map(operation => {
    if (kind === 'watchlist') {
      if ((operation.type === 'watchlist-update' || operation.type === 'watchlist-delete') && operation.id === tempId) {
        return { ...operation, id: realId };
      }
      return operation;
    }

    if ((operation.type === 'portfolio-update' || operation.type === 'portfolio-delete') && operation.id === tempId) {
      return { ...operation, id: realId };
    }
    return operation;
  });
}

function isLocalId(id: string): boolean {
  return id.startsWith('local:');
}

export function ensureSubscriberOfflineState(userId: string, seed?: Partial<SubscriberAccountDraft>): SubscriberOfflineState {
  return ensureState(userId, seed);
}

export function loadSubscriberOfflineState(userId: string): SubscriberOfflineState | null {
  return readStoredState(userId);
}

export function getSubscriberPendingCount(userId: string): number {
  return readStoredState(userId)?.pending.length ?? 0;
}

export function mergeSubscriberRemoteSnapshot(
  userId: string,
  snapshot: SubscriberRemoteSnapshot,
  seed?: Partial<SubscriberAccountDraft>,
): SubscriberOfflineState {
  const existing = ensureState(userId, seed);
  const base: SubscriberOfflineState = {
    version: 1,
    account: normalizeAccountDraft({
      ...existing.account,
      ...snapshot.account,
    }),
    watchlist: snapshot.watchlist
      ? sortWatchlist(snapshot.watchlist.map(item => normalizeWatchlistItem(item)))
      : existing.watchlist.map(item => ({ ...item, pending: false })),
    portfolio: snapshot.portfolio
      ? sortPortfolio(snapshot.portfolio.map(item => normalizePortfolioItem(item)))
      : existing.portfolio.map(item => ({ ...item, pending: false })),
    pending: existing.pending,
    meta: {
      ...existing.meta,
      lastHydratedAt: nowIso(),
      lastQueueClearedAt: null,
    },
  };

  return writeState(userId, overlayPendingOperations(base, existing.pending));
}

export function clearSubscriberOfflineQueue(userId: string): SubscriberOfflineState {
  const state = ensureState(userId);
  const next = cloneState(state);

  next.pending = [];
  next.meta.lastQueueClearedAt = nowIso();
  next.meta.lastSyncErrorAt = null;
  next.meta.lastSyncErrorCategory = null;
  next.meta.lastSyncErrorMessage = null;

  return writeState(userId, next);
}

export function queueAccountDraftUpdate(
  userId: string,
  payload: {
    name?: string | null;
    total_capital?: number;
    currency?: string;
    locale?: string;
    timezone?: string;
  },
  seed?: Partial<SubscriberAccountDraft>,
): SubscriberOfflineState {
  const state = ensureState(userId, seed);
  const next = cloneState(state);
  const normalizedPayload = normalizeAccountUpsertPayload(payload as Record<string, unknown>);

  next.account = normalizeAccountDraft({
    ...next.account,
    name: normalizedPayload?.name === undefined ? next.account.name : normalizedPayload.name,
    totalCapital: normalizedPayload?.total_capital ?? next.account.totalCapital,
    currency: normalizedPayload?.currency ?? next.account.currency,
    locale: normalizedPayload?.locale ?? next.account.locale,
    timezone: normalizedPayload?.timezone ?? next.account.timezone,
  });
  next.pending = next.pending.filter(operation => operation.type !== 'account-upsert');
  if (normalizedPayload) {
    next.pending.push({ type: 'account-upsert', payload: normalizedPayload });
  }
  clearSyncErrorMeta(next);

  return writeState(userId, next);
}

export function queueWatchlistAdd(
  userId: string,
  payload: { symbol: string; notify?: boolean; min_score?: number },
  seed?: Partial<SubscriberAccountDraft>,
): SubscriberOfflineState {
  const state = ensureState(userId, seed);
  const normalizedSymbol = payload.symbol.trim().toUpperCase();
  if (!normalizedSymbol) {
    return state;
  }
  if (state.watchlist.some(item => item.symbol === normalizedSymbol)) {
    return state;
  }

  const next = cloneState(state);
  const tempId = createLocalId('watch');
  const createdAt = nowIso();
  next.watchlist.unshift(normalizeWatchlistItem({
    id: tempId,
    symbol: normalizedSymbol,
    notify: payload.notify ?? true,
    min_score: payload.min_score ?? 65,
    created_at: createdAt,
    pending: true,
  }));
  next.pending.push({
    type: 'watchlist-add',
    tempId,
    payload: {
      symbol: normalizedSymbol,
      notify: payload.notify ?? true,
      min_score: payload.min_score ?? 65,
      created_at: createdAt,
    },
  });
  clearSyncErrorMeta(next);

  return writeState(userId, next);
}

export function queueWatchlistUpdate(
  userId: string,
  id: string,
  payload: { notify?: boolean; min_score?: number },
  seed?: Partial<SubscriberAccountDraft>,
): SubscriberOfflineState {
  const state = ensureState(userId, seed);
  const next = cloneState(state);
  const addIndex = next.pending.findIndex(operation => operation.type === 'watchlist-add' && operation.tempId === id);

  if (addIndex >= 0) {
    const current = next.pending[addIndex] as Extract<PendingOperation, { type: 'watchlist-add' }>;
    next.pending[addIndex] = {
      ...current,
      payload: {
        ...current.payload,
        ...payload,
      },
    };
  } else {
    next.pending = next.pending.filter(operation => !(operation.type === 'watchlist-update' && operation.id === id));
    next.pending.push({ type: 'watchlist-update', id, payload });
  }

  next.watchlist = next.watchlist.map(item => item.id === id
    ? normalizeWatchlistItem({
      ...item,
      ...payload,
      pending: true,
    })
    : item);
  clearSyncErrorMeta(next);

  return writeState(userId, next);
}

export function queueWatchlistDelete(
  userId: string,
  id: string,
  seed?: Partial<SubscriberAccountDraft>,
): SubscriberOfflineState {
  const state = ensureState(userId, seed);
  const next = cloneState(state);

  if (isLocalId(id)) {
    next.pending = next.pending.filter(operation => !(operation.type === 'watchlist-add' && operation.tempId === id));
  } else {
    next.pending = next.pending.filter(operation => !(
      ((operation.type === 'watchlist-update' || operation.type === 'watchlist-delete') && operation.id === id)
    ));
    next.pending.push({ type: 'watchlist-delete', id });
  }

  next.watchlist = next.watchlist.filter(item => item.id !== id);
  clearSyncErrorMeta(next);
  return writeState(userId, next);
}

export function queuePortfolioSave(
  userId: string,
  input: QueuePortfolioInput,
  options?: { id?: string },
  seed?: Partial<SubscriberAccountDraft>,
): SubscriberOfflineState {
  const state = ensureState(userId, seed);
  const normalizedSymbol = input.symbol.trim().toUpperCase();
  if (!normalizedSymbol) {
    return state;
  }

  const next = cloneState(state);
  const existing = options?.id
    ? next.portfolio.find(item => item.id === options.id) ?? null
    : next.portfolio.find(item => item.symbol === normalizedSymbol) ?? null;
  const updatedAt = nowIso();
  const activePlan = (seed?.plan ?? state.account.plan ?? '').trim();

  const parsedShares = Math.trunc(Number(input.shares));
  const parsedAvgCost = Number(input.avg_cost);
  const targetProfitInput = input.target_profit ?? existing?.target_profit ?? 0.15;
  const stopLossInput = input.stop_loss ?? existing?.stop_loss ?? 0.08;

  const normalizedPayload = {
    shares: Number.isFinite(parsedShares) ? Math.max(1, parsedShares) : 1,
    avg_cost: Number.isFinite(parsedAvgCost) && parsedAvgCost > 0 ? parsedAvgCost : 1,
    target_profit: normalizePendingRate(targetProfitInput, 0.15),
    stop_loss: normalizePendingRate(stopLossInput, 0.08),
    notify: Boolean(input.notify ?? existing?.notify ?? true),
    notes: input.notes == null ? (existing?.notes ?? null) : String(input.notes),
    updated_at: updatedAt,
  };

  if (existing) {
    const addIndex = next.pending.findIndex(operation => operation.type === 'portfolio-add' && operation.tempId === existing.id);
    if (addIndex >= 0) {
      const current = next.pending[addIndex] as Extract<PendingOperation, { type: 'portfolio-add' }>;
      next.pending[addIndex] = {
        ...current,
        payload: {
          ...current.payload,
          ...normalizedPayload,
        },
      };
    } else {
      next.pending = next.pending.filter(operation => !(operation.type === 'portfolio-update' && operation.id === existing.id));
      next.pending.push({
        type: 'portfolio-update',
        id: existing.id,
        payload: normalizedPayload,
      });
    }

    next.portfolio = next.portfolio.map(item => item.id === existing.id
      ? normalizePortfolioItem({
        ...item,
        symbol: normalizedSymbol,
        ...normalizedPayload,
        total_capital: parseFloat((normalizedPayload.shares * normalizedPayload.avg_cost).toFixed(2)),
        pending: true,
      })
      : item)
    ;
    clearSyncErrorMeta(next);

    return writeState(userId, next);
  }

  if (activePlan) {
    const maxPortfolioCount = getMaxPortfolioCount(activePlan);
    if (next.portfolio.length >= maxPortfolioCount) {
      throw new Error(formatPortfolioLimitMessage(maxPortfolioCount));
    }
  }

  const tempId = createLocalId('portfolio');
  next.portfolio.push(normalizePortfolioItem({
    id: tempId,
    symbol: normalizedSymbol,
    ...normalizedPayload,
    total_capital: parseFloat((normalizedPayload.shares * normalizedPayload.avg_cost).toFixed(2)),
    pending: true,
  }));
  next.pending.push({
    type: 'portfolio-add',
    tempId,
    payload: {
      symbol: normalizedSymbol,
      ...normalizedPayload,
    },
  });
  clearSyncErrorMeta(next);

  return writeState(userId, next);
}

export function queuePortfolioDelete(
  userId: string,
  id: string,
  seed?: Partial<SubscriberAccountDraft>,
): SubscriberOfflineState {
  const state = ensureState(userId, seed);
  const next = cloneState(state);

  if (isLocalId(id)) {
    next.pending = next.pending.filter(operation => !(operation.type === 'portfolio-add' && operation.tempId === id));
  } else {
    next.pending = next.pending.filter(operation => !(
      ((operation.type === 'portfolio-update' || operation.type === 'portfolio-delete') && operation.id === id)
    ));
    next.pending.push({ type: 'portfolio-delete', id });
  }

  next.portfolio = next.portfolio.filter(item => item.id !== id);
  clearSyncErrorMeta(next);
  return writeState(userId, next);
}

export async function flushSubscriberOfflineQueue(
  userId: string,
  apiFetch: ApiFetch,
  options?: FlushOptions,
): Promise<FlushResult> {
  const existing = pendingFlushes.get(userId);
  if (existing) {
    return existing;
  }

  const nextFlush = (async (): Promise<FlushResult> => {
    let state = ensureState(userId);
    let flushedCount = 0;

    if (!options?.force && shouldPauseAutoRetry(state)) {
      return {
        state,
        flushedCount,
        error: null,
      };
    }

    if (state.pending.length === 0) {
      return {
        state,
        flushedCount,
        error: null,
      };
    }

    state.meta.lastSyncAttemptAt = nowIso();
    state = writeState(userId, state);

    while (state.pending.length > 0) {
      const operation = state.pending[0];

      try {
        switch (operation.type) {
          case 'account-upsert': {
            await apiFetch('/api/account', {
              method: 'PUT',
              body: JSON.stringify(operation.payload),
            });
            state.pending = state.pending.slice(1);
            state.meta.lastSyncedAt = nowIso();
            state.meta.lastSyncErrorAt = null;
            state.meta.lastSyncErrorCategory = null;
            state.meta.lastSyncErrorMessage = null;
            state.meta.lastQueueClearedAt = null;
            state = writeState(userId, state);
            flushedCount += 1;
            break;
          }

          case 'watchlist-add': {
            const row = await apiFetch<Partial<SubscriberWatchlistItem>>('/api/watchlist', {
              method: 'POST',
              body: JSON.stringify({
                symbol: operation.payload.symbol,
                notify: operation.payload.notify,
                min_score: operation.payload.min_score,
              }),
            });
            const realId = String(row.id ?? operation.tempId);
              state.meta.lastSyncErrorAt = null;
              state.meta.lastSyncErrorCategory = null;
              state.meta.lastSyncErrorMessage = null;
              state.meta.lastQueueClearedAt = null;
            state.watchlist = sortWatchlist(state.watchlist.map(item => item.id === operation.tempId
              ? normalizeWatchlistItem({
                ...item,
                ...row,
                id: realId,
                pending: false,
              })
              : item));
            state.pending = rewritePendingIds(state.pending.slice(1), 'watchlist', operation.tempId, realId);
            state.meta.lastSyncedAt = nowIso();
            state = writeState(userId, state);
            flushedCount += 1;
            break;
          }

          case 'watchlist-update': {
            const current = state.watchlist.find(item => item.id === operation.id);
            if (!current) {
              state.pending = state.pending.slice(1);
              state.meta.lastSyncedAt = nowIso();
              state.meta.lastSyncErrorAt = null;
              state.meta.lastSyncErrorCategory = null;
              state.meta.lastSyncErrorMessage = null;
              state.meta.lastQueueClearedAt = null;
              state = writeState(userId, state);
              flushedCount += 1;
              break;
            }

            const row = await apiFetch<Partial<SubscriberWatchlistItem>>(`/api/watchlist/${encodeURIComponent(operation.id)}`, {
              method: 'PUT',
              body: JSON.stringify(operation.payload),
            });
            state.watchlist = sortWatchlist(state.watchlist.map(item => item.id === operation.id
              ? normalizeWatchlistItem({
                ...item,
                ...row,
                pending: false,
              })
              : item));
            state.pending = state.pending.slice(1);
              state.meta.lastSyncErrorAt = null;
              state.meta.lastSyncErrorCategory = null;
              state.meta.lastSyncErrorMessage = null;
              state.meta.lastQueueClearedAt = null;
            state.meta.lastSyncedAt = nowIso();
            state = writeState(userId, state);
            flushedCount += 1;
            break;
          }

          case 'watchlist-delete': {
            if (!isLocalId(operation.id)) {
              await apiFetch(`/api/watchlist/${encodeURIComponent(operation.id)}`, {
                method: 'DELETE',
              });
            }
            state.pending = state.pending.slice(1);
            state.meta.lastSyncedAt = nowIso();
            state.meta.lastSyncErrorAt = null;
            state.meta.lastSyncErrorCategory = null;
            state.meta.lastSyncErrorMessage = null;
            state.meta.lastQueueClearedAt = null;
            state = writeState(userId, state);
            flushedCount += 1;
            break;
          }

          case 'portfolio-add': {
            const row = await apiFetch<Partial<SubscriberPortfolioItem>>('/api/portfolio', {
              method: 'POST',
              body: JSON.stringify({
                symbol: operation.payload.symbol,
                shares: operation.payload.shares,
                avg_cost: operation.payload.avg_cost,
                target_profit: operation.payload.target_profit,
                stop_loss: operation.payload.stop_loss,
                notify: operation.payload.notify,
                notes: operation.payload.notes,
              }),
            });
            const realId = String(row.id ?? operation.tempId);
              state.meta.lastSyncErrorAt = null;
              state.meta.lastSyncErrorCategory = null;
              state.meta.lastSyncErrorMessage = null;
              state.meta.lastQueueClearedAt = null;
            state.portfolio = sortPortfolio(state.portfolio.map(item => item.id === operation.tempId
              ? normalizePortfolioItem({
                ...item,
                ...row,
                id: realId,
                pending: false,
              })
              : item));
            state.pending = rewritePendingIds(state.pending.slice(1), 'portfolio', operation.tempId, realId);
            state.meta.lastSyncedAt = nowIso();
            state = writeState(userId, state);
            flushedCount += 1;
            break;
          }

          case 'portfolio-update': {
            const current = state.portfolio.find(item => item.id === operation.id);
            if (!current) {
              state.pending = state.pending.slice(1);
              state.meta.lastSyncedAt = nowIso();
              state.meta.lastSyncErrorAt = null;
              state.meta.lastSyncErrorCategory = null;
              state.meta.lastSyncErrorMessage = null;
              state.meta.lastQueueClearedAt = null;
              state = writeState(userId, state);
              flushedCount += 1;
              break;
            }

            const row = await apiFetch<Partial<SubscriberPortfolioItem>>(`/api/portfolio/${encodeURIComponent(operation.id)}`, {
              method: 'PUT',
              body: JSON.stringify(operation.payload),
            });
            state.portfolio = sortPortfolio(state.portfolio.map(item => item.id === operation.id
              ? normalizePortfolioItem({
                ...item,
                ...row,
                pending: false,
              })
              : item));
            state.pending = state.pending.slice(1);
              state.meta.lastSyncErrorAt = null;
              state.meta.lastSyncErrorCategory = null;
              state.meta.lastSyncErrorMessage = null;
              state.meta.lastQueueClearedAt = null;
            state.meta.lastSyncedAt = nowIso();
            state = writeState(userId, state);
            flushedCount += 1;
            break;
          }

          case 'portfolio-delete': {
            if (!isLocalId(operation.id)) {
              await apiFetch(`/api/portfolio/${encodeURIComponent(operation.id)}`, {
                method: 'DELETE',
              });
            }
            state.pending = state.pending.slice(1);
            state.meta.lastSyncedAt = nowIso();
            state.meta.lastSyncErrorAt = null;
            state.meta.lastSyncErrorCategory = null;
            state.meta.lastSyncErrorMessage = null;
            state.meta.lastQueueClearedAt = null;
            state = writeState(userId, state);
            flushedCount += 1;
            break;
          }
        }
      } catch (error) {
        state.meta.lastSyncErrorAt = nowIso();
        state.meta.lastSyncErrorCategory = classifySubscriberSyncError(error);
        state.meta.lastSyncErrorMessage = normalizeSubscriberSyncErrorMessage(error);
        state = writeState(userId, state);
        return {
          state,
          flushedCount,
          error,
        };
      }
    }

    return {
      state,
      flushedCount,
      error: null,
    };
  })();

  pendingFlushes.set(userId, nextFlush);
  try {
    return await nextFlush;
  } finally {
    pendingFlushes.delete(userId);
  }
}