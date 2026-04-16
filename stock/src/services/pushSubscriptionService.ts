export interface PushSubscriptionSummary {
  id: string;
  device_id: string;
  endpoint: string;
  provider: 'webpush' | 'fcm' | 'apns';
  is_active: boolean;
  last_seen_at: string;
  created_at: string;
}

export interface PushDiagnostics {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  hasPublicKey: boolean;
  deviceId: string | null;
  reason: 'unsupported' | 'missing-public-key' | null;
}

export interface PushTestResponse {
  delivered: boolean;
  invalidatedCount: number;
  errors: string[];
}

type ApiFetch = <T>(path: string, options?: RequestInit) => Promise<T>;

const PUSH_DEVICE_ID_KEY = 'stock_push_device_id';

export function getWebPushPublicKey(): string {
  return (import.meta.env.VITE_WEB_PUSH_PUBLIC_KEY as string | undefined)?.trim() ?? '';
}

export function getPushDeviceId(): string | null {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;

  const existing = localStorage.getItem(PUSH_DEVICE_ID_KEY);
  if (existing) return existing;

  const nextId = globalThis.crypto?.randomUUID?.()
    ?? `push-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  localStorage.setItem(PUSH_DEVICE_ID_KEY, nextId);
  return nextId;
}

export function getPushDiagnostics(publicKey = getWebPushPublicKey()): PushDiagnostics {
  const supported = typeof window !== 'undefined'
    && window.isSecureContext
    && 'Notification' in window
    && 'serviceWorker' in navigator
    && 'PushManager' in window;

  return {
    supported,
    permission: supported ? Notification.permission : 'unsupported',
    hasPublicKey: publicKey.length > 0,
    deviceId: getPushDeviceId(),
    reason: !supported ? 'unsupported' : publicKey.length > 0 ? null : 'missing-public-key',
  };
}

function base64ToUint8Array(value: string): Uint8Array {
  const normalized = value.padEnd(value.length + ((4 - value.length % 4) % 4), '=')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = window.atob(normalized);
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}

async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;

  return navigator.serviceWorker.register('/push-sw.js');
}

function toRequestPayload(subscription: PushSubscription) {
  const json = subscription.toJSON();
  return {
    endpoint: json.endpoint ?? subscription.endpoint,
    public_key: json.keys?.p256dh ?? null,
    auth_key: json.keys?.auth ?? null,
  };
}

export async function listPushSubscriptions(apiFetch: ApiFetch): Promise<PushSubscriptionSummary[]> {
  return apiFetch<PushSubscriptionSummary[]>('/api/notifications/push-subscriptions');
}

export async function sendBrowserPushTest(options: {
  apiFetch: ApiFetch;
  deviceId?: string | null;
}): Promise<PushTestResponse> {
  const deviceId = options.deviceId ?? getPushDeviceId();
  if (!deviceId) {
    throw new Error('PUSH_DEVICE_ID_UNAVAILABLE');
  }

  return options.apiFetch<PushTestResponse>(
    `/api/notifications/push-subscriptions/${encodeURIComponent(deviceId)}/test`,
    { method: 'POST' },
  );
}

export async function registerBrowserPush(options: {
  apiFetch: ApiFetch;
  locale?: string;
  timezone?: string;
  publicKey?: string;
  forceResubscribe?: boolean;
}): Promise<PushSubscriptionSummary> {
  const publicKey = options.publicKey ?? getWebPushPublicKey();
  const diagnostics = getPushDiagnostics(publicKey);

  if (!diagnostics.supported) {
    throw new Error('PUSH_UNSUPPORTED');
  }
  if (!diagnostics.hasPublicKey) {
    throw new Error('PUSH_PUBLIC_KEY_MISSING');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('PUSH_PERMISSION_DENIED');
  }

  const registration = await getServiceWorkerRegistration();
  let subscription = await registration.pushManager.getSubscription();

  if (subscription && options.forceResubscribe) {
    await subscription.unsubscribe().catch(() => false);
    subscription = await registration.pushManager.getSubscription();

    if (subscription) {
      throw new Error('PUSH_RESUBSCRIBE_FAILED');
    }
  }

  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64ToUint8Array(publicKey) as BufferSource,
    });
  }

  const payload = toRequestPayload(subscription);
  const deviceId = getPushDeviceId();
  if (!deviceId) {
    throw new Error('PUSH_DEVICE_ID_UNAVAILABLE');
  }

  return options.apiFetch<PushSubscriptionSummary>('/api/notifications/push-subscriptions', {
    method: 'POST',
    body: JSON.stringify({
      device_id: deviceId,
      endpoint: payload.endpoint,
      provider: 'webpush',
      public_key: payload.public_key,
      auth_key: payload.auth_key,
      user_agent: navigator.userAgent,
      locale: options.locale,
      timezone: options.timezone,
    }),
  });
}

export async function disableBrowserPush(options: {
  apiFetch: ApiFetch;
  deviceId?: string | null;
}): Promise<void> {
  const deviceId = options.deviceId ?? getPushDeviceId();
  if (!deviceId) return;

  if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      await subscription.unsubscribe().catch(() => false);
    }
  }

  try {
    await options.apiFetch(`/api/notifications/push-subscriptions/${encodeURIComponent(deviceId)}`, {
      method: 'DELETE',
    });
  } catch (error) {
    if (error instanceof Error && /Push subscription not found/i.test(error.message)) {
      return;
    }
    throw error;
  }
}