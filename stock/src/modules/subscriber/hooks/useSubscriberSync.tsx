import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useApi, useAuth } from '../../../hooks/useAuth';
import {
  SUBSCRIBER_OFFLINE_STATE_EVENT,
  clearSubscriberOfflineQueue,
  flushSubscriberOfflineQueue,
  loadSubscriberOfflineState,
} from '../services/subscriberOfflineService';
import {
  SUBSCRIBER_INBOX_STATE_EVENT,
  clearSubscriberInboxQueue,
  flushSubscriberInboxQueue,
  loadSubscriberInboxState,
} from '../services/subscriberInboxOfflineService';
import {
  type SubscriberSyncErrorCategory,
} from '../services/subscriberSyncGovernance';

interface SubscriberSyncContextValue {
  pendingTotal: number;
  pendingDrafts: number;
  pendingInbox: number;
  isSyncing: boolean;
  lastError: string | null;
  lastErrorCategory: SubscriberSyncErrorCategory | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastQueueClearedAt: string | null;
  needsRefreshAfterQueueClear: boolean;
  retrySync: () => Promise<void>;
  clearPendingQueues: () => void;
}

const SubscriberSyncContext = createContext<SubscriberSyncContextValue>({
  pendingTotal: 0,
  pendingDrafts: 0,
  pendingInbox: 0,
  isSyncing: false,
  lastError: null,
  lastErrorCategory: null,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastQueueClearedAt: null,
  needsRefreshAfterQueueClear: false,
  retrySync: async () => undefined,
  clearPendingQueues: () => undefined,
});

function pickLatestTimestamp(values: Array<string | null | undefined>): string | null {
  return values.reduce<string | null>((latest, value) => {
    if (!value) return latest;
    if (!latest) return value;
    return +new Date(value) > +new Date(latest) ? value : latest;
  }, null);
}

function readSnapshot(userId: string): Omit<SubscriberSyncContextValue, 'retrySync' | 'clearPendingQueues' | 'isSyncing'> {
  const draftState = loadSubscriberOfflineState(userId);
  const inboxState = loadSubscriberInboxState(userId);
  const pendingDrafts = draftState?.pending.length ?? 0;
  const pendingInbox = inboxState?.pending.length ?? 0;
  const metas = [draftState?.meta, inboxState?.meta].filter(Boolean);
  const latestErrorMeta = metas.reduce<{ at: string | null; message: string | null; category: SubscriberSyncErrorCategory | null }>(
    (latest, meta) => {
      if (!meta?.lastSyncErrorAt) {
        return latest;
      }
      if (!latest.at || +new Date(meta.lastSyncErrorAt) > +new Date(latest.at)) {
        return {
          at: meta.lastSyncErrorAt,
          message: meta.lastSyncErrorMessage,
          category: meta.lastSyncErrorCategory,
        };
      }
      return latest;
    },
    { at: null, message: null, category: null },
  );
  const lastSuccessAt = pickLatestTimestamp(metas.map(meta => meta?.lastSyncedAt));
  const lastQueueClearedAt = pickLatestTimestamp(metas.map(meta => meta?.lastQueueClearedAt));

  return {
    pendingDrafts,
    pendingInbox,
    pendingTotal: pendingDrafts + pendingInbox,
    lastError: pendingDrafts + pendingInbox === 0 ? null : latestErrorMeta.message,
    lastErrorCategory: pendingDrafts + pendingInbox === 0 ? null : latestErrorMeta.category,
    lastAttemptAt: pickLatestTimestamp(metas.map(meta => meta?.lastSyncAttemptAt)),
    lastSuccessAt,
    lastQueueClearedAt,
    needsRefreshAfterQueueClear: Boolean(lastQueueClearedAt && (!lastSuccessAt || +new Date(lastQueueClearedAt) > +new Date(lastSuccessAt))),
  };
}

export function SubscriberSyncProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const apiFetch = useApi();
  const latestUserIdRef = useRef<string | null>(user?.id ?? null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const [status, setStatus] = useState<SubscriberSyncContextValue>({
    pendingTotal: 0,
    pendingDrafts: 0,
    pendingInbox: 0,
    isSyncing: false,
    lastError: null,
    lastErrorCategory: null,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastQueueClearedAt: null,
    needsRefreshAfterQueueClear: false,
    retrySync: async () => undefined,
    clearPendingQueues: () => undefined,
  });

  latestUserIdRef.current = user?.id ?? null;

  const refreshSnapshot = useCallback(() => {
    if (!user?.id) {
      setStatus(prev => ({
        ...prev,
        pendingTotal: 0,
        pendingDrafts: 0,
        pendingInbox: 0,
        lastError: null,
        lastErrorCategory: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastQueueClearedAt: null,
        needsRefreshAfterQueueClear: false,
      }));
      return;
    }

    const snapshot = readSnapshot(user.id);
    setStatus(prev => ({
      ...prev,
      ...snapshot,
    }));
  }, [user?.id]);

  const clearPendingQueues = useCallback(() => {
    if (!user?.id) {
      return;
    }

    clearSubscriberOfflineQueue(user.id);
    clearSubscriberInboxQueue(user.id);
    const snapshot = readSnapshot(user.id);
    setStatus(prev => ({
      ...prev,
      ...snapshot,
      isSyncing: false,
    }));
  }, [user?.id]);

  const retrySync = useCallback(async () => {
    if (!user?.id) {
      setStatus(prev => ({
        ...prev,
        pendingTotal: 0,
        pendingDrafts: 0,
        pendingInbox: 0,
        isSyncing: false,
        lastError: null,
        lastErrorCategory: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastQueueClearedAt: null,
        needsRefreshAfterQueueClear: false,
      }));
      return;
    }

    if (inFlightRef.current) {
      return inFlightRef.current;
    }

    const activeUserId = user.id;
    setStatus(prev => ({ ...prev, isSyncing: true }));

    const nextSync = (async () => {
      const [draftResult, inboxResult] = await Promise.all([
        flushSubscriberOfflineQueue(activeUserId, apiFetch, { force: true }),
        flushSubscriberInboxQueue(activeUserId, apiFetch),
      ]);

      if (latestUserIdRef.current !== activeUserId) {
        return;
      }

      const snapshot = readSnapshot(activeUserId);

      setStatus(prev => ({
        ...prev,
        ...snapshot,
        isSyncing: false,
      }));
    })().finally(() => {
      if (inFlightRef.current === nextSync) {
        inFlightRef.current = null;
      }
    });

    inFlightRef.current = nextSync;
    return nextSync;
  }, [apiFetch, user?.id]);

  useEffect(() => {
    refreshSnapshot();
  }, [refreshSnapshot]);

  useEffect(() => {
    if (!user?.id) return undefined;

    const handleStateChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ userId?: string }>).detail;
      if (detail?.userId && detail.userId !== user.id) {
        return;
      }
      refreshSnapshot();
    };

    window.addEventListener(SUBSCRIBER_OFFLINE_STATE_EVENT, handleStateChanged as EventListener);
    window.addEventListener(SUBSCRIBER_INBOX_STATE_EVENT, handleStateChanged as EventListener);

    return () => {
      window.removeEventListener(SUBSCRIBER_OFFLINE_STATE_EVENT, handleStateChanged as EventListener);
      window.removeEventListener(SUBSCRIBER_INBOX_STATE_EVENT, handleStateChanged as EventListener);
    };
  }, [refreshSnapshot, user?.id]);

  return (
    <SubscriberSyncContext.Provider value={{ ...status, retrySync, clearPendingQueues }}>
      {children}
    </SubscriberSyncContext.Provider>
  );
}

export function useSubscriberSync(): SubscriberSyncContextValue {
  return useContext(SubscriberSyncContext);
}