import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { validate } from '../middleware/validate.js';
import { query, queryOne } from '../db/pool.js';
import { deliverPush } from '../services/pushDeliveryService.js';

const router = Router();
router.use(authMiddleware);

const pushSubscriptionSchema = z.object({
  device_id: z.string().trim().min(1).max(120),
  endpoint: z.string().trim().min(1).max(4096),
  provider: z.enum(['webpush', 'fcm', 'apns']).default('webpush'),
  public_key: z.string().trim().max(2048).optional(),
  auth_key: z.string().trim().max(2048).optional(),
  user_agent: z.string().trim().max(512).optional(),
  locale: z.string().trim().max(32).optional(),
  timezone: z.string().trim().max(64).optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

const pushDeviceParamsSchema = z.object({
  deviceId: z.string().trim().min(1).max(120),
});

const notificationParamsSchema = z.object({
  id: z.string().trim().min(1).max(120),
});

interface PushSubscriptionRow {
  id: string;
  device_id: string;
  provider: 'webpush' | 'fcm' | 'apns';
  endpoint: string;
  public_key: string | null;
  auth_key: string | null;
  extra: Record<string, unknown> | null;
}

interface NotificationListRow {
  id: string;
  signal_id: string | null;
  trade_id: string | null;
  type: string;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
  receipt_id: string | null;
  ack_required: boolean;
  ack_deadline_at: string | null;
  opened_at: string | null;
  acknowledged_at: string | null;
  last_delivery_channel: string | null;
  last_delivery_status: string | null;
  escalation_level: number;
}

interface NotificationPageResult {
  items: NotificationListRow[];
  hasMore: boolean;
}

async function loadNotificationPage(userId: string, limit: number, offset: number): Promise<NotificationPageResult> {
  const rows = await query<NotificationListRow>(
    `WITH paged_notifications AS (
       SELECT
         n.id,
         n.user_id,
         n.signal_id,
         n.trade_id,
         n.type,
         n.title,
         n.body,
         n.is_read,
         n.created_at
       FROM notifications n
       WHERE n.user_id = $1
       ORDER BY n.created_at DESC
       LIMIT $2 OFFSET $3
     ), latest_receipts AS (
       SELECT DISTINCT ON (receipt.notification_id)
         receipt.notification_id,
         receipt.id::text AS receipt_id,
         receipt.ack_required,
         receipt.ack_deadline_at,
         receipt.opened_at,
         receipt.acknowledged_at,
         receipt.last_delivery_channel,
         receipt.last_delivery_status,
         receipt.escalation_level
       FROM (
         SELECT
           mr.notification_id,
           mr.id,
           mr.ack_required,
           mr.ack_deadline_at,
           mr.opened_at,
           mr.acknowledged_at,
           mr.last_delivery_channel,
           mr.last_delivery_status,
           mr.escalation_level,
           mr.created_at
         FROM message_receipts mr
         INNER JOIN paged_notifications pn
           ON pn.id = mr.notification_id
          AND pn.user_id = mr.user_id

         UNION ALL

         SELECT
           mr.notification_id,
           mr.id,
           mr.ack_required,
           mr.ack_deadline_at,
           mr.opened_at,
           mr.acknowledged_at,
           mr.last_delivery_channel,
           mr.last_delivery_status,
           mr.escalation_level,
           mr.created_at
         FROM message_receipts_archive mr
         INNER JOIN paged_notifications pn
           ON pn.id = mr.notification_id
          AND pn.user_id = mr.user_id
       ) AS receipt
       WHERE receipt.notification_id IS NOT NULL
       ORDER BY receipt.notification_id, receipt.created_at DESC, receipt.id DESC
     )
     SELECT
       pn.id,
       pn.signal_id,
       pn.trade_id,
       pn.type,
       pn.title,
       pn.body,
       pn.is_read,
       pn.created_at,
       lr.receipt_id,
       COALESCE(lr.ack_required, false) AS ack_required,
       lr.ack_deadline_at,
       lr.opened_at,
       lr.acknowledged_at,
       lr.last_delivery_channel,
       lr.last_delivery_status,
       COALESCE(lr.escalation_level, 0) AS escalation_level
     FROM paged_notifications pn
     LEFT JOIN latest_receipts lr ON lr.notification_id = pn.id
     ORDER BY pn.created_at DESC`,
    [userId, limit + 1, offset],
  );

  const hasMore = rows.length > limit;
  return {
    items: hasMore ? rows.slice(0, limit) : rows,
    hasMore,
  };
}

/** GET /api/notifications?page=1&limit=20 */
router.get('/', asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const page  = Math.max(1, parseInt(String(req.query.page  ?? '1'), 10));
  const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit ?? '20'), 10)));
  const offset = (page - 1) * limit;

  const pageResult = await loadNotificationPage(userId, limit, offset);
  const total = offset + pageResult.items.length + (pageResult.hasMore ? 1 : 0);

  res.json({
    items: pageResult.items,
    total,
    hasMore: pageResult.hasMore,
    page,
    limit,
  });
}));

/** GET /api/notifications/push-subscriptions */
router.get('/push-subscriptions', asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const rows = await query(
    `SELECT id, device_id, endpoint, provider, is_active, last_seen_at, created_at
       FROM push_subscriptions
      WHERE user_id = $1
        AND is_active = true
      ORDER BY last_seen_at DESC, created_at DESC`,
    [userId],
  );

  res.json(rows);
}));

/** POST /api/notifications/push-subscriptions */
router.post('/push-subscriptions', validate(pushSubscriptionSchema), asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const body = req.body as z.infer<typeof pushSubscriptionSchema>;

  const row = await queryOne(
    `INSERT INTO push_subscriptions (
       user_id, device_id, endpoint, provider,
       public_key, auth_key, user_agent, locale, timezone,
       is_active, last_seen_at, extra
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, now(), $10::jsonb)
     ON CONFLICT (user_id, device_id) DO UPDATE SET
       endpoint = EXCLUDED.endpoint,
       provider = EXCLUDED.provider,
       public_key = EXCLUDED.public_key,
       auth_key = EXCLUDED.auth_key,
       user_agent = EXCLUDED.user_agent,
       locale = EXCLUDED.locale,
       timezone = EXCLUDED.timezone,
       is_active = true,
       last_seen_at = now(),
       extra = EXCLUDED.extra
     RETURNING id, device_id, endpoint, provider, is_active, last_seen_at, created_at`,
    [
      userId,
      body.device_id,
      body.endpoint,
      body.provider,
      body.public_key ?? null,
      body.auth_key ?? null,
      body.user_agent ?? null,
      body.locale ?? null,
      body.timezone ?? null,
      JSON.stringify(body.extra ?? {}),
    ],
  );

  res.status(201).json(row);
}));

/** POST /api/notifications/push-subscriptions/:deviceId/test */
router.post('/push-subscriptions/:deviceId/test', validate(pushDeviceParamsSchema, 'params'), asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const { deviceId } = req.params as z.infer<typeof pushDeviceParamsSchema>;

  const subscription = await queryOne<PushSubscriptionRow>(
    `SELECT id, device_id, provider, endpoint, public_key, auth_key, extra
       FROM push_subscriptions
      WHERE user_id = $1
        AND device_id = $2
        AND is_active = true`,
    [userId, deviceId],
  );

  if (!subscription) {
    return res.status(404).json({ error: 'Push subscription not found' });
  }

  const result = await deliverPush(
    [subscription],
    {
      title: 'Stock 測試推送',
      body: '這台裝置已可接收即時提醒，接下來可以繼續驗證正式訊號推送流程。',
      url: '/app/notifications',
      tag: `push-test-${deviceId}`,
    },
  );

  if (result.invalidSubscriptionIds.length > 0) {
    await query(
      `UPDATE push_subscriptions
          SET is_active = false,
              last_seen_at = now()
        WHERE id = ANY($1::uuid[])`,
      [result.invalidSubscriptionIds],
    );
  }

  if (result.deliveredCount > 0) {
    await query(
      `UPDATE push_subscriptions
          SET last_seen_at = now()
        WHERE id = $1`,
      [subscription.id],
    );

    return res.json({
      delivered: true,
      invalidatedCount: result.invalidSubscriptionIds.length,
      errors: result.errors,
    });
  }

  return res.status(result.errors.includes('web-push-not-configured') ? 503 : 409).json({
    error: result.errors[0] ?? 'push-test-delivery-failed',
    delivered: false,
    invalidatedCount: result.invalidSubscriptionIds.length,
    errors: result.errors,
  });
}));

/** PUT /api/notifications/read-all — 全部標記已讀（靜態路由必須在動態路由前面）*/
router.put('/read-all', asyncHandler(async (req, res) => {
  const userId = req.userId!;
  await query(
    `UPDATE message_receipts
        SET opened_at = COALESCE(opened_at, now()),
            updated_at = now()
      WHERE user_id = $1
        AND notification_id IN (
          SELECT id
          FROM notifications
          WHERE user_id = $1 AND is_read = false
        )`,
    [userId],
  );
  await query(
    `UPDATE message_receipts_archive
        SET opened_at = COALESCE(opened_at, now()),
            updated_at = now()
      WHERE user_id = $1
        AND notification_id IN (
          SELECT id
          FROM notifications
          WHERE user_id = $1 AND is_read = false
        )`,
    [userId],
  );
  await query(
    `UPDATE notifications SET is_read = true WHERE user_id = $1 AND is_read = false`,
    [userId]
  );
  res.json({ message: 'All notifications marked as read' });
}));

/** DELETE /api/notifications/push-subscriptions/:deviceId */
router.delete('/push-subscriptions/:deviceId', validate(pushDeviceParamsSchema, 'params'), asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const { deviceId } = req.params as z.infer<typeof pushDeviceParamsSchema>;

  const row = await queryOne(
    `UPDATE push_subscriptions
        SET is_active = false,
            last_seen_at = now()
      WHERE user_id = $1
        AND device_id = $2
        AND is_active = true
      RETURNING id, device_id`,
    [userId, deviceId],
  );

  if (!row) {
    return res.status(404).json({ error: 'Push subscription not found' });
  }

  res.json({ message: 'Push subscription disabled', deviceId });
}));

/** PUT /api/notifications/:id/read */
router.put('/:id/read', validate(notificationParamsSchema, 'params'), asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const { id } = req.params as z.infer<typeof notificationParamsSchema>;

  await query(
    `UPDATE notifications SET is_read = true
     WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  await query(
    `UPDATE message_receipts
        SET opened_at = COALESCE(opened_at, now()),
            updated_at = now()
      WHERE notification_id = $1 AND user_id = $2`,
    [id, userId],
  );
  await query(
    `UPDATE message_receipts_archive
        SET opened_at = COALESCE(opened_at, now()),
            updated_at = now()
      WHERE notification_id = $1 AND user_id = $2`,
    [id, userId],
  );
  res.json({ message: 'Notification marked as read' });
}));

/** PUT /api/notifications/:id/ack */
router.put('/:id/ack', validate(notificationParamsSchema, 'params'), asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const { id } = req.params as z.infer<typeof notificationParamsSchema>;

  await query(
    `UPDATE notifications
        SET is_read = true
      WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );

  const receipt = await queryOne<{
    id: string;
    acknowledged_at: string;
  }>(
    `UPDATE message_receipts
        SET opened_at = COALESCE(opened_at, now()),
            acknowledged_at = COALESCE(acknowledged_at, now()),
            manual_follow_up_status = CASE
              WHEN manual_follow_up_status <> 'none'::receipt_follow_up_status THEN 'resolved'::receipt_follow_up_status
              ELSE manual_follow_up_status
            END,
            manual_follow_up_updated_at = CASE
              WHEN manual_follow_up_status <> 'none'::receipt_follow_up_status THEN now()
              ELSE manual_follow_up_updated_at
            END,
            updated_at = now()
      WHERE notification_id = $1 AND user_id = $2
      RETURNING id::text, acknowledged_at`,
    [id, userId],
  ) ?? await queryOne<{
    id: string;
    acknowledged_at: string;
  }>(
    `UPDATE message_receipts_archive
        SET opened_at = COALESCE(opened_at, now()),
            acknowledged_at = COALESCE(acknowledged_at, now()),
            manual_follow_up_status = CASE
              WHEN manual_follow_up_status <> 'none'::receipt_follow_up_status THEN 'resolved'::receipt_follow_up_status
              ELSE manual_follow_up_status
            END,
            manual_follow_up_updated_at = CASE
              WHEN manual_follow_up_status <> 'none'::receipt_follow_up_status THEN now()
              ELSE manual_follow_up_updated_at
            END,
            updated_at = now()
      WHERE notification_id = $1 AND user_id = $2
      RETURNING id::text, acknowledged_at`,
    [id, userId],
  );

  res.json({
    message: 'Notification acknowledged',
    acknowledged: Boolean(receipt),
    acknowledged_at: receipt?.acknowledged_at ?? null,
  });
}));

export default router;
