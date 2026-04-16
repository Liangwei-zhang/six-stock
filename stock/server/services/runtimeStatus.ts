import { RUNTIME_WORKERS, readRuntimeHeartbeats, type RuntimeHeartbeat } from '../core/runtimeHeartbeat.js';

export type RuntimeWorkerHealth = 'healthy' | 'stale' | 'missing';

export type RuntimeWorkerStatus = {
  worker: string;
  health: RuntimeWorkerHealth;
  state: RuntimeHeartbeat['state'] | null;
  workerId: string | null;
  lastSeenAt: string | null;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastDurationMs: number | null;
  pollIntervalMs: number | null;
  consecutiveErrors: number;
  lastError: string | null;
  ageMs: number | null;
  staleAfterMs: number;
  details: Record<string, unknown> | null;
};

export function describeRuntimeWorker(worker: string, heartbeat: RuntimeHeartbeat | null): RuntimeWorkerStatus {
  if (!heartbeat) {
    return {
      worker,
      health: 'missing',
      state: null,
      workerId: null,
      lastSeenAt: null,
      lastStartedAt: null,
      lastFinishedAt: null,
      lastDurationMs: null,
      pollIntervalMs: null,
      consecutiveErrors: 0,
      lastError: null,
      ageMs: null,
      staleAfterMs: 120_000,
      details: null,
    };
  }

  const lastSeenAtMs = new Date(heartbeat.lastSeenAt).getTime();
  const ageMs = Number.isFinite(lastSeenAtMs) ? Math.max(0, Date.now() - lastSeenAtMs) : null;
  const pollIntervalMs = heartbeat.pollIntervalMs && heartbeat.pollIntervalMs > 0 ? heartbeat.pollIntervalMs : 60_000;
  const staleAfterMs = Math.max(pollIntervalMs * 3, 120_000);
  const health: RuntimeWorkerHealth = ageMs !== null && ageMs <= staleAfterMs ? 'healthy' : 'stale';

  return {
    worker,
    health,
    state: heartbeat.state,
    workerId: heartbeat.workerId,
    lastSeenAt: heartbeat.lastSeenAt,
    lastStartedAt: heartbeat.lastStartedAt,
    lastFinishedAt: heartbeat.lastFinishedAt,
    lastDurationMs: heartbeat.lastDurationMs,
    pollIntervalMs,
    consecutiveErrors: heartbeat.consecutiveErrors,
    lastError: heartbeat.lastError,
    ageMs,
    staleAfterMs,
    details: heartbeat.details && typeof heartbeat.details === 'object'
      ? heartbeat.details as Record<string, unknown>
      : null,
  };
}

export async function loadRuntimeWorkerStatuses(
  workers: readonly string[] = RUNTIME_WORKERS,
): Promise<Record<string, RuntimeWorkerStatus>> {
  const heartbeats = await readRuntimeHeartbeats(workers);
  return Object.fromEntries(
    workers.map((worker) => [worker, describeRuntimeWorker(worker, heartbeats[worker] ?? null)]),
  );
}

export function summarizeRuntimeWorkerStatuses(statuses: Record<string, RuntimeWorkerStatus>) {
  const values = Object.values(statuses);
  return {
    total: values.length,
    healthy: values.filter((item) => item.health === 'healthy').length,
    stale: values.filter((item) => item.health === 'stale').length,
    missing: values.filter((item) => item.health === 'missing').length,
  };
}