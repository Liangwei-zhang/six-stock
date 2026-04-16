import crypto from 'crypto';
import { messageOutboxActiveEnabled, messageOutboxShadowEnabled } from '../core/config.js';
import { transaction } from '../db/pool.js';

export type DistributionChannel = 'in_app' | 'push' | 'email';
type MessageOutboxStatus = 'shadowed' | 'pending';

export interface InAppMessage {
  type: string;
  title: string;
  body: string;
}

export interface EmailMessage {
  email: string;
  subject: string;
  bodyHtml: string;
  priority?: number;
}

export interface UserMessageDistribution {
  userId: string;
  signalId: string | null;
  tradeId: string | null;
  inApp: InAppMessage;
  email?: EmailMessage;
  channels?: DistributionChannel[];
  sourceSystem?: string;
  requiresAck?: boolean;
  ackDeadlineMinutes?: number;
}

const DEFAULT_ACK_DEADLINE_MINUTES = 30;

interface PreparedUserMessageDistribution {
  input: UserMessageDistribution;
  channels: DistributionChannel[];
  asyncChannels: DistributionChannel[];
  ackRequired: boolean;
  ackDeadlineAt: string | null;
  notificationId: string | null;
  distributedAt: string | null;
}

function normalizeChannels(input: UserMessageDistribution): DistributionChannel[] {
  const requested = input.channels ?? (input.email ? ['in_app', 'push', 'email'] : ['in_app', 'push']);
  return Array.from(new Set(requested));
}

function buildOutboxPayload(
  input: UserMessageDistribution,
  channels: DistributionChannel[],
  notificationId: string | null,
  receiptId: string | null,
  ackRequired: boolean,
  ackDeadlineAt: string | null,
): string {
  return JSON.stringify({
    version: 3,
    channels,
    receipt: {
      id: receiptId,
      ackRequired,
      ackDeadlineAt,
    },
    notification: {
      id: notificationId,
      signalId: input.signalId,
      tradeId: input.tradeId,
    },
    inApp: input.inApp,
    email: input.email
      ? {
          email: input.email.email,
          subject: input.email.subject,
          bodyHtml: input.email.bodyHtml,
          priority: input.email.priority ?? 5,
        }
      : null,
  });
}

function prepareDistribution(input: UserMessageDistribution): PreparedUserMessageDistribution {
  const channels = normalizeChannels(input);
  const asyncChannels = channels.filter(channel => channel !== 'in_app');
  const ackRequired = input.requiresAck ?? Boolean(input.tradeId);
  const ackDeadlineAt = ackRequired
    ? new Date(Date.now() + (input.ackDeadlineMinutes ?? DEFAULT_ACK_DEADLINE_MINUTES) * 60_000).toISOString()
    : null;

  if (channels.includes('email') && !input.email) {
    throw new Error('Email payload is required when the email channel is enabled');
  }

  return {
    input,
    channels,
    asyncChannels,
    ackRequired,
    ackDeadlineAt,
    notificationId: channels.includes('in_app') ? crypto.randomUUID() : null,
    distributedAt: channels.includes('in_app') ? new Date().toISOString() : null,
  };
}

export async function distributeUserMessages(inputs: UserMessageDistribution[]): Promise<void> {
  if (inputs.length === 0) return;

  const prepared = inputs.map(prepareDistribution);

  await transaction(async client => {
    const notificationRows = prepared
      .filter(item => item.notificationId)
      .map(item => ({
        id: item.notificationId,
        user_id: item.input.userId,
        signal_id: item.input.signalId,
        trade_id: item.input.tradeId,
        type: item.input.inApp.type,
        title: item.input.inApp.title,
        body: item.input.inApp.body,
      }));

    if (notificationRows.length > 0) {
      await client.query(
        `INSERT INTO notifications (id, user_id, signal_id, trade_id, type, title, body)
         SELECT id, user_id, signal_id, trade_id, type, title, body
         FROM jsonb_to_recordset($1::jsonb) AS input(
           id uuid,
           user_id uuid,
           signal_id uuid,
           trade_id uuid,
           type text,
           title text,
           body text
         )`,
        [JSON.stringify(notificationRows)],
      );
    }

    const receiptRows = prepared
      .filter(item => item.notificationId)
      .map(item => ({
        notification_id: item.notificationId,
        user_id: item.input.userId,
        signal_id: item.input.signalId,
        trade_id: item.input.tradeId,
        source_system: item.input.sourceSystem ?? 'stock',
        message_type: item.input.inApp.type,
        channels: item.channels,
        ack_required: item.ackRequired,
        ack_deadline_at: item.ackDeadlineAt,
        last_delivery_channel: item.channels.includes('in_app') ? 'in_app' : null,
        last_delivery_status: item.asyncChannels.length > 0 ? 'queued' : 'stored',
        last_sent_at: item.distributedAt,
      }));

    const receiptResult = receiptRows.length > 0
      ? await client.query<{ id: string; notification_id: string }>(
          `INSERT INTO message_receipts (
             notification_id, user_id, signal_id, trade_id,
             source_system, message_type, channels,
             ack_required, ack_deadline_at,
             last_delivery_channel, last_delivery_status, last_delivery_error, last_sent_at,
             created_at, updated_at
           )
           SELECT
             notification_id,
             user_id,
             signal_id,
             trade_id,
             source_system,
             message_type,
             channels,
             ack_required,
             ack_deadline_at,
             last_delivery_channel,
             last_delivery_status,
             NULL,
             last_sent_at,
             now(),
             now()
           FROM jsonb_to_recordset($1::jsonb) AS input(
             notification_id uuid,
             user_id uuid,
             signal_id uuid,
             trade_id uuid,
             source_system text,
             message_type text,
             channels text[],
             ack_required boolean,
             ack_deadline_at timestamptz,
             last_delivery_channel text,
             last_delivery_status text,
             last_sent_at timestamptz
           )
           RETURNING id::text, notification_id::text`,
          [JSON.stringify(receiptRows)],
        )
      : { rows: [] };

    const receiptIds = new Map(
      receiptResult.rows.map((row) => [row.notification_id, row.id]),
    );

    if (messageOutboxShadowEnabled || messageOutboxActiveEnabled) {
      const outboxRows = prepared
        .filter(item => item.asyncChannels.length > 0)
        .map(item => ({
          source_system: item.input.sourceSystem ?? 'stock',
          user_id: item.input.userId,
          signal_id: item.input.signalId,
          trade_id: item.input.tradeId,
          status: messageOutboxActiveEnabled ? 'pending' : 'shadowed',
          channels: item.asyncChannels,
          payload: JSON.parse(
            buildOutboxPayload(
              item.input,
              item.channels,
              item.notificationId,
              item.notificationId ? receiptIds.get(item.notificationId) ?? null : null,
              item.ackRequired,
              item.ackDeadlineAt,
            ),
          ),
        }));

      if (outboxRows.length > 0) {
        await client.query(
          `INSERT INTO message_outbox (
             source_system, user_id, signal_id, trade_id, status, channels, payload
           )
           SELECT
             source_system,
             user_id,
             signal_id,
             trade_id,
             status::message_outbox_status,
             channels,
             payload
           FROM jsonb_to_recordset($1::jsonb) AS input(
             source_system text,
             user_id uuid,
             signal_id uuid,
             trade_id uuid,
             status text,
             channels text[],
             payload jsonb
           )`,
          [JSON.stringify(outboxRows)],
        );
      }
    }

    if (!messageOutboxActiveEnabled) {
      const emailRows = prepared
        .filter(item => item.channels.includes('email') && item.input.email)
        .map(item => ({
          user_id: item.input.userId,
          email: item.input.email?.email,
          subject: item.input.email?.subject,
          body_html: item.input.email?.bodyHtml,
          priority: item.input.email?.priority ?? 5,
        }));

      if (emailRows.length > 0) {
        await client.query(
          `INSERT INTO email_queue (user_id, email, subject, body_html, priority)
           SELECT user_id, email, subject, body_html, priority
           FROM jsonb_to_recordset($1::jsonb) AS input(
             user_id uuid,
             email text,
             subject text,
             body_html text,
             priority int
           )`,
          [JSON.stringify(emailRows)],
        );
      }
    }
  });
}

export async function distributeUserMessage(input: UserMessageDistribution): Promise<void> {
  const channels = normalizeChannels(input);
  const asyncChannels = channels.filter(channel => channel !== 'in_app');
  const ackRequired = input.requiresAck ?? Boolean(input.tradeId);
  const ackDeadlineAt = ackRequired
    ? new Date(Date.now() + (input.ackDeadlineMinutes ?? DEFAULT_ACK_DEADLINE_MINUTES) * 60_000).toISOString()
    : null;

  if (channels.includes('email') && !input.email) {
    throw new Error('Email payload is required when the email channel is enabled');
  }

  await transaction(async client => {
    let notificationId: string | null = null;
    let receiptId: string | null = null;

    if (channels.includes('in_app')) {
      const notificationResult = await client.query<{ id: string }>(
        `INSERT INTO notifications (user_id, signal_id, trade_id, type, title, body)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          input.userId,
          input.signalId,
          input.tradeId,
          input.inApp.type,
          input.inApp.title,
          input.inApp.body,
        ],
      );
      notificationId = notificationResult.rows[0]?.id ?? null;
    }

    if (notificationId) {
      const receiptResult = await client.query<{ id: string }>(
        `INSERT INTO message_receipts (
           notification_id, user_id, signal_id, trade_id,
           source_system, message_type, channels,
           ack_required, ack_deadline_at,
           last_delivery_channel, last_delivery_status, last_delivery_error, last_sent_at,
           created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8, $9, $10, $11, NULL, $12, now(), now())
         RETURNING id::text`,
        [
          notificationId,
          input.userId,
          input.signalId,
          input.tradeId,
          input.sourceSystem ?? 'stock',
          input.inApp.type,
          channels,
          ackRequired,
          ackDeadlineAt,
          channels.includes('in_app') ? 'in_app' : null,
          asyncChannels.length > 0 ? 'queued' : 'stored',
          channels.includes('in_app') ? new Date().toISOString() : null,
        ],
      );
      receiptId = receiptResult.rows[0]?.id ?? null;
    }

    if ((messageOutboxShadowEnabled || messageOutboxActiveEnabled) && asyncChannels.length > 0) {
      const outboxStatus: MessageOutboxStatus = messageOutboxActiveEnabled ? 'pending' : 'shadowed';
      await client.query(
        `INSERT INTO message_outbox (
           source_system, user_id, signal_id, trade_id, status, channels, payload
         ) VALUES ($1, $2, $3, $4, $5::message_outbox_status, $6::text[], $7::jsonb)`,
        [
          input.sourceSystem ?? 'stock',
          input.userId,
          input.signalId,
          input.tradeId,
          outboxStatus,
          asyncChannels,
          buildOutboxPayload(input, channels, notificationId, receiptId, ackRequired, ackDeadlineAt),
        ],
      );
    }

    if (!messageOutboxActiveEnabled && channels.includes('email') && input.email) {
      await client.query(
        `INSERT INTO email_queue (user_id, email, subject, body_html, priority)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          input.userId,
          input.email.email,
          input.email.subject,
          input.email.bodyHtml,
          input.email.priority ?? 5,
        ],
      );
    }
  });
}