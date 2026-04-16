export type SubscriberSyncErrorCategory = 'network' | 'auth' | 'validation' | 'server' | 'unknown';

export interface SubscriberSyncMeta {
  lastHydratedAt: string | null;
  lastSyncedAt: string | null;
  lastSyncAttemptAt: string | null;
  lastSyncErrorAt: string | null;
  lastSyncErrorMessage: string | null;
  lastSyncErrorCategory: SubscriberSyncErrorCategory | null;
  lastQueueClearedAt: string | null;
}

export function createDefaultSubscriberSyncMeta(): SubscriberSyncMeta {
  return {
    lastHydratedAt: null,
    lastSyncedAt: null,
    lastSyncAttemptAt: null,
    lastSyncErrorAt: null,
    lastSyncErrorMessage: null,
    lastSyncErrorCategory: null,
    lastQueueClearedAt: null,
  };
}

export function normalizeSubscriberSyncMeta(input?: Partial<SubscriberSyncMeta>): SubscriberSyncMeta {
  return {
    lastHydratedAt: input?.lastHydratedAt ?? null,
    lastSyncedAt: input?.lastSyncedAt ?? null,
    lastSyncAttemptAt: input?.lastSyncAttemptAt ?? null,
    lastSyncErrorAt: input?.lastSyncErrorAt ?? null,
    lastSyncErrorMessage: input?.lastSyncErrorMessage ?? null,
    lastSyncErrorCategory: input?.lastSyncErrorCategory ?? null,
    lastQueueClearedAt: input?.lastQueueClearedAt ?? null,
  };
}

export function normalizeSubscriberSyncErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  return '同步未完成，稍後可再試一次。';
}

export function classifySubscriberSyncError(error: unknown): SubscriberSyncErrorCategory {
  const message = normalizeSubscriberSyncErrorMessage(error).toLowerCase();
  const httpMatch = message.match(/\bhttp\s+(\d{3})\b/);

  if (message.includes('session_expired') || message.includes('session expired') || message.includes('unauthorized')) {
    return 'auth';
  }

  if (message.includes('failed to fetch')
    || message.includes('network')
    || message.includes('timeout')
    || message.includes('econnrefused')
    || message.includes('request_not_sent')
    || message.includes('offline')) {
    return 'network';
  }

  if (httpMatch) {
    const statusCode = Number(httpMatch[1]);
    if (statusCode === 401 || statusCode === 403) return 'auth';
    if (statusCode >= 500) return 'server';
    if (statusCode >= 400) return 'validation';
  }

  if (message.includes('limit reached')
    || message.includes('required')
    || message.includes('invalid')
    || message.includes('must')
    || message.includes('not found')
    || message.includes('尚未')
    || message.includes('請')
    || message.includes('不能')) {
    return 'validation';
  }

  return 'unknown';
}

export function formatSubscriberSyncErrorCategory(category: SubscriberSyncErrorCategory | null): string {
  switch (category) {
    case 'network':
      return '連線';
    case 'auth':
      return '登入';
    case 'validation':
      return '資料';
    case 'server':
      return '服務';
    default:
      return '同步';
  }
}