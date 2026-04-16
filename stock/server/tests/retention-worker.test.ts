import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadRetentionWorker(summary = {
  lockAcquired: true,
  emailQueueDeleted: 12,
  messageOutboxDeleted: 4,
  messageReceiptsArchived: 8,
  notificationPartitionsCreated: ['notifications_2026_05'],
  userEventPartitionsCreated: ['user_events_2026_05'],
  messageReceiptArchivePartitionsCreated: ['message_receipts_archive_2026_05'],
  notificationPartitionsDropped: ['notifications_2025_12'],
  userEventPartitionsDropped: ['user_events_2025_12'],
}) {
  vi.resetModules();

  const publishRuntimeHeartbeat = vi.fn(async () => undefined);
  const runRetentionMaintenance = vi.fn(async () => summary);

  vi.doMock('../services/retentionMaintenance.js', () => ({
    runRetentionMaintenance,
  }));
  vi.doMock('../core/runtimeHeartbeat.js', () => ({
    publishRuntimeHeartbeat,
  }));
  vi.doMock('../core/config.js', () => ({
    config: {
      RETENTION_WORKER_POLL_INTERVAL_MS: 3_600_000,
      RETENTION_CLEANUP_BATCH_SIZE: 1000,
    },
  }));

  const mod = await import('../retention-worker.js');
  return { ...mod, publishRuntimeHeartbeat, runRetentionMaintenance };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../services/retentionMaintenance.js');
  vi.doUnmock('../core/runtimeHeartbeat.js');
  vi.doUnmock('../core/config.js');
});

describe('retention-worker', () => {
  it('publishes heartbeat updates while running one maintenance loop', async () => {
    vi.spyOn(process, 'once').mockImplementation((_event, _listener) => process);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(global, 'setTimeout').mockImplementation(() => ({}) as ReturnType<typeof setTimeout>);

    const { startRetentionWorker, publishRuntimeHeartbeat, runRetentionMaintenance } = await loadRetentionWorker();

    await startRetentionWorker();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(runRetentionMaintenance).toHaveBeenCalledTimes(1);
    expect(publishRuntimeHeartbeat).toHaveBeenNthCalledWith(
      1,
      'retention_worker',
      expect.objectContaining({
        workerId: expect.stringMatching(/^retention_worker_/),
        state: 'starting',
        details: {
          pollIntervalMs: 3_600_000,
          cleanupBatchSize: 1000,
        },
      }),
    );
    expect(publishRuntimeHeartbeat).toHaveBeenNthCalledWith(
      2,
      'retention_worker',
      expect.objectContaining({
        workerId: expect.stringMatching(/^retention_worker_/),
        state: 'processing',
      }),
    );
    expect(publishRuntimeHeartbeat).toHaveBeenNthCalledWith(
      3,
      'retention_worker',
      expect.objectContaining({
        workerId: expect.stringMatching(/^retention_worker_/),
        state: 'idle',
        details: {
          lockAcquired: true,
          emailQueueDeleted: 12,
          messageOutboxDeleted: 4,
          messageReceiptsArchived: 8,
          notificationPartitionsCreated: ['notifications_2026_05'],
          userEventPartitionsCreated: ['user_events_2026_05'],
          messageReceiptArchivePartitionsCreated: ['message_receipts_archive_2026_05'],
          notificationPartitionsDropped: ['notifications_2025_12'],
          userEventPartitionsDropped: ['user_events_2025_12'],
        },
      }),
    );
  });
});