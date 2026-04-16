import { getCache, setCache } from './cache.js';

export const RUNTIME_WORKERS = ['scanner', 'message_worker', 'email_worker', 'receipt_escalation_worker', 'retention_worker'] as const;

export type RuntimeWorkerName = typeof RUNTIME_WORKERS[number];
export type RuntimeWorkerState = 'starting' | 'idle' | 'processing' | 'error' | 'stopping';

export interface RuntimeHeartbeatUpdate {
  workerId: string;
  state: RuntimeWorkerState;
  lastSeenAt?: string;
  lastStartedAt?: string | null;
  lastFinishedAt?: string | null;
  lastDurationMs?: number | null;
  pollIntervalMs?: number | null;
  consecutiveErrors?: number;
  lastError?: string | null;
  details?: unknown;
}

export interface RuntimeHeartbeat {
  worker: string;
  workerId: string;
  state: RuntimeWorkerState;
  lastSeenAt: string;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastDurationMs: number | null;
  pollIntervalMs: number | null;
  consecutiveErrors: number;
  lastError: string | null;
  details: unknown;
}

const HEARTBEAT_TTL_SEC = 60 * 60;

function runtimeHeartbeatKey(worker: string): string {
  return `runtime:heartbeat:${worker}`;
}

export async function publishRuntimeHeartbeat(
  worker: string,
  heartbeat: RuntimeHeartbeatUpdate,
): Promise<void> {
  const payload: RuntimeHeartbeat = {
    worker,
    workerId: heartbeat.workerId,
    state: heartbeat.state,
    lastSeenAt: heartbeat.lastSeenAt ?? new Date().toISOString(),
    lastStartedAt: heartbeat.lastStartedAt ?? null,
    lastFinishedAt: heartbeat.lastFinishedAt ?? null,
    lastDurationMs: heartbeat.lastDurationMs ?? null,
    pollIntervalMs: heartbeat.pollIntervalMs ?? null,
    consecutiveErrors: heartbeat.consecutiveErrors ?? 0,
    lastError: heartbeat.lastError ?? null,
    details: heartbeat.details ?? null,
  };

  await setCache(runtimeHeartbeatKey(worker), payload, HEARTBEAT_TTL_SEC);
}

export async function readRuntimeHeartbeat(worker: string): Promise<RuntimeHeartbeat | null> {
  const cached = await getCache(runtimeHeartbeatKey(worker));
  if (!cached || typeof cached !== 'object') return null;

  const value = cached as Partial<RuntimeHeartbeat>;
  return {
    worker: typeof value.worker === 'string' ? value.worker : worker,
    workerId: typeof value.workerId === 'string' ? value.workerId : 'unknown',
    state: value.state === 'starting' || value.state === 'idle' || value.state === 'processing' || value.state === 'error' || value.state === 'stopping'
      ? value.state
      : 'starting',
    lastSeenAt: typeof value.lastSeenAt === 'string' ? value.lastSeenAt : new Date(0).toISOString(),
    lastStartedAt: typeof value.lastStartedAt === 'string' ? value.lastStartedAt : null,
    lastFinishedAt: typeof value.lastFinishedAt === 'string' ? value.lastFinishedAt : null,
    lastDurationMs: typeof value.lastDurationMs === 'number' ? value.lastDurationMs : null,
    pollIntervalMs: typeof value.pollIntervalMs === 'number' ? value.pollIntervalMs : null,
    consecutiveErrors: typeof value.consecutiveErrors === 'number' ? value.consecutiveErrors : 0,
    lastError: typeof value.lastError === 'string' ? value.lastError : null,
    details: value.details ?? null,
  };
}

export async function readRuntimeHeartbeats(
  workers: readonly string[] = RUNTIME_WORKERS,
): Promise<Record<string, RuntimeHeartbeat | null>> {
  const entries = await Promise.all(
    workers.map(async (worker) => [worker, await readRuntimeHeartbeat(worker)] as const),
  );
  return Object.fromEntries(entries);
}