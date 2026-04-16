import { config } from './core/config.js';
import { processTradingAgentsPollingBatch } from './services/tradingAgentsPolling.js';

const POLL_INTERVAL_MS = Math.max(5_000, config.TRADINGAGENTS_SERVICE_POLL_INTERVAL_MS);
const DRAIN_INTERVAL_MS = Math.max(1_000, config.TRADINGAGENTS_SERVICE_POLL_DRAIN_INTERVAL_MS);
const WORKER_ID = `tradingagents_polling_worker_${process.pid}`;

let running = false;
let consecutiveErrors = 0;

function nextDelayMs(summary: Awaited<ReturnType<typeof processTradingAgentsPollingBatch>>): number {
  if (summary.skipped) return POLL_INTERVAL_MS;
  if (summary.terminalCount > 0) return DRAIN_INTERVAL_MS;
  if (summary.polledCount >= Math.max(1, config.TRADINGAGENTS_SERVICE_POLL_BATCH_SIZE)) return DRAIN_INTERVAL_MS;
  return POLL_INTERVAL_MS;
}

export async function startTradingAgentsPollingWorker(): Promise<void> {
  if (running) return;
  running = true;
  console.log(`🧠 TradingAgents Polling Worker 啟動 [${WORKER_ID}]`);

  const loop = async () => {
    if (!running) return;
    const startedAt = Date.now();

    try {
      const summary = await processTradingAgentsPollingBatch();
      consecutiveErrors = 0;
      console.log(
        `[TradingAgentsPoller] polled=${summary.polledCount} terminal=${summary.terminalCount} ` +
        `delayed=${summary.delayedCount} anomalous=${summary.anomalousCount} ` +
        `elapsedMs=${Date.now() - startedAt}`,
      );
      setTimeout(loop, nextDelayMs(summary));
      return;
    } catch (error) {
      consecutiveErrors++;
      console.error(`[TradingAgentsPoller] 批次失敗 #${consecutiveErrors}: ${(error as Error).message}`);
      setTimeout(loop, POLL_INTERVAL_MS);
      return;
    }
  };

  void loop();

  const shutdown = () => {
    running = false;
    console.log('🧠 TradingAgents Polling Worker 關閉');
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (process.argv[1]?.endsWith('tradingagents-polling-worker.ts') || process.argv[1]?.endsWith('tradingagents-polling-worker.js')) {
  import('./db/pool.js').then(() => startTradingAgentsPollingWorker());
}