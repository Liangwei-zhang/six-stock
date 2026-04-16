import { config } from '../core/config.js';
import { fetchTradingAgentsStockResult, isTradingAgentsIntegrationEnabled } from './tradingAgentsGateway.js';
import {
  listTradingAgentsPendingReconciliation,
  markTradingAgentsDelayed,
  updateTradingAgentsProgress,
  upsertTradingAgentsProjection,
} from './tradingAgentsRepository.js';
import type { TradingAgentsPollSummary } from './tradingAgentsTypes.js';

function pollTimeoutMs(): number {
  return Math.max(1, config.TRADINGAGENTS_SERVICE_POLL_TIMEOUT_MINUTES) * 60 * 1000;
}

export async function processTradingAgentsPollingBatch(): Promise<TradingAgentsPollSummary> {
  if (!isTradingAgentsIntegrationEnabled()) {
    return {
      skipped: true,
      polledCount: 0,
      terminalCount: 0,
      delayedCount: 0,
      anomalousCount: 0,
    };
  }

  const rows = await listTradingAgentsPendingReconciliation(
    Math.max(1, config.TRADINGAGENTS_SERVICE_POLL_BATCH_SIZE),
  );

  let terminalCount = 0;
  let delayedCount = 0;
  let anomalousCount = 0;

  for (const row of rows) {
    const observedAt = new Date().toISOString();
    const submittedAtMs = new Date(row.submittedAt).getTime();
    if (!row.isDelayed && Number.isFinite(submittedAtMs) && (Date.now() - submittedAtMs) >= pollTimeoutMs()) {
      await markTradingAgentsDelayed(row.requestId, observedAt);
      delayedCount++;
    }

    try {
      const result = await fetchTradingAgentsStockResult(row.requestId);
      if (result.httpStatus === 202) {
        await updateTradingAgentsProgress({
          requestId: row.requestId,
          polledAt: observedAt,
          status: result.projection?.tradingagents_status ?? row.tradingagentsStatus,
          attemptCount: result.projection?.attempt_count,
        });
        continue;
      }

      if (result.httpStatus === 200 || result.httpStatus === 409) {
        if (result.projection) {
          await upsertTradingAgentsProjection(result.projection, {
            source: 'poller',
            observedAt,
          });
          terminalCount++;
        } else {
          anomalousCount++;
          await updateTradingAgentsProgress({ requestId: row.requestId, polledAt: observedAt });
          console.warn(`[TradingAgents] terminal response missing projection for request ${row.requestId}`);
        }
        continue;
      }

      if (result.httpStatus === 404) {
        anomalousCount++;
        await updateTradingAgentsProgress({ requestId: row.requestId, polledAt: observedAt });
        console.warn(`[TradingAgents] request ${row.requestId} returned 404 during reconciliation`);
      }
    } catch (error) {
      console.warn(`[TradingAgents] poll failed for ${row.requestId}: ${(error as Error).message}`);
    }
  }

  return {
    skipped: false,
    polledCount: rows.length,
    terminalCount,
    delayedCount,
    anomalousCount,
  };
}