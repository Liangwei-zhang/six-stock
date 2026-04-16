import { query } from './db/pool.js';
import { publishRuntimeHeartbeat, type RuntimeHeartbeatUpdate, type RuntimeWorkerState } from './core/runtimeHeartbeat.js';
import { config } from './core/config.js';
import { deliverPush, type PushSubscriptionTarget } from './services/pushDeliveryService.js';

const BATCH_SIZE = Math.max(1, config.MESSAGE_WORKER_BATCH_SIZE);
const POLL_INTERVAL_MS = Math.max(100, config.MESSAGE_WORKER_POLL_INTERVAL_MS);
const DRAIN_INTERVAL_MS = 25;
const MAX_ATTEMPTS = 3;
const HEARTBEAT_WORKER = 'message_worker';
const WORKER_ID = `message_worker_${process.pid}`;

let running = false;
let consecutiveErrors = 0;

interface OutboxPayload {
  version: number;
  channels: string[];
  receipt?: {
    id?: string | number | null;
    ackRequired?: boolean;
    ackDeadlineAt?: string | null;
  };
  notification?: {
    id?: string | null;
    signalId?: string | null;
    tradeId?: string | null;
  };
  inApp: {
    type?: string;
    title: string;
    body: string;
  };
  email: {
    email: string;
    subject: string;
    bodyHtml: string;
    priority?: number;
  } | null;
}

interface OutboxRow {
  id: number;
  user_id: string;
  channels: string[];
  payload: OutboxPayload | string;
  attempts: number;
}

interface LoadedPushSubscription extends PushSubscriptionTarget {
  user_id: string;
}

interface ReceiptDeliveryUpdate {
  receiptId: number;
  status: 'queued' | 'sent' | 'failed' | 'stored';
  channel: 'push' | 'email' | 'in_app' | null;
  lastError: string | null;
}

interface OutboxFinalization {
  rowId: number;
  status: 'processed' | 'pending' | 'failed';
  lastError: string | null;
}

interface EmailQueueInsert {
  userId: string;
  email: string;
  subject: string;
  bodyHtml: string;
  priority: number;
}

interface ProcessedOutboxRow {
  outcome: MessageBatchOutcome;
  finalization: OutboxFinalization;
  receiptUpdate: ReceiptDeliveryUpdate | null;
  emailInsert: EmailQueueInsert | null;
  invalidSubscriptionIds: string[];
}

interface MessageBatchSummary {
  claimedCount: number;
  processedCount: number;
  retryCount: number;
  failedCount: number;
}

type MessageBatchOutcome = 'processed' | 'retry' | 'failed';

function nextMessageWorkerDelayMs(claimedCount: number): number {
  return claimedCount > 0 ? DRAIN_INTERVAL_MS : POLL_INTERVAL_MS;
}

async function publishMessageWorkerHeartbeat(
  state: RuntimeWorkerState,
  overrides: Partial<RuntimeHeartbeatUpdate> = {},
): Promise<void> {
  await publishRuntimeHeartbeat(HEARTBEAT_WORKER, {
    ...overrides,
    workerId: WORKER_ID,
    state,
    pollIntervalMs: POLL_INTERVAL_MS,
    consecutiveErrors,
  });
}

function parseReceiptId(payload: OutboxPayload): number | null {
  const value = payload.receipt?.id;
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function parsePayload(payload: OutboxRow['payload']): OutboxPayload {
  if (typeof payload === 'string') {
    return JSON.parse(payload) as OutboxPayload;
  }
  return payload;
}

function buildPushUrl(payload: OutboxPayload): string {
  const notificationId = payload.notification?.id;
  const tradeId = payload.notification?.tradeId;

  if (tradeId) {
    const params = new URLSearchParams({ id: tradeId });
    if (notificationId) {
      params.set('notification', notificationId);
    }
    return `/app/trade/adjust?${params.toString()}`;
  }

  if (notificationId) {
    return `/app/notifications?notification=${encodeURIComponent(notificationId)}`;
  }

  return '/app/notifications';
}

async function finalizeOutbox(
  rowId: number,
  status: 'processed' | 'pending' | 'failed',
  lastError?: string | null,
): Promise<void> {
  await query(
    `UPDATE message_outbox
        SET status = $1::message_outbox_status,
            processed_at = CASE WHEN $1::message_outbox_status = 'processed' THEN now() ELSE processed_at END,
            locked_by = NULL,
            locked_at = NULL,
            last_error = $2
      WHERE id = $3`,
    [status, lastError ?? null, rowId],
  );
}

async function finalizeOutboxBatch(rows: OutboxFinalization[]): Promise<void> {
  if (rows.length === 0) return;

  await query(
    `UPDATE message_outbox AS mo
        SET status = input.status::message_outbox_status,
            processed_at = CASE
              WHEN input.status::message_outbox_status = 'processed' THEN now()
              ELSE mo.processed_at
            END,
            locked_by = NULL,
            locked_at = NULL,
            last_error = input.last_error
       FROM jsonb_to_recordset($1::jsonb) AS input(
         row_id bigint,
         status text,
         last_error text
       )
      WHERE mo.id = input.row_id`,
    [JSON.stringify(rows.map((row) => ({
      row_id: row.rowId,
      status: row.status,
      last_error: row.lastError,
    })))],
  );
}

async function updateReceiptDelivery(
  receiptId: number | null,
  status: 'queued' | 'sent' | 'failed' | 'stored',
  channel: 'push' | 'email' | 'in_app' | null,
  lastError?: string | null,
): Promise<void> {
  if (!receiptId) return;

  await query(
    `UPDATE message_receipts
        SET last_delivery_status = $1,
            last_delivery_channel = COALESCE($2, last_delivery_channel),
            last_delivery_error = $3,
            last_sent_at = CASE WHEN $1 IN ('sent', 'stored') THEN now() ELSE last_sent_at END,
            updated_at = now()
      WHERE id = $4`,
    [status, channel, lastError ?? null, receiptId],
  );
}

async function updateReceiptDeliveryBatch(rows: ReceiptDeliveryUpdate[]): Promise<void> {
  if (rows.length === 0) return;

  await query(
    `UPDATE message_receipts AS mr
        SET last_delivery_status = input.status,
            last_delivery_channel = COALESCE(input.channel, mr.last_delivery_channel),
            last_delivery_error = input.last_error,
            last_sent_at = CASE
              WHEN input.status IN ('sent', 'stored') THEN now()
              ELSE mr.last_sent_at
            END,
            updated_at = now()
       FROM jsonb_to_recordset($1::jsonb) AS input(
         receipt_id bigint,
         status text,
         channel text,
         last_error text
       )
      WHERE mr.id = input.receipt_id`,
    [JSON.stringify(rows.map((row) => ({
      receipt_id: row.receiptId,
      status: row.status,
      channel: row.channel,
      last_error: row.lastError,
    })))],
  );
}

async function insertEmailQueueBatch(rows: EmailQueueInsert[]): Promise<void> {
  if (rows.length === 0) return;

  await query(
    `INSERT INTO email_queue (user_id, email, subject, body_html, priority)
     SELECT user_id, email, subject, body_html, priority
       FROM jsonb_to_recordset($1::jsonb) AS input(
         user_id uuid,
         email text,
         subject text,
         body_html text,
         priority int
       )`,
    [JSON.stringify(rows.map((row) => ({
      user_id: row.userId,
      email: row.email,
      subject: row.subject,
      body_html: row.bodyHtml,
      priority: row.priority,
    })))],
  );
}

async function deactivatePushSubscriptions(subscriptionIds: string[]): Promise<void> {
  if (subscriptionIds.length === 0) return;

  await query(
    `UPDATE push_subscriptions
        SET is_active = false,
            last_seen_at = now()
      WHERE id = ANY($1::uuid[])`,
    [subscriptionIds],
  );
}

async function loadPushSubscriptionsByUsers(userIds: string[]): Promise<Map<string, PushSubscriptionTarget[]>> {
  if (userIds.length === 0) return new Map();

  const subscriptions = await query<LoadedPushSubscription>(
    `SELECT id, user_id, provider, endpoint, public_key, auth_key, extra
       FROM push_subscriptions
      WHERE user_id = ANY($1::uuid[])
        AND is_active = true
      ORDER BY user_id, last_seen_at DESC, created_at DESC`,
    [userIds],
  );

  const byUser = new Map<string, PushSubscriptionTarget[]>();
  for (const subscription of subscriptions) {
    const existing = byUser.get(subscription.user_id) ?? [];
    existing.push({
      id: subscription.id,
      provider: subscription.provider,
      endpoint: subscription.endpoint,
      public_key: subscription.public_key,
      auth_key: subscription.auth_key,
      extra: subscription.extra,
    });
    byUser.set(subscription.user_id, existing);
  }

  return byUser;
}

async function processOutboxRow(
  row: OutboxRow,
  subscriptionsByUser: Map<string, PushSubscriptionTarget[]>,
): Promise<ProcessedOutboxRow> {
  const payload = parsePayload(row.payload);
  const receiptId = parseReceiptId(payload);
  const channels = Array.isArray(row.channels) ? row.channels : [];
  const notes: string[] = [];
  let pushDelivered = false;
  let emailQueued = false;
  let emailInsert: EmailQueueInsert | null = null;
  const invalidSubscriptionIds: string[] = [];

  if (channels.includes('push')) {
    const subscriptions = subscriptionsByUser.get(row.user_id) ?? [];

    if (subscriptions.length === 0) {
      notes.push('no-active-push-subscriptions');
    } else {
      const pushResult = await deliverPush(subscriptions, {
        title: payload.inApp.title,
        body: payload.inApp.body,
        url: buildPushUrl(payload),
        tag: payload.notification?.id ? `notification-${payload.notification.id}` : `outbox-${row.id}`,
      });

      pushDelivered = pushResult.deliveredCount > 0;
      if (pushResult.invalidSubscriptionIds.length > 0) {
        invalidSubscriptionIds.push(...pushResult.invalidSubscriptionIds);
      }
      if (pushResult.errors.length > 0) {
        notes.push(...pushResult.errors.slice(0, 3));
      }
    }
  }

  if (channels.includes('email') && payload.email && !pushDelivered) {
    emailQueued = true;
    emailInsert = {
      userId: row.user_id,
      email: payload.email.email,
      subject: payload.email.subject,
      bodyHtml: payload.email.bodyHtml,
      priority: payload.email.priority ?? 5,
    };
    if (channels.includes('push')) {
      notes.push('email-fallback-queued');
    }
  }

  const receiptStatus: ReceiptDeliveryUpdate['status'] = (pushDelivered || emailQueued || channels.length === 0)
    ? (pushDelivered || emailQueued ? 'sent' : 'stored')
    : (row.attempts >= MAX_ATTEMPTS ? 'failed' : 'queued');
  const receiptChannel: ReceiptDeliveryUpdate['channel'] = (pushDelivered || emailQueued || channels.length === 0)
    ? (pushDelivered ? 'push' : emailQueued ? 'email' : 'in_app')
    : null;

  const receiptUpdate: ReceiptDeliveryUpdate | null = receiptId
    ? {
        receiptId,
        status: receiptStatus,
        channel: receiptChannel,
        lastError: notes.join('; ') || (pushDelivered || emailQueued || channels.length === 0 ? null : 'message-delivery-failed'),
      }
    : null;

  if (pushDelivered || emailQueued || channels.length === 0) {
    return {
      outcome: 'processed',
      receiptUpdate,
      emailInsert,
      invalidSubscriptionIds,
      finalization: {
        rowId: row.id,
        status: 'processed',
        lastError: notes.join('; ') || null,
      },
    };
  }

  const nextStatus = row.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';

  return {
    outcome: nextStatus === 'failed' ? 'failed' : 'retry',
    receiptUpdate,
    emailInsert,
    invalidSubscriptionIds,
    finalization: {
      rowId: row.id,
      status: nextStatus,
      lastError: notes.join('; ') || 'message-delivery-failed',
    },
  };
}

export async function processMessageBatch(): Promise<MessageBatchSummary> {
  const rows = await query<OutboxRow>(
    `UPDATE message_outbox
        SET status = 'processing',
            attempts = attempts + 1,
            locked_by = $1,
            locked_at = now(),
            last_error = NULL
      WHERE id IN (
        SELECT id FROM message_outbox
         WHERE status = 'pending'
         ORDER BY created_at
         LIMIT $2
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id, user_id, channels, payload, attempts`,
    [WORKER_ID, BATCH_SIZE],
  );

  if (rows.length === 0) {
    return {
      claimedCount: 0,
      processedCount: 0,
      retryCount: 0,
      failedCount: 0,
    };
  }

  const subscriptionsByUser = await loadPushSubscriptionsByUsers(
    [...new Set(rows.map((row) => row.user_id))],
  );

  const processedRows = await Promise.all(rows.map(async row => {
    try {
      return await processOutboxRow(row, subscriptionsByUser);
    } catch (error) {
      const nextStatus = row.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
      const payload = parsePayload(row.payload);
      return {
        outcome: nextStatus === 'failed' ? 'failed' : 'retry',
        receiptUpdate: (() => {
          const receiptId = parseReceiptId(payload);
          if (!receiptId) return null;
          return {
            receiptId,
            status: nextStatus === 'failed' ? 'failed' : 'queued',
            channel: null,
            lastError: error instanceof Error ? error.message : 'unknown-message-worker-error',
          };
        })(),
        emailInsert: null,
        invalidSubscriptionIds: [],
        finalization: {
          rowId: row.id,
          status: nextStatus,
          lastError: error instanceof Error ? error.message : 'unknown-message-worker-error',
        },
      } satisfies ProcessedOutboxRow;
    }
  }));

  await deactivatePushSubscriptions(
    [...new Set(processedRows.flatMap((row) => row.invalidSubscriptionIds))],
  );
  await insertEmailQueueBatch(
    processedRows.flatMap((row) => (row.emailInsert ? [row.emailInsert] : [])),
  );
  await updateReceiptDeliveryBatch(
    processedRows.flatMap((row) => (row.receiptUpdate ? [row.receiptUpdate] : [])),
  );
  await finalizeOutboxBatch(processedRows.map((row) => row.finalization));

  return {
    claimedCount: rows.length,
    processedCount: processedRows.filter((row) => row.outcome === 'processed').length,
    retryCount: processedRows.filter((row) => row.outcome === 'retry').length,
    failedCount: processedRows.filter((row) => row.outcome === 'failed').length,
  };
}

async function releaseStaleLocks(): Promise<void> {
  await query(
    `UPDATE message_outbox
        SET status = 'pending',
            locked_by = NULL,
            locked_at = NULL
      WHERE status = 'processing'
        AND locked_at < now() - interval '5 minutes'`,
  );
}

export async function startMessageWorker(): Promise<void> {
  if (running) return;
  running = true;
  console.log(`📲 Message Worker 啟動 [${WORKER_ID}]`);
  await publishMessageWorkerHeartbeat('starting', {
    details: { batchSize: BATCH_SIZE },
  });

  const cleanupInterval = setInterval(releaseStaleLocks, 5 * 60 * 1000);

  const loop = async () => {
    if (!running) return;
    const startedAt = Date.now();
    try {
      await publishMessageWorkerHeartbeat('processing', {
        lastStartedAt: new Date(startedAt).toISOString(),
        details: { batchSize: BATCH_SIZE },
      });
      const summary = await processMessageBatch();
      consecutiveErrors = 0;
      await publishMessageWorkerHeartbeat('idle', {
        lastStartedAt: new Date(startedAt).toISOString(),
        lastFinishedAt: new Date().toISOString(),
        lastDurationMs: Date.now() - startedAt,
        lastError: null,
        details: summary,
      });
      setTimeout(loop, nextMessageWorkerDelayMs(summary.claimedCount));
      return;
    } catch (error) {
      consecutiveErrors++;
      console.error('[MessageWorker] 批次處理失敗：', (error as Error).message);
      await publishMessageWorkerHeartbeat('error', {
        lastStartedAt: new Date(startedAt).toISOString(),
        lastFinishedAt: new Date().toISOString(),
        lastDurationMs: Date.now() - startedAt,
        lastError: error instanceof Error ? error.message : 'unknown-message-worker-error',
        details: { batchSize: BATCH_SIZE },
      });
      setTimeout(loop, POLL_INTERVAL_MS);
      return;
    }
  };

  void loop();

  const shutdown = () => {
    running = false;
    clearInterval(cleanupInterval);
    void publishMessageWorkerHeartbeat('stopping', {
      lastFinishedAt: new Date().toISOString(),
    });
    console.log('📲 Message Worker 關閉');
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (process.argv[1]?.endsWith('message-worker.ts') || process.argv[1]?.endsWith('message-worker.js')) {
  import('./db/pool.js').then(() => startMessageWorker());
}