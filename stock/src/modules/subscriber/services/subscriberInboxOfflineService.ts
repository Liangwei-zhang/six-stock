type ApiFetch = <T>(path: string, options?: RequestInit) => Promise<T>;

import {
  classifySubscriberSyncError,
  createDefaultSubscriberSyncMeta,
  normalizeSubscriberSyncErrorMessage,
  normalizeSubscriberSyncMeta,
  type SubscriberSyncMeta,
} from './subscriberSyncGovernance';

const STORAGE_KEY_PREFIX = 'subscriber_inbox_offline_v1:';
export const SUBSCRIBER_INBOX_STATE_EVENT = 'subscriber-inbox-state';

const pendingFlushes = new Map<string, Promise<FlushResult>>();

export interface SubscriberInboxNotification {
  id: string;
  trade_id: string | null;
  type: string;
  title: string;
  body: string | null;
  is_read: boolean;
  created_at: string;
  ack_required: boolean;
  acknowledged_at: string | null;
  pending?: boolean;
}

export type SubscriberTradeQueuedStatus = 'confirmed' | 'adjusted' | 'ignored';

export interface SubscriberCachedTrade {
  id: string;
  symbol: string;
  action: string;
  suggested_shares: number;
  suggested_price: number;
  suggested_amount: number;
  status: string;
  expiresAt: string | null;
  isExpired: boolean;
  pending_action: SubscriberTradeQueuedStatus | null;
  pending?: boolean;
  actual_shares: number | null;
  actual_price: number | null;
  actual_amount: number | null;
}

type PendingOperation =
  | { type: 'notification-read'; id: string }
  | { type: 'notification-read-all' }
  | { type: 'notification-ack'; id: string; acknowledged_at: string }
  | { type: 'trade-confirm'; tradeId: string }
  | { type: 'trade-ignore'; tradeId: string }
  | { type: 'trade-adjust'; tradeId: string; actual_shares: number; actual_price: number; actual_amount: number };

export interface SubscriberInboxOfflineState {
  version: 1;
  notifications: SubscriberInboxNotification[];
  trades: Record<string, SubscriberCachedTrade>;
  pending: PendingOperation[];
  meta: SubscriberSyncMeta;
}

interface FlushResult {
  state: SubscriberInboxOfflineState;
  flushedCount: number;
  error: unknown | null;
}

interface SubscriberInboxStateEventDetail {
  userId: string;
  pendingCount: number;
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

function normalizeNotification(input: Partial<SubscriberInboxNotification>): SubscriberInboxNotification {
  return {
    id: String(input.id ?? ''),
    trade_id: input.trade_id == null ? null : String(input.trade_id),
    type: String(input.type ?? 'system'),
    title: String(input.title ?? ''),
    body: input.body == null ? null : String(input.body),
    is_read: Boolean(input.is_read ?? false),
    created_at: String(input.created_at ?? nowIso()),
    ack_required: Boolean(input.ack_required ?? false),
    acknowledged_at: input.acknowledged_at == null ? null : String(input.acknowledged_at),
    pending: Boolean(input.pending ?? false),
  };
}

function normalizeTrade(input: Partial<SubscriberCachedTrade>): SubscriberCachedTrade {
  return {
    id: String(input.id ?? ''),
    symbol: String(input.symbol ?? '').toUpperCase(),
    action: String(input.action ?? ''),
    suggested_shares: Number(input.suggested_shares ?? 0),
    suggested_price: Number(input.suggested_price ?? 0),
    suggested_amount: Number(input.suggested_amount ?? 0),
    status: String(input.status ?? 'pending'),
    expiresAt: input.expiresAt == null ? null : String(input.expiresAt),
    isExpired: Boolean(input.isExpired ?? false),
    pending_action: input.pending_action ?? null,
    pending: Boolean(input.pending ?? false),
    actual_shares: input.actual_shares == null ? null : Number(input.actual_shares),
    actual_price: input.actual_price == null ? null : Number(input.actual_price),
    actual_amount: input.actual_amount == null ? null : Number(input.actual_amount),
  };
}

function sortNotifications(items: SubscriberInboxNotification[]): SubscriberInboxNotification[] {
  return [...items].sort((left, right) => +new Date(right.created_at) - +new Date(left.created_at));
}

function createDefaultState(): SubscriberInboxOfflineState {
  return {
    version: 1,
    notifications: [],
    trades: {},
    pending: [],
    meta: createDefaultSubscriberSyncMeta(),
  };
}

function cloneState(state: SubscriberInboxOfflineState): SubscriberInboxOfflineState {
  return {
    ...state,
    notifications: state.notifications.map(item => ({ ...item })),
    trades: Object.fromEntries(Object.entries(state.trades).map(([key, value]) => [key, { ...value }])),
    pending: state.pending.map(item => JSON.parse(JSON.stringify(item)) as PendingOperation),
    meta: { ...state.meta },
  };
}

function emitStateChanged(userId: string, state: SubscriberInboxOfflineState): void {
  if (typeof window === 'undefined') return;

  window.dispatchEvent(new CustomEvent<SubscriberInboxStateEventDetail>(SUBSCRIBER_INBOX_STATE_EVENT, {
    detail: {
      userId,
      pendingCount: state.pending.length,
    },
  }));
}

function isNotificationPending(id: string, pending: PendingOperation[]): boolean {
  return pending.some(operation => operation.type === 'notification-read-all'
    || ((operation.type === 'notification-read' || operation.type === 'notification-ack') && operation.id === id));
}

function hasSpecificNotificationPending(id: string, pending: PendingOperation[]): boolean {
  return pending.some(operation => (
    (operation.type === 'notification-read' || operation.type === 'notification-ack')
    && operation.id === id
  ));
}

function getTradePendingAction(tradeId: string, pending: PendingOperation[]): SubscriberTradeQueuedStatus | null {
  const operation = pending.find(item => {
    if (item.type === 'trade-confirm' || item.type === 'trade-ignore' || item.type === 'trade-adjust') {
      return item.tradeId === tradeId;
    }
    return false;
  });

  if (!operation) return null;
  if (operation.type === 'trade-confirm') return 'confirmed';
  if (operation.type === 'trade-ignore') return 'ignored';
  return 'adjusted';
}

function applyNotificationOverlay(
  notification: SubscriberInboxNotification,
  existing: SubscriberInboxNotification | undefined,
  pending: PendingOperation[],
): SubscriberInboxNotification {
  const ackOperation = pending.find(operation => operation.type === 'notification-ack' && operation.id === notification.id);
  const hasReadOverlay = pending.some(operation => operation.type === 'notification-read-all'
    || (operation.type === 'notification-read' && operation.id === notification.id));

  return normalizeNotification({
    ...notification,
    is_read: notification.is_read || existing?.is_read || Boolean(ackOperation) || hasReadOverlay,
    acknowledged_at: ackOperation && ackOperation.type === 'notification-ack'
      ? existing?.acknowledged_at ?? ackOperation.acknowledged_at
      : existing?.acknowledged_at ?? notification.acknowledged_at,
  });
}

function refreshPendingFlags(state: SubscriberInboxOfflineState): SubscriberInboxOfflineState {
  return {
    ...state,
    notifications: sortNotifications(state.notifications.map(item => ({
      ...item,
      pending: isNotificationPending(item.id, state.pending),
    }))),
    trades: Object.fromEntries(Object.entries(state.trades).map(([tradeId, trade]) => {
      const pendingAction = getTradePendingAction(tradeId, state.pending);
      return [tradeId, {
        ...trade,
        pending_action: pendingAction,
        pending: pendingAction !== null,
      }];
    })),
  };
}

function writeState(userId: string, state: SubscriberInboxOfflineState): SubscriberInboxOfflineState {
  const next = refreshPendingFlags(state);
  if (hasStorage()) {
    localStorage.setItem(storageKey(userId), JSON.stringify(next));
  }
  emitStateChanged(userId, next);
  return next;
}

function readStoredState(userId: string): SubscriberInboxOfflineState | null {
  if (!hasStorage()) return null;

  const raw = localStorage.getItem(storageKey(userId));
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<SubscriberInboxOfflineState>;
    return refreshPendingFlags({
      version: 1,
      notifications: Array.isArray(parsed.notifications)
        ? sortNotifications(parsed.notifications.map(item => normalizeNotification(item)))
        : [],
      trades: parsed.trades && typeof parsed.trades === 'object'
        ? Object.fromEntries(Object.entries(parsed.trades).map(([key, value]) => [key, normalizeTrade(value as Partial<SubscriberCachedTrade>)]))
        : {},
      pending: Array.isArray(parsed.pending) ? parsed.pending as PendingOperation[] : [],
      meta: normalizeSubscriberSyncMeta(parsed.meta),
    });
  } catch {
    return null;
  }
}

function ensureState(userId: string): SubscriberInboxOfflineState {
  return readStoredState(userId) ?? writeState(userId, createDefaultState());
}

function replaceTradeOperation(pending: PendingOperation[], nextOperation: PendingOperation): PendingOperation[] {
  if (nextOperation.type !== 'trade-confirm' && nextOperation.type !== 'trade-ignore' && nextOperation.type !== 'trade-adjust') {
    return pending;
  }

  return [
    ...pending.filter(operation => !(
      (operation.type === 'trade-confirm' || operation.type === 'trade-ignore' || operation.type === 'trade-adjust')
      && operation.tradeId === nextOperation.tradeId
    )),
    nextOperation,
  ];
}

export function ensureSubscriberInboxState(userId: string): SubscriberInboxOfflineState {
  return ensureState(userId);
}

export function loadSubscriberInboxState(userId: string): SubscriberInboxOfflineState | null {
  return readStoredState(userId);
}

export function getSubscriberInboxPendingCounts(userId: string): { total: number; notifications: number; trades: number } {
  const pending = ensureState(userId).pending;
  const notifications = pending.filter(item => item.type.startsWith('notification-')).length;
  const trades = pending.filter(item => item.type.startsWith('trade-')).length;
  return {
    total: pending.length,
    notifications,
    trades,
  };
}

export function mergeSubscriberNotificationSnapshot(
  userId: string,
  notifications: Array<Partial<SubscriberInboxNotification>>,
): SubscriberInboxOfflineState {
  const state = ensureState(userId);
  const next = cloneState(state);
  const existingById = new Map(next.notifications.map(item => [item.id, item]));
  const merged = notifications.map(item => {
    const normalized = normalizeNotification(item);
    return applyNotificationOverlay(normalized, existingById.get(normalized.id), next.pending);
  });
  const mergedIds = new Set(merged.map(item => item.id));
  const pendingLocals = next.notifications
    .filter(item => !mergedIds.has(item.id) && hasSpecificNotificationPending(item.id, next.pending))
    .map(item => applyNotificationOverlay(item, item, next.pending));
  next.notifications = sortNotifications([...merged, ...pendingLocals]);
  next.meta.lastHydratedAt = nowIso();
  next.meta.lastQueueClearedAt = null;
  return writeState(userId, next);
}

export function cacheSubscriberTradeSnapshot(
  userId: string,
  trade: Partial<SubscriberCachedTrade>,
  options?: { source?: 'local' | 'remote' },
): SubscriberInboxOfflineState {
  const state = ensureState(userId);
  const next = cloneState(state);
  const normalized = normalizeTrade(trade);
  if (normalized.id) {
    const previous = next.trades[normalized.id];
    const pendingAction = getTradePendingAction(normalized.id, next.pending) ?? previous?.pending_action ?? null;
    next.trades[normalized.id] = normalizeTrade({
      ...previous,
      ...normalized,
      status: pendingAction ? (previous?.status ?? normalized.status) : normalized.status,
      actual_shares: normalized.actual_shares ?? previous?.actual_shares ?? null,
      actual_price: normalized.actual_price ?? previous?.actual_price ?? null,
      actual_amount: normalized.actual_amount ?? previous?.actual_amount ?? null,
    });
  }
  next.meta.lastHydratedAt = nowIso();
  if (options?.source === 'remote') {
    next.meta.lastQueueClearedAt = null;
  }
  return writeState(userId, next);
}

export function clearSubscriberInboxQueue(userId: string): SubscriberInboxOfflineState {
  const state = ensureState(userId);
  const next = cloneState(state);

  next.pending = [];
  next.meta.lastQueueClearedAt = nowIso();
  next.meta.lastSyncErrorAt = null;
  next.meta.lastSyncErrorCategory = null;
  next.meta.lastSyncErrorMessage = null;

  return writeState(userId, next);
}

export function getCachedSubscriberTrade(userId: string, tradeId: string): SubscriberCachedTrade | null {
  const trade = ensureState(userId).trades[tradeId];
  return trade ? { ...trade } : null;
}

export function queueNotificationRead(userId: string, id: string): SubscriberInboxOfflineState {
  const state = ensureState(userId);
  const next = cloneState(state);
  const target = next.notifications.find(item => item.id === id);
  const alreadyHandled = next.pending.some(operation => operation.type === 'notification-read-all' || (operation.type === 'notification-ack' && operation.id === id));
  const shouldQueue = !target?.is_read && !alreadyHandled;

  next.notifications = next.notifications.map(item => item.id === id ? { ...item, is_read: true } : item);
  if (shouldQueue) {
    next.pending = [
      ...next.pending.filter(operation => !(operation.type === 'notification-read' && operation.id === id)),
      { type: 'notification-read', id },
    ];
  }
  return writeState(userId, next);
}

export function queueNotificationReadAll(userId: string): SubscriberInboxOfflineState {
  const state = ensureState(userId);
  const next = cloneState(state);
  next.notifications = next.notifications.map(item => ({ ...item, is_read: true }));
  next.pending = [
    ...next.pending.filter(operation => !(
      operation.type === 'notification-read'
      || operation.type === 'notification-read-all'
    )),
    { type: 'notification-read-all' },
  ];
  return writeState(userId, next);
}

export function queueNotificationAck(userId: string, id: string): SubscriberInboxOfflineState {
  const state = ensureState(userId);
  const next = cloneState(state);
  const acknowledgedAt = nowIso();
  next.notifications = next.notifications.map(item => item.id === id
    ? {
      ...item,
      is_read: true,
      acknowledged_at: item.acknowledged_at ?? acknowledgedAt,
    }
    : item);
  next.pending = [
    ...next.pending.filter(operation => !(
      (operation.type === 'notification-read' || operation.type === 'notification-ack')
      && operation.id === id
    )),
    { type: 'notification-ack', id, acknowledged_at: acknowledgedAt },
  ];
  return writeState(userId, next);
}

export function queueTradeConfirm(userId: string, trade: Partial<SubscriberCachedTrade>): SubscriberInboxOfflineState {
  let next = cacheSubscriberTradeSnapshot(userId, trade);
  const state = cloneState(next);
  state.pending = replaceTradeOperation(state.pending, { type: 'trade-confirm', tradeId: String(trade.id ?? '') });
  next = writeState(userId, state);
  return next;
}

export function queueTradeIgnore(userId: string, trade: Partial<SubscriberCachedTrade>): SubscriberInboxOfflineState {
  let next = cacheSubscriberTradeSnapshot(userId, trade);
  const state = cloneState(next);
  state.pending = replaceTradeOperation(state.pending, { type: 'trade-ignore', tradeId: String(trade.id ?? '') });
  next = writeState(userId, state);
  return next;
}

export function queueTradeAdjust(
  userId: string,
  trade: Partial<SubscriberCachedTrade>,
  values: { actual_shares: number; actual_price: number },
): SubscriberInboxOfflineState {
  let next = cacheSubscriberTradeSnapshot(userId, trade);
  const state = cloneState(next);
  const tradeId = String(trade.id ?? '');
  const actualAmount = parseFloat((Number(values.actual_shares) * Number(values.actual_price)).toFixed(2));
  if (tradeId && state.trades[tradeId]) {
    state.trades[tradeId] = normalizeTrade({
      ...state.trades[tradeId],
      actual_shares: Number(values.actual_shares),
      actual_price: Number(values.actual_price),
      actual_amount: actualAmount,
    });
  }
  state.pending = replaceTradeOperation(state.pending, {
    type: 'trade-adjust',
    tradeId,
    actual_shares: Number(values.actual_shares),
    actual_price: Number(values.actual_price),
    actual_amount: actualAmount,
  });
  next = writeState(userId, state);
  return next;
}

export async function flushSubscriberInboxQueue(userId: string, apiFetch: ApiFetch): Promise<FlushResult> {
  const existing = pendingFlushes.get(userId);
  if (existing) {
    return existing;
  }

  const nextFlush = (async (): Promise<FlushResult> => {
    let state = ensureState(userId);
    let flushedCount = 0;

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
          case 'notification-read': {
            await apiFetch(`/api/notifications/${encodeURIComponent(operation.id)}/read`, { method: 'PUT' });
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

          case 'notification-read-all': {
            await apiFetch('/api/notifications/read-all', { method: 'PUT' });
            state.notifications = state.notifications.map(item => ({ ...item, is_read: true }));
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

          case 'notification-ack': {
            const response = await apiFetch<{ acknowledged_at?: string }>(`/api/notifications/${encodeURIComponent(operation.id)}/ack`, { method: 'PUT' });
            state.notifications = state.notifications.map(item => item.id === operation.id
              ? {
                ...item,
                is_read: true,
                acknowledged_at: response.acknowledged_at ?? operation.acknowledged_at,
              }
              : item);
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

          case 'trade-confirm': {
            await apiFetch(`/api/trade/${encodeURIComponent(operation.tradeId)}/app-confirm`, { method: 'POST' });
            if (state.trades[operation.tradeId]) {
              state.trades[operation.tradeId] = normalizeTrade({
                ...state.trades[operation.tradeId],
                status: 'confirmed',
                pending_action: null,
                pending: false,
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

          case 'trade-ignore': {
            await apiFetch(`/api/trade/${encodeURIComponent(operation.tradeId)}/app-ignore`, { method: 'POST' });
            if (state.trades[operation.tradeId]) {
              state.trades[operation.tradeId] = normalizeTrade({
                ...state.trades[operation.tradeId],
                status: 'ignored',
                pending_action: null,
                pending: false,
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

          case 'trade-adjust': {
            const response = await apiFetch<{ actual_amount?: number }>(`/api/trade/${encodeURIComponent(operation.tradeId)}/app-adjust`, {
              method: 'POST',
              body: JSON.stringify({
                actual_shares: operation.actual_shares,
                actual_price: operation.actual_price,
              }),
            });
            if (state.trades[operation.tradeId]) {
              state.trades[operation.tradeId] = normalizeTrade({
                ...state.trades[operation.tradeId],
                status: 'adjusted',
                pending_action: null,
                pending: false,
                actual_shares: operation.actual_shares,
                actual_price: operation.actual_price,
                actual_amount: response.actual_amount ?? operation.actual_amount,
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