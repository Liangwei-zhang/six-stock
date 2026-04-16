import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('pushSubscriptionService', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();

    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      configurable: true,
    });

    vi.stubGlobal('Notification', {
      permission: 'default',
      requestPermission: vi.fn(async () => 'granted'),
    });

    vi.stubGlobal('PushManager', class PushManagerMock {});
  });

  it('creates and reuses a stable local device id', async () => {
    const { getPushDeviceId } = await import('../services/pushSubscriptionService');

    const first = getPushDeviceId();
    const second = getPushDeviceId();

    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });

  it('registers browser push and posts the current device subscription', async () => {
    const unsubscribe = vi.fn(async () => true);
    const subscribe = vi.fn(async () => ({
      endpoint: 'https://push.example.com/subscriptions/1',
      unsubscribe,
      toJSON: () => ({
        endpoint: 'https://push.example.com/subscriptions/1',
        keys: {
          p256dh: 'public-key',
          auth: 'auth-key',
        },
      }),
    }));

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => null),
        register: vi.fn(async () => ({
          pushManager: {
            getSubscription: vi.fn(async () => null),
            subscribe,
          },
        })),
      },
    });

    const recordedCalls: Array<[string, RequestInit | undefined]> = [];
    const apiFetchMock = vi.fn(async (path: string, options?: RequestInit) => {
      recordedCalls.push([path, options]);
      return {
      id: 'push-1',
      device_id: 'device-1',
      endpoint: 'https://push.example.com/subscriptions/1',
      provider: 'webpush',
      is_active: true,
      last_seen_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      };
    });
    const apiFetch = apiFetchMock as unknown as <T>(path: string, options?: RequestInit) => Promise<T>;

    const { registerBrowserPush, getPushDeviceId } = await import('../services/pushSubscriptionService');
    const deviceId = getPushDeviceId();

    await registerBrowserPush({
      apiFetch,
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
      publicKey: 'BEl6U29tZVB1YmxpY0tleQ',
    });

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(apiFetchMock).toHaveBeenCalledWith(
      '/api/notifications/push-subscriptions',
      expect.objectContaining({ method: 'POST' }),
    );

    const init = recordedCalls[0]?.[1];
    expect(JSON.parse(String(init?.body))).toEqual(expect.objectContaining({
      device_id: deviceId,
      provider: 'webpush',
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
      endpoint: 'https://push.example.com/subscriptions/1',
      public_key: 'public-key',
      auth_key: 'auth-key',
    }));
  });

  it('forces a new browser subscription when the current device binding is missing', async () => {
    const staleUnsubscribe = vi.fn(async () => true);
    const staleSubscription = {
      endpoint: 'https://push.example.com/subscriptions/stale',
      unsubscribe: staleUnsubscribe,
      toJSON: () => ({
        endpoint: 'https://push.example.com/subscriptions/stale',
        keys: {
          p256dh: 'stale-public-key',
          auth: 'stale-auth-key',
        },
      }),
    };
    const freshSubscription = {
      endpoint: 'https://push.example.com/subscriptions/fresh',
      unsubscribe: vi.fn(async () => true),
      toJSON: () => ({
        endpoint: 'https://push.example.com/subscriptions/fresh',
        keys: {
          p256dh: 'fresh-public-key',
          auth: 'fresh-auth-key',
        },
      }),
    };

    const getSubscription = vi.fn()
      .mockResolvedValueOnce(staleSubscription)
      .mockResolvedValueOnce(null);
    const subscribe = vi.fn(async () => freshSubscription);

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => ({
          pushManager: {
            getSubscription,
            subscribe,
          },
        })),
      },
    });

    const recordedCalls: Array<[string, RequestInit | undefined]> = [];
    const apiFetchMock = vi.fn(async (path: string, options?: RequestInit) => {
      recordedCalls.push([path, options]);
      return {
        id: 'push-2',
        device_id: 'device-1',
        endpoint: 'https://push.example.com/subscriptions/fresh',
        provider: 'webpush',
        is_active: true,
        last_seen_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      };
    });
    const apiFetch = apiFetchMock as unknown as <T>(path: string, options?: RequestInit) => Promise<T>;

    const { registerBrowserPush } = await import('../services/pushSubscriptionService');

    await registerBrowserPush({
      apiFetch,
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
      publicKey: 'BEl6U29tZVB1YmxpY0tleQ',
      forceResubscribe: true,
    });

    expect(staleUnsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);

    const init = recordedCalls[0]?.[1];
    expect(JSON.parse(String(init?.body))).toEqual(expect.objectContaining({
      endpoint: 'https://push.example.com/subscriptions/fresh',
      public_key: 'fresh-public-key',
      auth_key: 'fresh-auth-key',
    }));
  });

  it('disables browser push by unsubscribing locally and deleting the server record', async () => {
    const unsubscribe = vi.fn(async () => true);

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => ({
          pushManager: {
            getSubscription: vi.fn(async () => ({
              unsubscribe,
            })),
          },
        })),
      },
    });

    const recordedCalls: Array<[string, RequestInit | undefined]> = [];
    const apiFetchMock = vi.fn(async (path: string, options?: RequestInit) => {
      recordedCalls.push([path, options]);
      return { message: 'ok' };
    });
    const apiFetch = apiFetchMock as unknown as <T>(path: string, options?: RequestInit) => Promise<T>;
    const { disableBrowserPush, getPushDeviceId } = await import('../services/pushSubscriptionService');
    const deviceId = getPushDeviceId();

    await disableBrowserPush({ apiFetch, deviceId });

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(recordedCalls[0]).toEqual([
      `/api/notifications/push-subscriptions/${encodeURIComponent(String(deviceId))}`,
      { method: 'DELETE' },
    ]);
  });

  it('requests a test push for the current device', async () => {
    const recordedCalls: Array<[string, RequestInit | undefined]> = [];
    const apiFetchMock = vi.fn(async (path: string, options?: RequestInit) => {
      recordedCalls.push([path, options]);
      return {
        delivered: true,
        invalidatedCount: 0,
        errors: [],
      };
    });
    const apiFetch = apiFetchMock as unknown as <T>(path: string, options?: RequestInit) => Promise<T>;

    const { getPushDeviceId, sendBrowserPushTest } = await import('../services/pushSubscriptionService');
    const deviceId = getPushDeviceId();

    await sendBrowserPushTest({ apiFetch, deviceId });

    expect(recordedCalls[0]).toEqual([
      `/api/notifications/push-subscriptions/${encodeURIComponent(String(deviceId))}/test`,
      { method: 'POST' },
    ]);
  });
});