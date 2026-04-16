import webpush from 'web-push';
import { config } from '../core/config.js';

export type PushProvider = 'webpush' | 'fcm' | 'apns';

export interface PushSubscriptionTarget {
  id: string;
  provider: PushProvider;
  endpoint: string;
  public_key: string | null;
  auth_key: string | null;
  extra?: Record<string, unknown> | null;
}

export interface PushDeliveryPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export interface PushDeliveryResult {
  deliveredCount: number;
  invalidSubscriptionIds: string[];
  errors: string[];
}

function emptyPushDeliveryResult(): PushDeliveryResult {
  return {
    deliveredCount: 0,
    invalidSubscriptionIds: [],
    errors: [],
  };
}

function mergePushDeliveryResults(
  left: PushDeliveryResult,
  right: PushDeliveryResult,
): PushDeliveryResult {
  return {
    deliveredCount: left.deliveredCount + right.deliveredCount,
    invalidSubscriptionIds: [...left.invalidSubscriptionIds, ...right.invalidSubscriptionIds],
    errors: [...left.errors, ...right.errors],
  };
}

function notImplementedProviderResult(provider: Exclude<PushProvider, 'webpush'>): PushDeliveryResult {
  return {
    deliveredCount: 0,
    invalidSubscriptionIds: [],
    errors: [`push-provider-not-implemented:${provider}`],
  };
}

let vapidConfigured = false;

export function isWebPushConfigured(): boolean {
  return Boolean(config.WEB_PUSH_PUBLIC_KEY && config.WEB_PUSH_PRIVATE_KEY && config.WEB_PUSH_SUBJECT);
}

function ensureVapidConfigured(): void {
  if (vapidConfigured || !isWebPushConfigured()) return;

  webpush.setVapidDetails(
    config.WEB_PUSH_SUBJECT,
    config.WEB_PUSH_PUBLIC_KEY!,
    config.WEB_PUSH_PRIVATE_KEY!,
  );
  vapidConfigured = true;
}

export async function deliverWebPush(
  subscriptions: PushSubscriptionTarget[],
  payload: PushDeliveryPayload,
): Promise<PushDeliveryResult> {
  if (subscriptions.length === 0) {
    return emptyPushDeliveryResult();
  }

  if (!isWebPushConfigured()) {
    return { deliveredCount: 0, invalidSubscriptionIds: [], errors: ['web-push-not-configured'] };
  }

  ensureVapidConfigured();
  const body = JSON.stringify(payload);

  const results = await Promise.allSettled(
    subscriptions.map(async subscription => {
      await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: {
            p256dh: subscription.public_key ?? '',
            auth: subscription.auth_key ?? '',
          },
        },
        body,
      );
      return subscription.id;
    }),
  );

  const invalidSubscriptionIds: string[] = [];
  const errors: string[] = [];
  let deliveredCount = 0;

  results.forEach((result, index) => {
    const subscription = subscriptions[index];
    if (result.status === 'fulfilled') {
      deliveredCount += 1;
      return;
    }

    const reason = result.reason as { statusCode?: number; body?: string; message?: string };
    const statusCode = reason?.statusCode;
    const message = reason?.body || reason?.message || 'unknown-web-push-error';
    errors.push(message);

    if (statusCode === 404 || statusCode === 410) {
      invalidSubscriptionIds.push(subscription.id);
    }
  });

  return {
    deliveredCount,
    invalidSubscriptionIds,
    errors,
  };
}

export async function deliverPush(
  subscriptions: PushSubscriptionTarget[],
  payload: PushDeliveryPayload,
): Promise<PushDeliveryResult> {
  if (subscriptions.length === 0) {
    return emptyPushDeliveryResult();
  }

  const grouped = subscriptions.reduce<Record<PushProvider, PushSubscriptionTarget[]>>(
    (result, subscription) => {
      result[subscription.provider].push(subscription);
      return result;
    },
    {
      webpush: [],
      fcm: [],
      apns: [],
    },
  );

  let aggregate = emptyPushDeliveryResult();

  if (grouped.webpush.length > 0) {
    aggregate = mergePushDeliveryResults(aggregate, await deliverWebPush(grouped.webpush, payload));
  }

  if (grouped.fcm.length > 0) {
    aggregate = mergePushDeliveryResults(aggregate, notImplementedProviderResult('fcm'));
  }

  if (grouped.apns.length > 0) {
    aggregate = mergePushDeliveryResults(aggregate, notImplementedProviderResult('apns'));
  }

  return aggregate;
}