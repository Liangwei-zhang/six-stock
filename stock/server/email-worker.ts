import { query } from './db/pool.js';
import { config } from './core/config.js';
import { publishRuntimeHeartbeat, type RuntimeHeartbeatUpdate, type RuntimeWorkerState } from './core/runtimeHeartbeat.js';
import { sendEmail } from './services/emailService.js';

const BATCH_SIZE = Math.max(1, config.EMAIL_WORKER_BATCH_SIZE);
const POLL_INTERVAL_MS = Math.max(100, config.EMAIL_WORKER_POLL_INTERVAL_MS);
const DRAIN_INTERVAL_MS = 25;
const HEARTBEAT_WORKER = 'email_worker';
const WORKER_ID = `email_worker_${process.pid}`;

let running = false;
let consecutiveErrors = 0;

interface EmailQueueRow {
  id: number;
  user_id: string;
  email: string;
  subject: string;
  body_html: string;
  priority: number;
  attempts: number;
  max_attempts: number;
}

interface EmailQueueUpdate {
  id: number;
  status: 'sent' | 'pending' | 'failed';
  attempts: number;
  error: string | null;
}

export interface EmailBatchSummary {
  claimedCount: number;
  sentCount: number;
  retryCount: number;
  failedCount: number;
}

function nextEmailWorkerDelayMs(claimedCount: number): number {
  return claimedCount > 0 ? DRAIN_INTERVAL_MS : POLL_INTERVAL_MS;
}

async function publishEmailWorkerHeartbeat(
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

async function finalizeEmailQueueBatch(rows: EmailQueueUpdate[]): Promise<void> {
  if (rows.length === 0) return;

  await query(
    `UPDATE email_queue AS eq
        SET status = input.status::email_status,
            attempts = input.attempts,
            error = input.error,
            sent_at = CASE WHEN input.status::email_status = 'sent' THEN now() ELSE eq.sent_at END,
            locked_by = NULL,
            locked_at = NULL
       FROM jsonb_to_recordset($1::jsonb) AS input(
         id bigint,
         status text,
         attempts smallint,
         error text
       )
      WHERE eq.id = input.id`,
    [JSON.stringify(rows)],
  );
}

/** 消費 email_queue，批量發送郵件 */
export async function processEmailBatch(): Promise<EmailBatchSummary> {
  // 原子性鎖定一批待發郵件（SKIP LOCKED 防止多進程重複取）
  const emails = await query<EmailQueueRow>(
    `UPDATE email_queue SET status = 'sending', locked_by = $1, locked_at = now()
     WHERE id IN (
       SELECT id FROM email_queue
       WHERE status = 'pending'
       ORDER BY priority, created_at
       LIMIT $2
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, user_id, email, subject, body_html, priority, attempts, max_attempts`,
    [WORKER_ID, BATCH_SIZE]
  );

  if (emails.length === 0) {
    return {
      claimedCount: 0,
      sentCount: 0,
      retryCount: 0,
      failedCount: 0,
    };
  }

  const results = await Promise.all(
    emails.map(async (mail) => {
      try {
        await sendEmail({
          to: mail.email,
          subject: mail.subject,
          html: mail.body_html,
        });
        return {
          id: mail.id,
          status: 'sent',
          attempts: mail.attempts,
          error: null,
        } satisfies EmailQueueUpdate;
      } catch (err) {
        const attempts = mail.attempts + 1;
        const newStatus = attempts >= mail.max_attempts ? 'failed' : 'pending';
        return {
          id: mail.id,
          status: newStatus,
          attempts,
          error: (err as Error).message,
        } satisfies EmailQueueUpdate;
      }
    })
  );

  await finalizeEmailQueueBatch(results);

  return {
    claimedCount: emails.length,
    sentCount: results.filter((row) => row.status === 'sent').length,
    retryCount: results.filter((row) => row.status === 'pending').length,
    failedCount: results.filter((row) => row.status === 'failed').length,
  };
}

/** 清理卡死的 sending 狀態（超過 5 分鐘未完成）*/
async function releaseStaleLocks(): Promise<void> {
  await query(
    `UPDATE email_queue SET status = 'pending', locked_by = NULL, locked_at = NULL
     WHERE status = 'sending'
       AND locked_at < now() - interval '5 minutes'`
  );
}

/** 啟動 Email Worker */
export async function startEmailWorker(): Promise<void> {
  if (running) return;
  running = true;
  console.log(`📬 Email Worker 啟動 [${WORKER_ID}]`);
  await publishEmailWorkerHeartbeat('starting', {
    details: { batchSize: BATCH_SIZE },
  });

  // 每 5 分鐘清理一次卡死鎖
  const cleanupInterval = setInterval(releaseStaleLocks, 5 * 60 * 1000);

  const loop = async () => {
    if (!running) return;
    const startedAt = Date.now();
    try {
      await publishEmailWorkerHeartbeat('processing', {
        lastStartedAt: new Date(startedAt).toISOString(),
        details: { batchSize: BATCH_SIZE },
      });
      const summary = await processEmailBatch();
      consecutiveErrors = 0;
      await publishEmailWorkerHeartbeat('idle', {
        lastStartedAt: new Date(startedAt).toISOString(),
        lastFinishedAt: new Date().toISOString(),
        lastDurationMs: Date.now() - startedAt,
        lastError: null,
        details: summary,
      });
      setTimeout(loop, nextEmailWorkerDelayMs(summary.claimedCount));
      return;
    } catch (err) {
      consecutiveErrors++;
      console.error('[EmailWorker] 批次處理失敗：', (err as Error).message);
      await publishEmailWorkerHeartbeat('error', {
        lastStartedAt: new Date(startedAt).toISOString(),
        lastFinishedAt: new Date().toISOString(),
        lastDurationMs: Date.now() - startedAt,
        lastError: err instanceof Error ? err.message : 'unknown-email-worker-error',
        details: { batchSize: BATCH_SIZE },
      });
      setTimeout(loop, POLL_INTERVAL_MS);
      return;
    }
  };

  void loop();

  // 優雅關閉
  const shutdown = () => {
    running = false;
    clearInterval(cleanupInterval);
    void publishEmailWorkerHeartbeat('stopping', {
      lastFinishedAt: new Date().toISOString(),
    });
    console.log('📬 Email Worker 關閉');
    // 不直接 process.exit，避免在 API 進程內殺死整個進程（REL-01 由 api.ts 統一關閉）
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

// 若直接執行此文件則啟動 worker
if (process.argv[1]?.endsWith('email-worker.ts') || process.argv[1]?.endsWith('email-worker.js')) {
  import('./db/pool.js').then(() => startEmailWorker());
}
