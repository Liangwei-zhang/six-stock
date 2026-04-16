import { queryOne } from '../db/pool.js';

export interface MessagePipelineSummaryRow {
  outbox_pending: string;
  outbox_processing: string;
  outbox_failed: string;
  outbox_processed_24h: string;
  outbox_stale_locks: string;
  receipt_pending_ack: string;
  receipt_overdue_ack: string;
  receipt_acknowledged_24h: string;
  receipt_manual_follow_up_pending: string;
  receipt_manual_follow_up_claimed: string;
}

export interface PushSubscriptionSummaryRow {
  push_active_devices: string;
  push_active_users: string;
  push_dormant_devices: string;
  push_webpush_devices: string;
  push_fcm_devices: string;
  push_apns_devices: string;
}

export interface EmailQueueSummaryRow {
  pending_emails: string;
  failed_emails: string;
}

export interface BacklogSummaryRow extends EmailQueueSummaryRow {
  pending_trades: string;
}

export interface DistributionOperationalSummaryRow extends MessagePipelineSummaryRow, PushSubscriptionSummaryRow, EmailQueueSummaryRow {}

export interface OverviewOperationalSummaryRow extends DistributionOperationalSummaryRow {
  pending_trades: string;
}

const MESSAGE_PIPELINE_CTES = `WITH outbox AS (
  SELECT
    COUNT(*) FILTER (WHERE status = 'pending')::text AS outbox_pending,
    COUNT(*) FILTER (WHERE status = 'processing')::text AS outbox_processing,
    COUNT(*) FILTER (WHERE status = 'failed')::text AS outbox_failed,
    COUNT(*) FILTER (WHERE status = 'processed' AND processed_at >= now() - interval '24 hour')::text AS outbox_processed_24h,
    COUNT(*) FILTER (WHERE status = 'processing' AND locked_at < now() - interval '5 minute')::text AS outbox_stale_locks
  FROM message_outbox
), receipts AS (
  SELECT
    COUNT(*) FILTER (WHERE ack_required = true AND acknowledged_at IS NULL)::text AS receipt_pending_ack,
    COUNT(*) FILTER (WHERE ack_required = true AND acknowledged_at IS NULL AND ack_deadline_at IS NOT NULL AND ack_deadline_at < now())::text AS receipt_overdue_ack,
    COUNT(*) FILTER (WHERE acknowledged_at >= now() - interval '24 hour')::text AS receipt_acknowledged_24h,
    COUNT(*) FILTER (WHERE manual_follow_up_status = 'pending')::text AS receipt_manual_follow_up_pending,
    COUNT(*) FILTER (WHERE manual_follow_up_status = 'claimed')::text AS receipt_manual_follow_up_claimed
  FROM message_receipts
)`;

const MESSAGE_PIPELINE_SELECT = `
SELECT
  outbox.*,
  receipts.*
FROM outbox
CROSS JOIN receipts`;

const PUSH_SUMMARY_CTE = `, push_subscriptions_summary AS (
  SELECT
    COUNT(*) FILTER (WHERE is_active = true)::text AS push_active_devices,
    COUNT(DISTINCT user_id) FILTER (WHERE is_active = true)::text AS push_active_users,
    COUNT(*) FILTER (WHERE is_active = true AND last_seen_at < now() - interval '30 day')::text AS push_dormant_devices,
    COUNT(*) FILTER (WHERE is_active = true AND provider = 'webpush')::text AS push_webpush_devices,
    COUNT(*) FILTER (WHERE is_active = true AND provider = 'fcm')::text AS push_fcm_devices,
    COUNT(*) FILTER (WHERE is_active = true AND provider = 'apns')::text AS push_apns_devices
  FROM push_subscriptions
)`;

const EMAIL_QUEUE_SUMMARY_CTE = `, email_backlog AS (
  SELECT
    COUNT(*) FILTER (WHERE status IN ('pending', 'sending'))::text AS pending_emails,
    COUNT(*) FILTER (WHERE status = 'failed')::text AS failed_emails
  FROM email_queue
)`;

const TRADE_BACKLOG_CTE = `, trade_backlog AS (
  SELECT
    COUNT(*) FILTER (WHERE status = 'pending')::text AS pending_trades
  FROM trade_log
)`;

export async function loadMessagePipelineSummary(): Promise<MessagePipelineSummaryRow | null> {
  return queryOne<MessagePipelineSummaryRow>(`${MESSAGE_PIPELINE_CTES}${MESSAGE_PIPELINE_SELECT}`);
}

export async function loadDistributionOperationalSummary(): Promise<DistributionOperationalSummaryRow | null> {
  return queryOne<DistributionOperationalSummaryRow>(
    `${MESSAGE_PIPELINE_CTES}${PUSH_SUMMARY_CTE}${EMAIL_QUEUE_SUMMARY_CTE}
     SELECT
       outbox.*,
       receipts.*,
       push_subscriptions_summary.*,
       email_backlog.*
     FROM outbox
     CROSS JOIN receipts
     CROSS JOIN push_subscriptions_summary
     CROSS JOIN email_backlog`,
  );
}

export async function loadOverviewOperationalSummary(): Promise<OverviewOperationalSummaryRow | null> {
  return queryOne<OverviewOperationalSummaryRow>(
    `${MESSAGE_PIPELINE_CTES}${PUSH_SUMMARY_CTE}${EMAIL_QUEUE_SUMMARY_CTE}${TRADE_BACKLOG_CTE}
     SELECT
       outbox.*,
       receipts.*,
       push_subscriptions_summary.*,
       email_backlog.*,
       trade_backlog.*
     FROM outbox
     CROSS JOIN receipts
     CROSS JOIN push_subscriptions_summary
     CROSS JOIN email_backlog
     CROSS JOIN trade_backlog`,
  );
}

export async function loadBacklogSummary(): Promise<BacklogSummaryRow | null> {
  return queryOne<BacklogSummaryRow>(
    `WITH email_backlog AS (
       SELECT
         COUNT(*) FILTER (WHERE status IN ('pending', 'sending'))::text AS pending_emails,
         COUNT(*) FILTER (WHERE status = 'failed')::text AS failed_emails
       FROM email_queue
     ), trade_backlog AS (
       SELECT
         COUNT(*) FILTER (WHERE status = 'pending')::text AS pending_trades
       FROM trade_log
     )
     SELECT
       email_backlog.*,
       trade_backlog.*
     FROM email_backlog
     CROSS JOIN trade_backlog`,
  );
}