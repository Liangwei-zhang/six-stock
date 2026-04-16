import { config } from './core/config.js';
import { publishRuntimeHeartbeat, type RuntimeHeartbeatUpdate, type RuntimeWorkerState } from './core/runtimeHeartbeat.js';
import { runRetentionMaintenance, type RetentionMaintenanceSummary } from './services/retentionMaintenance.js';

const POLL_INTERVAL_MS = Math.max(60_000, config.RETENTION_WORKER_POLL_INTERVAL_MS);
const DRAIN_INTERVAL_MS = 5_000;
const HEARTBEAT_WORKER = 'retention_worker';
const WORKER_ID = `retention_worker_${process.pid}`;

let running = false;
let consecutiveErrors = 0;

function nextRetentionWorkerDelayMs(summary: RetentionMaintenanceSummary): number {
  if (summary.emailQueueDeleted > 0) return DRAIN_INTERVAL_MS;
  if (summary.messageOutboxDeleted > 0) return DRAIN_INTERVAL_MS;
  if (summary.messageReceiptsArchived > 0) return DRAIN_INTERVAL_MS;
  if (summary.notificationPartitionsCreated.length > 0) return DRAIN_INTERVAL_MS;
  if (summary.userEventPartitionsCreated.length > 0) return DRAIN_INTERVAL_MS;
  if (summary.notificationPartitionsDropped.length > 0) return DRAIN_INTERVAL_MS;
  if (summary.userEventPartitionsDropped.length > 0) return DRAIN_INTERVAL_MS;
  return POLL_INTERVAL_MS;
}

async function publishRetentionWorkerHeartbeat(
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

export async function processRetentionMaintenanceBatch(): Promise<RetentionMaintenanceSummary> {
  return runRetentionMaintenance();
}

export async function startRetentionWorker(): Promise<void> {
  if (running) return;
  running = true;
  console.log(`🧹 Retention Worker 啟動 [${WORKER_ID}]`);
  await publishRetentionWorkerHeartbeat('starting', {
    details: {
      pollIntervalMs: POLL_INTERVAL_MS,
      cleanupBatchSize: config.RETENTION_CLEANUP_BATCH_SIZE,
    },
  });

  const loop = async () => {
    if (!running) return;
    const startedAt = Date.now();

    try {
      await publishRetentionWorkerHeartbeat('processing', {
        lastStartedAt: new Date(startedAt).toISOString(),
        details: {
          pollIntervalMs: POLL_INTERVAL_MS,
          cleanupBatchSize: config.RETENTION_CLEANUP_BATCH_SIZE,
        },
      });

      const summary = await processRetentionMaintenanceBatch();
      consecutiveErrors = 0;

      await publishRetentionWorkerHeartbeat('idle', {
        lastStartedAt: new Date(startedAt).toISOString(),
        lastFinishedAt: new Date().toISOString(),
        lastDurationMs: Date.now() - startedAt,
        lastError: null,
        details: summary,
      });

      setTimeout(loop, nextRetentionWorkerDelayMs(summary));
      return;
    } catch (error) {
      consecutiveErrors++;
      console.error('[RetentionWorker] 維護批次處理失敗：', (error as Error).message);
      await publishRetentionWorkerHeartbeat('error', {
        lastStartedAt: new Date(startedAt).toISOString(),
        lastFinishedAt: new Date().toISOString(),
        lastDurationMs: Date.now() - startedAt,
        lastError: error instanceof Error ? error.message : 'unknown-retention-worker-error',
        details: {
          pollIntervalMs: POLL_INTERVAL_MS,
          cleanupBatchSize: config.RETENTION_CLEANUP_BATCH_SIZE,
        },
      });
      setTimeout(loop, POLL_INTERVAL_MS);
      return;
    }
  };

  void loop();

  const shutdown = () => {
    running = false;
    void publishRetentionWorkerHeartbeat('stopping', {
      lastFinishedAt: new Date().toISOString(),
    });
    console.log('🧹 Retention Worker 關閉');
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (process.argv[1]?.endsWith('retention-worker.ts') || process.argv[1]?.endsWith('retention-worker.js')) {
  import('./db/pool.js').then(() => startRetentionWorker());
}