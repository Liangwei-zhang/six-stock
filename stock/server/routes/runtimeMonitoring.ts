import { Router } from 'express';
import { config } from '../core/config.js';
import { RUNTIME_WORKERS } from '../core/runtimeHeartbeat.js';
import { requireInternalBearer } from '../middleware/internalBearer.js';
import { loadRuntimeWorkerStatuses, summarizeRuntimeWorkerStatuses } from '../services/runtimeStatus.js';

const router = Router();

function buildRequiredWorkers() {
  return {
    scanner: true,
    message_worker: config.MESSAGE_OUTBOX_MODE === 'active',
    email_worker: true,
    receipt_escalation_worker: false,
    retention_worker: false,
  };
}

function buildRuntimeHealth(statuses: Awaited<ReturnType<typeof loadRuntimeWorkerStatuses>>) {
  const required = buildRequiredWorkers();
  const blockingWorkers = Object.entries(required)
    .filter(([, isRequired]) => isRequired)
    .map(([worker]) => worker)
    .filter((worker) => statuses[worker]?.health !== 'healthy');

  return {
    status: blockingWorkers.length === 0 ? 'ok' as const : 'degraded' as const,
    required,
    blockingWorkers,
  };
}

function buildPrometheusMetrics(statuses: Awaited<ReturnType<typeof loadRuntimeWorkerStatuses>>): string {
  const summary = summarizeRuntimeWorkerStatuses(statuses);
  const health = buildRuntimeHealth(statuses);
  const required = buildRequiredWorkers();
  const lines: string[] = [
    '# HELP stock_runtime_worker_present Runtime worker heartbeat presence',
    '# TYPE stock_runtime_worker_present gauge',
    '# HELP stock_runtime_worker_up Runtime worker healthy status',
    '# TYPE stock_runtime_worker_up gauge',
    '# HELP stock_runtime_worker_required Runtime worker required for healthy operations',
    '# TYPE stock_runtime_worker_required gauge',
    '# HELP stock_runtime_worker_age_ms Runtime worker heartbeat age in milliseconds',
    '# TYPE stock_runtime_worker_age_ms gauge',
    '# HELP stock_runtime_worker_last_duration_ms Runtime worker last successful loop duration in milliseconds',
    '# TYPE stock_runtime_worker_last_duration_ms gauge',
    '# HELP stock_runtime_worker_consecutive_errors Runtime worker consecutive error count',
    '# TYPE stock_runtime_worker_consecutive_errors gauge',
    '# HELP stock_runtime_worker_state Runtime worker state flag where one state per worker is 1',
    '# TYPE stock_runtime_worker_state gauge',
  ];

  for (const worker of RUNTIME_WORKERS) {
    const runtime = statuses[worker];
    lines.push(`stock_runtime_worker_present{worker="${worker}"} ${runtime.health === 'missing' ? 0 : 1}`);
    lines.push(`stock_runtime_worker_up{worker="${worker}"} ${runtime.health === 'healthy' ? 1 : 0}`);
    lines.push(`stock_runtime_worker_required{worker="${worker}"} ${required[worker] ? 1 : 0}`);
    lines.push(`stock_runtime_worker_age_ms{worker="${worker}"} ${runtime.ageMs ?? -1}`);
    lines.push(`stock_runtime_worker_last_duration_ms{worker="${worker}"} ${runtime.lastDurationMs ?? -1}`);
    lines.push(`stock_runtime_worker_consecutive_errors{worker="${worker}"} ${runtime.consecutiveErrors}`);
    for (const state of ['starting', 'idle', 'processing', 'error', 'stopping'] as const) {
      lines.push(`stock_runtime_worker_state{worker="${worker}",state="${state}"} ${runtime.state === state ? 1 : 0}`);
    }
  }

  lines.push('');
  lines.push('# HELP stock_runtime_workers_healthy Number of healthy runtime workers');
  lines.push('# TYPE stock_runtime_workers_healthy gauge');
  lines.push(`stock_runtime_workers_healthy ${summary.healthy}`);
  lines.push('# HELP stock_runtime_workers_stale Number of stale runtime workers');
  lines.push('# TYPE stock_runtime_workers_stale gauge');
  lines.push(`stock_runtime_workers_stale ${summary.stale}`);
  lines.push('# HELP stock_runtime_workers_missing Number of missing runtime workers');
  lines.push('# TYPE stock_runtime_workers_missing gauge');
  lines.push(`stock_runtime_workers_missing ${summary.missing}`);
  lines.push('# HELP stock_runtime_health_status Runtime monitoring summary where 1=ok and 0=degraded');
  lines.push('# TYPE stock_runtime_health_status gauge');
  lines.push(`stock_runtime_health_status ${health.status === 'ok' ? 1 : 0}`);

  return lines.join('\n');
}

router.get('/stats', requireInternalBearer, async (_req, res) => {
  const workers = await loadRuntimeWorkerStatuses();
  res.json({
    generatedAt: new Date().toISOString(),
    workers,
    summary: summarizeRuntimeWorkerStatuses(workers),
    ...buildRuntimeHealth(workers),
  });
});

router.get('/health', requireInternalBearer, async (_req, res) => {
  const workers = await loadRuntimeWorkerStatuses();
  const health = buildRuntimeHealth(workers);
  res.status(health.status === 'ok' ? 200 : 503).json({
    generatedAt: new Date().toISOString(),
    workers,
    summary: summarizeRuntimeWorkerStatuses(workers),
    ...health,
  });
});

router.get('/metrics', requireInternalBearer, async (_req, res) => {
  const workers = await loadRuntimeWorkerStatuses();
  res.type('text/plain').send(buildPrometheusMetrics(workers));
});

export default router;