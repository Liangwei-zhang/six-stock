import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadPushDeliveryService() {
  vi.resetModules();

  const sendNotification = vi.fn(async () => undefined);
  const setVapidDetails = vi.fn();

  vi.doMock('web-push', () => ({
    default: {
      sendNotification,
      setVapidDetails,
    },
  }));

  vi.doMock('../core/config.js', () => ({
    config: {
      WEB_PUSH_PUBLIC_KEY: 'public-key',
      WEB_PUSH_PRIVATE_KEY: 'private-key',
      WEB_PUSH_SUBJECT: 'mailto:noreply@example.com',
    },
  }));

  const mod = await import('../services/pushDeliveryService.js');
  return { ...mod, sendNotification, setVapidDetails };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('web-push');
  vi.doUnmock('../core/config.js');
});

describe('pushDeliveryService', () => {
  it('delivers current webpush subscriptions through the web-push transport', async () => {
    const { deliverPush, sendNotification, setVapidDetails } = await loadPushDeliveryService();

    const result = await deliverPush(
      [
        {
          id: 'push-1',
          provider: 'webpush',
          endpoint: 'https://push.example.com/subscriptions/1',
          public_key: 'p256dh-key',
          auth_key: 'auth-key',
        },
      ],
      {
        title: 'Buy signal: NVDA',
        body: 'NVDA scored 91/100.',
        url: '/app/notifications?notification=notif-1',
        tag: 'notification-notif-1',
      },
    );

    expect(setVapidDetails).toHaveBeenCalledTimes(1);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(result.deliveredCount).toBe(1);
    expect(result.errors).toEqual([]);
  });

  it('keeps future providers behind a stable extension point without breaking the current flow', async () => {
    const { deliverPush, sendNotification } = await loadPushDeliveryService();

    const result = await deliverPush(
      [
        {
          id: 'push-2',
          provider: 'fcm',
          endpoint: 'fcm-device-token',
          public_key: null,
          auth_key: null,
          extra: { platform: 'android' },
        },
        {
          id: 'push-3',
          provider: 'apns',
          endpoint: 'apns-device-token',
          public_key: null,
          auth_key: null,
          extra: { environment: 'sandbox' },
        },
      ],
      {
        title: 'System reminder',
        body: 'Please open the notification center.',
        url: '/app/notifications',
      },
    );

    expect(sendNotification).not.toHaveBeenCalled();
    expect(result.deliveredCount).toBe(0);
    expect(result.errors).toEqual([
      'push-provider-not-implemented:fcm',
      'push-provider-not-implemented:apns',
    ]);
  });
});