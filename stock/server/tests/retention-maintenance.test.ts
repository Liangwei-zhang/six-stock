import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadRetentionMaintenance(options: {
  lockAcquired?: boolean;
  existingRelations?: string[];
  partitionsByTable?: Partial<Record<'notifications' | 'user_events' | 'message_receipts_archive', string[]>>;
  emailQueueDeleteCounts?: number[];
  messageOutboxDeleteCounts?: number[];
  messageReceiptArchiveCounts?: number[];
} = {}) {
  vi.resetModules();

  const queryCalls: Array<{ sql: string; params?: unknown[] }> = [];
  const existingRelations = new Set(options.existingRelations ?? []);
  const partitionsByTable = options.partitionsByTable ?? {};
  const emailQueueDeleteCounts = [...(options.emailQueueDeleteCounts ?? [0])];
  const messageOutboxDeleteCounts = [...(options.messageOutboxDeleteCounts ?? [0])];
  const messageReceiptArchiveCounts = [...(options.messageReceiptArchiveCounts ?? [0])];

  const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    queryCalls.push({ sql, params });

    if (sql.includes('FROM pg_inherits inh')) {
      const tableName = String(params?.[0] ?? '');
      return (partitionsByTable[tableName as 'notifications' | 'user_events' | 'message_receipts_archive'] ?? []).map((partition_name) => ({
        partition_name,
      }));
    }

    if (sql.includes('DELETE FROM email_queue')) {
      const count = emailQueueDeleteCounts.length > 0 ? emailQueueDeleteCounts.shift() ?? 0 : 0;
      return Array.from({ length: count }, (_, index) => ({ id: index + 1 }));
    }

    if (sql.includes('DELETE FROM message_outbox')) {
      const count = messageOutboxDeleteCounts.length > 0 ? messageOutboxDeleteCounts.shift() ?? 0 : 0;
      return Array.from({ length: count }, (_, index) => ({ id: index + 1 }));
    }

    if (sql.includes('INSERT INTO message_receipts_archive')) {
      const count = messageReceiptArchiveCounts.length > 0 ? messageReceiptArchiveCounts.shift() ?? 0 : 0;
      return Array.from({ length: count }, (_, index) => ({ id: index + 1 }));
    }

    return [];
  });

  const mockQueryOne = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes('pg_try_advisory_lock')) {
      return { acquired: options.lockAcquired ?? true };
    }

    if (sql.includes('to_regclass')) {
      const relationName = String(params?.[0] ?? '');
      return { relation_name: existingRelations.has(relationName) ? relationName : null };
    }

    return null;
  });

  vi.doMock('../db/pool.js', () => ({
    query: mockQuery,
    queryOne: mockQueryOne,
  }));
  vi.doMock('../core/config.js', () => ({
    config: {
      RETENTION_PARTITION_MONTHS_AHEAD: 2,
      RETENTION_CLEANUP_BATCH_SIZE: 1000,
      RETENTION_EMAIL_QUEUE_RETENTION_DAYS: 90,
      RETENTION_MESSAGE_OUTBOX_RETENTION_DAYS: 30,
      RETENTION_MESSAGE_RECEIPT_ARCHIVE_DAYS: 60,
      RETENTION_NOTIFICATION_PARTITION_RETENTION_MONTHS: 2,
      RETENTION_USER_EVENT_PARTITION_RETENTION_MONTHS: 2,
    },
  }));

  const mod = await import('../services/retentionMaintenance.js');
  return { ...mod, mockQuery, mockQueryOne, queryCalls };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../db/pool.js');
  vi.doUnmock('../core/config.js');
});

describe('retention-maintenance', () => {
  it('creates missing future partitions and drains terminal-state cleanup batches under the advisory lock', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-02T12:00:00Z'));

    const { runRetentionMaintenance, mockQueryOne, queryCalls } = await loadRetentionMaintenance({
      existingRelations: ['notifications_2026_04', 'user_events_2026_04', 'message_receipts_archive_2026_04'],
      partitionsByTable: {
        notifications: ['notifications_2026_01', 'notifications_2026_02', 'notifications_2026_03', 'notifications_2026_04', 'notifications_default'],
        user_events: ['user_events_2026_01', 'user_events_2026_02', 'user_events_2026_03', 'user_events_2026_04', 'user_events_default'],
        message_receipts_archive: [
          'message_receipts_archive_2026_03',
          'message_receipts_archive_2026_04',
          'message_receipts_archive_default',
        ],
      },
      emailQueueDeleteCounts: [1000, 240],
      messageOutboxDeleteCounts: [600],
      messageReceiptArchiveCounts: [1000, 180],
    });

    await expect(runRetentionMaintenance()).resolves.toEqual({
      lockAcquired: true,
      emailQueueDeleted: 1240,
      messageOutboxDeleted: 600,
      messageReceiptsArchived: 1180,
      notificationPartitionsCreated: ['notifications_2026_05', 'notifications_2026_06'],
      userEventPartitionsCreated: ['user_events_2026_05', 'user_events_2026_06'],
      messageReceiptArchivePartitionsCreated: ['message_receipts_archive_2026_05', 'message_receipts_archive_2026_06'],
      notificationPartitionsDropped: ['notifications_2026_01', 'notifications_2026_02'],
      userEventPartitionsDropped: ['user_events_2026_01', 'user_events_2026_02'],
    });

    expect(
      mockQueryOne.mock.calls.some(([sql]) => String(sql).includes('pg_try_advisory_lock')),
    ).toBe(true);

    const createPartitionCalls = queryCalls.filter((call) => call.sql.includes('CREATE TABLE'));
    expect(createPartitionCalls).toHaveLength(6);
    expect(
      createPartitionCalls.some((call) => call.sql.includes('CREATE TABLE notifications_2026_05 PARTITION OF notifications')),
    ).toBe(true);
    expect(
      createPartitionCalls.some((call) => call.sql.includes('CREATE TABLE notifications_2026_06 PARTITION OF notifications')),
    ).toBe(true);
    expect(
      createPartitionCalls.some((call) => call.sql.includes('CREATE TABLE user_events_2026_05 PARTITION OF user_events')),
    ).toBe(true);
    expect(
      createPartitionCalls.some((call) => call.sql.includes('CREATE TABLE user_events_2026_06 PARTITION OF user_events')),
    ).toBe(true);
    expect(
      createPartitionCalls.some((call) => call.sql.includes('CREATE TABLE message_receipts_archive_2026_05 PARTITION OF message_receipts_archive')),
    ).toBe(true);
    expect(
      createPartitionCalls.some((call) => call.sql.includes('CREATE TABLE message_receipts_archive_2026_06 PARTITION OF message_receipts_archive')),
    ).toBe(true);
    const dropPartitionCalls = queryCalls.filter((call) => call.sql.includes('DROP TABLE IF EXISTS'));
    expect(dropPartitionCalls).toHaveLength(4);
    expect(dropPartitionCalls.some((call) => call.sql.includes('DROP TABLE IF EXISTS notifications_2026_01'))).toBe(true);
    expect(dropPartitionCalls.some((call) => call.sql.includes('DROP TABLE IF EXISTS notifications_2026_02'))).toBe(true);
    expect(dropPartitionCalls.some((call) => call.sql.includes('DROP TABLE IF EXISTS user_events_2026_01'))).toBe(true);
    expect(dropPartitionCalls.some((call) => call.sql.includes('DROP TABLE IF EXISTS user_events_2026_02'))).toBe(true);
    expect(queryCalls.some((call) => call.sql.includes('pg_advisory_unlock'))).toBe(true);
  });

  it('returns an empty summary when another instance already holds the maintenance lock', async () => {
    const { runRetentionMaintenance, queryCalls } = await loadRetentionMaintenance({
      lockAcquired: false,
    });

    await expect(runRetentionMaintenance()).resolves.toEqual({
      lockAcquired: false,
      emailQueueDeleted: 0,
      messageOutboxDeleted: 0,
      messageReceiptsArchived: 0,
      notificationPartitionsCreated: [],
      userEventPartitionsCreated: [],
      messageReceiptArchivePartitionsCreated: [],
      notificationPartitionsDropped: [],
      userEventPartitionsDropped: [],
    });

    expect(queryCalls).toEqual([]);
  });
});