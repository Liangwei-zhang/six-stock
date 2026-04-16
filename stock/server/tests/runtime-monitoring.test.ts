import express from 'express';
import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockLoadRuntimeWorkerStatuses = vi.fn();

vi.mock('../core/config.js', () => ({
  config: {
    INTERNAL_TOKEN: 'internal-token',
    NODE_ENV: 'production',
    MESSAGE_OUTBOX_MODE: 'active',
  },
}));

vi.mock('../services/runtimeStatus.js', () => ({
  loadRuntimeWorkerStatuses: mockLoadRuntimeWorkerStatuses,
  summarizeRuntimeWorkerStatuses: (statuses: Record<string, { health: string }>) => {
    const values = Object.values(statuses);
    return {
      total: values.length,
      healthy: values.filter((item) => item.health === 'healthy').length,
      stale: values.filter((item) => item.health === 'stale').length,
      missing: values.filter((item) => item.health === 'missing').length,
    };
  },
}));

function createApp(router: express.Router) {
  const app = express();
  app.use('/admin-api/monitoring/runtime', router);
  return app.listen(0);
}

async function request(
  port: number,
  path: string,
  headers?: Record<string, string>,
): Promise<{ status: number; body: string; contentType: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'GET',
        headers,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: raw,
            contentType: String(res.headers['content-type'] ?? ''),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('runtime monitoring routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it('rejects unauthorized requests', async () => {
    const { default: runtimeMonitoringRouter } = await import('../routes/runtimeMonitoring.js');
    const server = createApp(runtimeMonitoringRouter);
    const port = (server.address() as any).port;

    try {
      const result = await request(port, '/admin-api/monitoring/runtime/stats');
      expect(result.status).toBe(401);
      expect(JSON.parse(result.body).error).toBe('Unauthorized');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('returns degraded health when a required worker is stale', async () => {
    mockLoadRuntimeWorkerStatuses.mockResolvedValue({
      scanner: {
        worker: 'scanner',
        health: 'stale',
        state: 'idle',
        workerId: 'scanner_1',
        lastSeenAt: new Date(Date.now() - 1_000_000).toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 280,
        pollIntervalMs: 300000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 1_000_000,
        staleAfterMs: 900_000,
        details: { symbolCount: 4 },
      },
      message_worker: {
        worker: 'message_worker',
        health: 'healthy',
        state: 'idle',
        workerId: 'message_worker_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 5,
        pollIntervalMs: 2000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 40,
        staleAfterMs: 120_000,
        details: { claimedCount: 0 },
      },
      email_worker: {
        worker: 'email_worker',
        health: 'healthy',
        state: 'idle',
        workerId: 'email_worker_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 7,
        pollIntervalMs: 2000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 40,
        staleAfterMs: 120_000,
        details: { claimedCount: 0, sentCount: 0, retryCount: 0, failedCount: 0 },
      },
      retention_worker: {
        worker: 'retention_worker',
        health: 'healthy',
        state: 'idle',
        workerId: 'retention_worker_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 80,
        pollIntervalMs: 3_600_000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 40,
        staleAfterMs: 10_800_000,
        details: {
          lockAcquired: true,
          emailQueueDeleted: 0,
          messageOutboxDeleted: 0,
          notificationPartitionsCreated: [],
          userEventPartitionsCreated: [],
          messageReceiptArchivePartitionsCreated: [],
        },
      },
      receipt_escalation_worker: {
        worker: 'receipt_escalation_worker',
        health: 'healthy',
        state: 'idle',
        workerId: 'receipt_escalation_worker_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 20,
        pollIntervalMs: 60_000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 40,
        staleAfterMs: 180_000,
        details: { claimedCount: 0 },
      },
    });

    const { default: runtimeMonitoringRouter } = await import('../routes/runtimeMonitoring.js');
    const server = createApp(runtimeMonitoringRouter);
    const port = (server.address() as any).port;

    try {
      const result = await request(port, '/admin-api/monitoring/runtime/health', {
        Authorization: 'Bearer internal-token',
      });
      expect(result.status).toBe(503);
      const body = JSON.parse(result.body);
      expect(body.status).toBe('degraded');
      expect(body.blockingWorkers).toContain('scanner');
      expect(body.required.email_worker).toBe(true);
      expect(body.required.retention_worker).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('returns prometheus metrics for runtime workers', async () => {
    mockLoadRuntimeWorkerStatuses.mockResolvedValue({
      scanner: {
        worker: 'scanner',
        health: 'healthy',
        state: 'idle',
        workerId: 'scanner_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 280,
        pollIntervalMs: 300000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 250,
        staleAfterMs: 900_000,
        details: { symbolCount: 4 },
      },
      message_worker: {
        worker: 'message_worker',
        health: 'healthy',
        state: 'idle',
        workerId: 'message_worker_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 2,
        pollIntervalMs: 2000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 20,
        staleAfterMs: 120_000,
        details: { processedCount: 0 },
      },
      email_worker: {
        worker: 'email_worker',
        health: 'healthy',
        state: 'idle',
        workerId: 'email_worker_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 4,
        pollIntervalMs: 2000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 20,
        staleAfterMs: 120_000,
        details: { claimedCount: 0, sentCount: 0, retryCount: 0, failedCount: 0 },
      },
      retention_worker: {
        worker: 'retention_worker',
        health: 'healthy',
        state: 'idle',
        workerId: 'retention_worker_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 80,
        pollIntervalMs: 3_600_000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 20,
        staleAfterMs: 10_800_000,
        details: {
          lockAcquired: true,
          emailQueueDeleted: 0,
          messageOutboxDeleted: 0,
          notificationPartitionsCreated: [],
          userEventPartitionsCreated: [],
          messageReceiptArchivePartitionsCreated: [],
        },
      },
      receipt_escalation_worker: {
        worker: 'receipt_escalation_worker',
        health: 'healthy',
        state: 'idle',
        workerId: 'receipt_escalation_worker_1',
        lastSeenAt: new Date().toISOString(),
        lastStartedAt: null,
        lastFinishedAt: null,
        lastDurationMs: 20,
        pollIntervalMs: 60_000,
        consecutiveErrors: 0,
        lastError: null,
        ageMs: 20,
        staleAfterMs: 180_000,
        details: { claimedCount: 0 },
      },
    });

    const { default: runtimeMonitoringRouter } = await import('../routes/runtimeMonitoring.js');
    const server = createApp(runtimeMonitoringRouter);
    const port = (server.address() as any).port;

    try {
      const result = await request(port, '/admin-api/monitoring/runtime/metrics', {
        Authorization: 'Bearer internal-token',
      });
      expect(result.status).toBe(200);
      expect(result.contentType).toContain('text/plain');
      expect(result.body).toContain('stock_runtime_worker_up{worker="scanner"} 1');
      expect(result.body).toContain('stock_runtime_worker_required{worker="message_worker"} 1');
      expect(result.body).toContain('stock_runtime_worker_required{worker="email_worker"} 1');
      expect(result.body).toContain('stock_runtime_worker_required{worker="retention_worker"} 0');
      expect(result.body).toContain('stock_runtime_health_status 1');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});