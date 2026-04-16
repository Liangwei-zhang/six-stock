import { query } from './db/pool.js';
import { config } from './core/config.js';
import { publishRuntimeHeartbeat, type RuntimeHeartbeatUpdate, type RuntimeWorkerState } from './core/runtimeHeartbeat.js';
import { queueReceiptEscalations, type ReceiptEscalationRow } from './services/receiptEscalationService.js';

const ESCALATION_BATCH_SIZE = Math.max(1, config.RECEIPT_ESCALATION_BATCH_SIZE);
const ESCALATION_POLL_INTERVAL_MS = Math.max(1000, config.RECEIPT_ESCALATION_POLL_INTERVAL_MS);
const ESCALATION_DRAIN_INTERVAL_MS = 250;
const HEARTBEAT_WORKER = 'receipt_escalation_worker';
const WORKER_ID = `receipt_escalation_worker_${process.pid}`;

let running = false;
let consecutiveErrors = 0;

interface ReceiptEscalationBatchSummary {
  claimedCount: number;
}

function nextReceiptEscalationDelayMs(claimedCount: number): number {
  return claimedCount > 0 ? ESCALATION_DRAIN_INTERVAL_MS : ESCALATION_POLL_INTERVAL_MS;
}

async function publishReceiptWorkerHeartbeat(
  state: RuntimeWorkerState,
  overrides: Partial<RuntimeHeartbeatUpdate> = {},
): Promise<void> {
  await publishRuntimeHeartbeat(HEARTBEAT_WORKER, {
    ...overrides,
    workerId: WORKER_ID,
    state,
    pollIntervalMs: ESCALATION_POLL_INTERVAL_MS,
    consecutiveErrors,
  });
}

async function claimDueReceiptBatch(): Promise<ReceiptEscalationRow[]> {
  return query<ReceiptEscalationRow>(
    `UPDATE message_receipts mr
        SET escalation_level = mr.escalation_level + 1,
            last_escalated_at = now(),
            manual_follow_up_status = CASE
              WHEN mr.manual_follow_up_status IN ('claimed'::receipt_follow_up_status, 'resolved'::receipt_follow_up_status) THEN mr.manual_follow_up_status
              ELSE 'pending'::receipt_follow_up_status
            END,
            manual_follow_up_updated_at = CASE
              WHEN mr.manual_follow_up_status IN ('none'::receipt_follow_up_status, 'pending'::receipt_follow_up_status) THEN now()
              ELSE mr.manual_follow_up_updated_at
            END,
            last_delivery_status = 'escalated',
            last_delivery_channel = 'email',
            updated_at = now()
      WHERE mr.id IN (
        SELECT id
        FROM message_receipts
        WHERE ack_required = true
          AND acknowledged_at IS NULL
          AND ack_deadline_at IS NOT NULL
          AND ack_deadline_at <= now()
          AND (last_escalated_at IS NULL OR last_escalated_at < ack_deadline_at)
        ORDER BY ack_deadline_at ASC, id ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING mr.id, mr.notification_id::text, mr.user_id::text, mr.trade_id::text, mr.source_system, mr.escalation_level`,
    [ESCALATION_BATCH_SIZE],
  );
}

export async function processReceiptEscalationBatch(): Promise<ReceiptEscalationBatchSummary> {
  const dueReceipts = await claimDueReceiptBatch();
  if (dueReceipts.length === 0) {
    return { claimedCount: 0 };
  }
  await queueReceiptEscalations(dueReceipts);
  return { claimedCount: dueReceipts.length };
}

export async function startReceiptEscalationWorker(): Promise<void> {
  if (running) return;
  running = true;
  console.log('📨 Receipt Escalation Worker 啟動');
  await publishReceiptWorkerHeartbeat('starting', {
    details: { batchSize: ESCALATION_BATCH_SIZE },
  });

  const loop = async () => {
    if (!running) return;
    const startedAt = Date.now();
    try {
      await publishReceiptWorkerHeartbeat('processing', {
        lastStartedAt: new Date(startedAt).toISOString(),
        details: { batchSize: ESCALATION_BATCH_SIZE },
      });
      const summary = await processReceiptEscalationBatch();
      consecutiveErrors = 0;
      await publishReceiptWorkerHeartbeat('idle', {
        lastStartedAt: new Date(startedAt).toISOString(),
        lastFinishedAt: new Date().toISOString(),
        lastDurationMs: Date.now() - startedAt,
        lastError: null,
        details: summary,
      });
      setTimeout(loop, nextReceiptEscalationDelayMs(summary.claimedCount));
      return;
    } catch (error) {
      consecutiveErrors++;
      console.error('[ReceiptEscalationWorker] 升級批次處理失敗：', (error as Error).message);
      await publishReceiptWorkerHeartbeat('error', {
        lastStartedAt: new Date(startedAt).toISOString(),
        lastFinishedAt: new Date().toISOString(),
        lastDurationMs: Date.now() - startedAt,
        lastError: error instanceof Error ? error.message : 'unknown-receipt-escalation-worker-error',
        details: { batchSize: ESCALATION_BATCH_SIZE },
      });
      setTimeout(loop, ESCALATION_POLL_INTERVAL_MS);
      return;
    }
  };

  void loop();

  const shutdown = () => {
    running = false;
    void publishReceiptWorkerHeartbeat('stopping', {
      lastFinishedAt: new Date().toISOString(),
    });
    console.log('📨 Receipt Escalation Worker 關閉');
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (process.argv[1]?.endsWith('receipt-escalation-worker.ts') || process.argv[1]?.endsWith('receipt-escalation-worker.js')) {
  import('./db/pool.js').then(() => startReceiptEscalationWorker());
}