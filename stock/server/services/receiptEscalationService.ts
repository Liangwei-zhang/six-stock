import { config } from '../core/config.js';
import { query, transaction } from '../db/pool.js';

export interface ReceiptEscalationRow {
  id: number;
  notification_id: string | null;
  user_id: string;
  trade_id: string | null;
  source_system: string;
  escalation_level: number;
}

interface ReceiptEscalationContextRow {
  id: number;
  email: string | null;
  title: string | null;
  body: string | null;
  notification_id: string | null;
  trade_id: string | null;
}

interface QueryExecutor {
  query<T = unknown>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

interface EscalationEmailQueueRow {
  userId: string;
  email: string;
  subject: string;
  bodyHtml: string;
  priority: number;
}

interface ReceiptEscalationStatusRow {
  receiptId: number;
  markSent: boolean;
  lastDeliveryError: string | null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildActionUrl(notificationId: string | null, tradeId: string | null): string {
  if (tradeId) {
    const params = new URLSearchParams({ id: tradeId });
    if (notificationId) {
      params.set('notification', notificationId);
    }
    return `${config.APP_URL}/app/trade/adjust?${params.toString()}`;
  }

  if (notificationId) {
    return `${config.APP_URL}/app/notifications?notification=${encodeURIComponent(notificationId)}`;
  }

  return `${config.APP_URL}/app/notifications`;
}

function buildReceiptEscalationEmail(context: ReceiptEscalationContextRow, escalationLevel: number): { subject: string; bodyHtml: string } {
  const title = context.title?.trim() || '有一条提醒仍待确认';
  const body = context.body?.trim() || '系统检测到该提醒尚未收到确认回执，请尽快处理。';
  const actionUrl = buildActionUrl(context.notification_id, context.trade_id);

  return {
    subject: `【待确认提醒】${title}`,
    bodyHtml: `
      <div style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.6;max-width:560px;margin:0 auto;padding:24px;">
        <h2 style="margin:0 0 12px;">${escapeHtml(title)}</h2>
        <p style="margin:0 0 12px;color:#475569;">${escapeHtml(body)}</p>
        <p style="margin:0 0 20px;color:#64748b;">这是第 ${escalationLevel} 次升级提醒。系统尚未收到你的确认回执。</p>
        <a href="${actionUrl}" style="display:inline-block;padding:12px 18px;background:#14532d;color:#fff;text-decoration:none;border-radius:10px;font-weight:700;">立即处理</a>
      </div>
    `.trim(),
  };
}

async function loadEscalationContexts(receiptIds: number[]): Promise<Map<number, ReceiptEscalationContextRow>> {
  if (receiptIds.length === 0) return new Map();

  const rows = await query<ReceiptEscalationContextRow>(
    `SELECT
       mr.id,
       u.email,
       n.title,
       n.body,
       mr.notification_id::text,
       mr.trade_id::text
     FROM message_receipts mr
     LEFT JOIN users u ON u.id = mr.user_id
     LEFT JOIN notifications n ON n.id = mr.notification_id
     WHERE mr.id = ANY($1::bigint[])`,
    [receiptIds],
  );

  return new Map(rows.map(row => [row.id, row]));
}

async function insertEscalationEmailQueueBatch(
  client: QueryExecutor,
  rows: EscalationEmailQueueRow[],
): Promise<void> {
  if (rows.length === 0) return;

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
    [JSON.stringify(rows.map((row) => ({
      user_id: row.userId,
      email: row.email,
      subject: row.subject,
      body_html: row.bodyHtml,
      priority: row.priority,
    })))],
  );
}

async function updateReceiptEscalationStatusBatch(
  client: QueryExecutor,
  rows: ReceiptEscalationStatusRow[],
): Promise<void> {
  if (rows.length === 0) return;

  await client.query(
    `UPDATE message_receipts AS mr
        SET last_sent_at = CASE
              WHEN input.mark_sent THEN now()
              ELSE mr.last_sent_at
            END,
            last_delivery_error = input.last_delivery_error,
            updated_at = now()
       FROM jsonb_to_recordset($1::jsonb) AS input(
         receipt_id bigint,
         mark_sent boolean,
         last_delivery_error text
       )
      WHERE mr.id = input.receipt_id`,
    [JSON.stringify(rows.map((row) => ({
      receipt_id: row.receiptId,
      mark_sent: row.markSent,
      last_delivery_error: row.lastDeliveryError,
    })))],
  );
}

export async function queueReceiptEscalations(receipts: ReceiptEscalationRow[]): Promise<{ queuedIds: string[]; missingEmailIds: string[] }> {
  if (receipts.length === 0) {
    return { queuedIds: [], missingEmailIds: [] };
  }

  const contexts = await loadEscalationContexts(receipts.map(item => item.id));
  const queuedIds: string[] = [];
  const missingEmailIds: string[] = [];
  const emailQueueRows: EscalationEmailQueueRow[] = [];
  const queuedReceiptUpdates: ReceiptEscalationStatusRow[] = [];
  const missingReceiptUpdates: ReceiptEscalationStatusRow[] = [];

  for (const receipt of receipts) {
    const context = contexts.get(receipt.id);
    if (!context?.email) {
      missingEmailIds.push(String(receipt.id));
      missingReceiptUpdates.push({
        receiptId: receipt.id,
        markSent: false,
        lastDeliveryError: 'escalation-email-missing',
      });
      continue;
    }

    const email = buildReceiptEscalationEmail(context, receipt.escalation_level);

    queuedIds.push(String(receipt.id));
    emailQueueRows.push({
      userId: receipt.user_id,
      email: context.email,
      subject: email.subject,
      bodyHtml: email.bodyHtml,
      priority: 1,
    });
    queuedReceiptUpdates.push({
      receiptId: receipt.id,
      markSent: true,
      lastDeliveryError: null,
    });
  }

  await transaction(async (client) => {
    await updateReceiptEscalationStatusBatch(client, missingReceiptUpdates);
    await insertEscalationEmailQueueBatch(client, emailQueueRows);
    await updateReceiptEscalationStatusBatch(client, queuedReceiptUpdates);
  });

  return { queuedIds, missingEmailIds };
}