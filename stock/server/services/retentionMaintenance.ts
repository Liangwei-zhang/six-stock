import { config } from '../core/config.js';
import { query, queryOne } from '../db/pool.js';

const RETENTION_ADVISORY_LOCK_KEY = 4_202_604;
const MAX_CLEANUP_PASSES = 20;
const PARTITIONED_TABLES = ['notifications', 'user_events', 'message_receipts_archive'] as const;

type PartitionedTableName = typeof PARTITIONED_TABLES[number];

export interface RetentionMaintenanceSummary {
  lockAcquired: boolean;
  emailQueueDeleted: number;
  messageOutboxDeleted: number;
  messageReceiptsArchived: number;
  notificationPartitionsCreated: string[];
  userEventPartitionsCreated: string[];
  messageReceiptArchivePartitionsCreated: string[];
  notificationPartitionsDropped: string[];
  userEventPartitionsDropped: string[];
}

function clampNonNegativeInteger(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function monthStartUtc(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function addUtcMonths(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
}

function formatPartitionSuffix(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}_${month}`;
}

function formatPartitionBoundary(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

async function ensureMonthlyPartitions(
  tableName: PartitionedTableName,
  monthsAhead: number,
): Promise<string[]> {
  const created: string[] = [];
  const currentMonth = monthStartUtc(new Date());

  for (let offset = 0; offset <= monthsAhead; offset++) {
    const rangeStart = addUtcMonths(currentMonth, offset);
    const rangeEnd = addUtcMonths(rangeStart, 1);
    const partitionName = `${tableName}_${formatPartitionSuffix(rangeStart)}`;

    const existing = await queryOne<{ relation_name: string | null }>(
      'SELECT to_regclass($1) AS relation_name',
      [partitionName],
    );
    if (existing?.relation_name) continue;

    await query(
      `CREATE TABLE ${partitionName} PARTITION OF ${tableName}
       FOR VALUES FROM ('${formatPartitionBoundary(rangeStart)}') TO ('${formatPartitionBoundary(rangeEnd)}')`,
    );
    created.push(partitionName);
  }

  return created;
}

async function listMonthlyPartitions(tableName: PartitionedTableName): Promise<string[]> {
  const rows = await query<{ partition_name: string }>(
    `SELECT child.relname AS partition_name
       FROM pg_inherits inh
       JOIN pg_class parent ON parent.oid = inh.inhparent
       JOIN pg_class child ON child.oid = inh.inhrelid
       JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
      WHERE parent.relname = $1
        AND child_ns.nspname = current_schema()
      ORDER BY child.relname ASC`,
    [tableName],
  );

  return rows.map((row) => row.partition_name);
}

function parseMonthlyPartitionDate(tableName: PartitionedTableName, partitionName: string): Date | null {
  const match = new RegExp(`^${tableName}_(\\d{4})_(\\d{2})$`).exec(partitionName);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return null;
  }

  return new Date(Date.UTC(year, month - 1, 1));
}

async function dropExpiredMonthlyPartitions(
  tableName: PartitionedTableName,
  retentionMonths: number,
): Promise<string[]> {
  if (retentionMonths <= 0) return [];

  const dropped: string[] = [];
  const currentMonth = monthStartUtc(new Date());
  const cutoffMonth = addUtcMonths(currentMonth, -(retentionMonths - 1));
  const partitions = await listMonthlyPartitions(tableName);

  for (const partitionName of partitions) {
    const partitionMonth = parseMonthlyPartitionDate(tableName, partitionName);
    if (!partitionMonth) continue;
    if (partitionMonth >= cutoffMonth) continue;

    await query(`DROP TABLE IF EXISTS ${partitionName}`);
    dropped.push(partitionName);
  }

  return dropped;
}

async function deleteTerminalEmailQueueBatch(retentionDays: number, batchSize: number): Promise<number> {
  const rows = await query<{ id: number }>(
    `WITH doomed AS (
       SELECT id
       FROM email_queue
       WHERE status IN ('sent', 'failed')
         AND COALESCE(sent_at, created_at) < now() - make_interval(days => $1::int)
       ORDER BY COALESCE(sent_at, created_at) ASC, id ASC
       LIMIT $2
     )
     DELETE FROM email_queue eq
      USING doomed
      WHERE eq.id = doomed.id
      RETURNING eq.id`,
    [retentionDays, batchSize],
  );

  return rows.length;
}

async function deleteTerminalMessageOutboxBatch(retentionDays: number, batchSize: number): Promise<number> {
  const rows = await query<{ id: number }>(
    `WITH doomed AS (
       SELECT id
       FROM message_outbox
       WHERE status IN ('shadowed', 'processed', 'failed')
         AND COALESCE(processed_at, created_at) < now() - make_interval(days => $1::int)
       ORDER BY COALESCE(processed_at, created_at) ASC, id ASC
       LIMIT $2
     )
     DELETE FROM message_outbox mo
      USING doomed
      WHERE mo.id = doomed.id
      RETURNING mo.id`,
    [retentionDays, batchSize],
  );

  return rows.length;
}

async function archiveTerminalMessageReceiptsBatch(retentionDays: number, batchSize: number): Promise<number> {
  const rows = await query<{ id: number }>(
    `WITH eligible AS (
       SELECT mr.id
       FROM message_receipts mr
       WHERE mr.last_delivery_status IN ('sent', 'stored', 'failed', 'escalated')
         AND (mr.ack_required = false OR mr.acknowledged_at IS NOT NULL)
         AND mr.manual_follow_up_status IN ('none'::receipt_follow_up_status, 'resolved'::receipt_follow_up_status)
         AND COALESCE(mr.acknowledged_at, mr.opened_at, mr.last_sent_at, mr.created_at) < now() - make_interval(days => $1::int)
       ORDER BY COALESCE(mr.acknowledged_at, mr.opened_at, mr.last_sent_at, mr.created_at) ASC, mr.id ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED
     ),
     moved AS (
       DELETE FROM message_receipts mr
       USING eligible
       WHERE mr.id = eligible.id
       RETURNING
         mr.id,
         mr.notification_id,
         mr.user_id,
         mr.signal_id,
         mr.trade_id,
         mr.source_system,
         mr.message_type,
         mr.channels,
         mr.ack_required,
         mr.ack_deadline_at,
         mr.opened_at,
         mr.acknowledged_at,
         mr.manual_follow_up_status,
         mr.manual_follow_up_assignee,
         mr.manual_follow_up_claimed_at,
         mr.manual_follow_up_note,
         mr.manual_follow_up_updated_at,
         mr.last_delivery_channel,
         mr.last_delivery_status,
         mr.last_delivery_error,
         mr.last_sent_at,
         mr.escalation_level,
         mr.last_escalated_at,
         mr.created_at,
         mr.updated_at
     )
     INSERT INTO message_receipts_archive (
       id,
       notification_id,
       user_id,
       signal_id,
       trade_id,
       source_system,
       message_type,
       channels,
       ack_required,
       ack_deadline_at,
       opened_at,
       acknowledged_at,
       manual_follow_up_status,
       manual_follow_up_assignee,
       manual_follow_up_claimed_at,
       manual_follow_up_note,
       manual_follow_up_updated_at,
       last_delivery_channel,
       last_delivery_status,
       last_delivery_error,
       last_sent_at,
       escalation_level,
       last_escalated_at,
       created_at,
       updated_at,
       archived_at
     )
     SELECT
       id,
       notification_id,
       user_id,
       signal_id,
       trade_id,
       source_system,
       message_type,
       channels,
       ack_required,
       ack_deadline_at,
       opened_at,
       acknowledged_at,
       manual_follow_up_status,
       manual_follow_up_assignee,
       manual_follow_up_claimed_at,
       manual_follow_up_note,
       manual_follow_up_updated_at,
       last_delivery_channel,
       last_delivery_status,
       last_delivery_error,
       last_sent_at,
       escalation_level,
       last_escalated_at,
       created_at,
       updated_at,
       now()
     FROM moved
     RETURNING id`,
    [retentionDays, batchSize],
  );

  return rows.length;
}

async function drainCleanupBatches(
  deleter: (retentionDays: number, batchSize: number) => Promise<number>,
  retentionDays: number,
  batchSize: number,
): Promise<number> {
  let totalDeleted = 0;

  for (let pass = 0; pass < MAX_CLEANUP_PASSES; pass++) {
    const deletedCount = await deleter(retentionDays, batchSize);
    totalDeleted += deletedCount;
    if (deletedCount < batchSize) break;
  }

  return totalDeleted;
}

async function withRetentionLock<T>(fn: () => Promise<T>): Promise<T | null> {
  const lock = await queryOne<{ acquired: boolean }>(
    'SELECT pg_try_advisory_lock($1) AS acquired',
    [RETENTION_ADVISORY_LOCK_KEY],
  );
  if (!lock?.acquired) return null;

  try {
    return await fn();
  } finally {
    await query('SELECT pg_advisory_unlock($1)', [RETENTION_ADVISORY_LOCK_KEY]);
  }
}

export async function runRetentionMaintenance(): Promise<RetentionMaintenanceSummary> {
  const partitionMonthsAhead = clampNonNegativeInteger(config.RETENTION_PARTITION_MONTHS_AHEAD, 3);
  const cleanupBatchSize = Math.max(1, clampNonNegativeInteger(config.RETENTION_CLEANUP_BATCH_SIZE, 1000));
  const emailQueueRetentionDays = Math.max(1, clampNonNegativeInteger(config.RETENTION_EMAIL_QUEUE_RETENTION_DAYS, 90));
  const messageOutboxRetentionDays = Math.max(1, clampNonNegativeInteger(config.RETENTION_MESSAGE_OUTBOX_RETENTION_DAYS, 30));
  const messageReceiptArchiveDays = clampNonNegativeInteger(config.RETENTION_MESSAGE_RECEIPT_ARCHIVE_DAYS, 0);
  const notificationPartitionRetentionMonths = clampNonNegativeInteger(
    config.RETENTION_NOTIFICATION_PARTITION_RETENTION_MONTHS,
    0,
  );
  const userEventPartitionRetentionMonths = clampNonNegativeInteger(
    config.RETENTION_USER_EVENT_PARTITION_RETENTION_MONTHS,
    0,
  );

  const result = await withRetentionLock(async () => {
    const notificationPartitionsCreated = await ensureMonthlyPartitions('notifications', partitionMonthsAhead);
    const userEventPartitionsCreated = await ensureMonthlyPartitions('user_events', partitionMonthsAhead);
    const messageReceiptArchivePartitionsCreated = await ensureMonthlyPartitions('message_receipts_archive', partitionMonthsAhead);
    const notificationPartitionsDropped = await dropExpiredMonthlyPartitions(
      'notifications',
      notificationPartitionRetentionMonths,
    );
    const userEventPartitionsDropped = await dropExpiredMonthlyPartitions(
      'user_events',
      userEventPartitionRetentionMonths,
    );
    const [emailQueueDeleted, messageOutboxDeleted, messageReceiptsArchived] = await Promise.all([
      drainCleanupBatches(deleteTerminalEmailQueueBatch, emailQueueRetentionDays, cleanupBatchSize),
      drainCleanupBatches(deleteTerminalMessageOutboxBatch, messageOutboxRetentionDays, cleanupBatchSize),
      messageReceiptArchiveDays > 0
        ? drainCleanupBatches(archiveTerminalMessageReceiptsBatch, messageReceiptArchiveDays, cleanupBatchSize)
        : Promise.resolve(0),
    ]);

    return {
      lockAcquired: true,
      emailQueueDeleted,
      messageOutboxDeleted,
      messageReceiptsArchived,
      notificationPartitionsCreated,
      userEventPartitionsCreated,
      messageReceiptArchivePartitionsCreated,
      notificationPartitionsDropped,
      userEventPartitionsDropped,
    } satisfies RetentionMaintenanceSummary;
  });

  return result ?? {
    lockAcquired: false,
    emailQueueDeleted: 0,
    messageOutboxDeleted: 0,
    messageReceiptsArchived: 0,
    notificationPartitionsCreated: [],
    userEventPartitionsCreated: [],
    messageReceiptArchivePartitionsCreated: [],
    notificationPartitionsDropped: [],
    userEventPartitionsDropped: [],
  };
}