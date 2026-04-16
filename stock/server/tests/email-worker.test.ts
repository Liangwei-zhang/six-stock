import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadEmailWorker(options: {
  rows?: any[];
  sendEmailImpl?: (message: { to: string; subject: string; html: string }) => Promise<void>;
} = {}) {
  vi.resetModules();

  const queryCalls: Array<{ sql: string; params?: unknown[] }> = [];
  const publishRuntimeHeartbeat = vi.fn(async () => undefined);
  const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    queryCalls.push({ sql, params });

    if (sql.includes("UPDATE email_queue SET status = 'sending'")) {
      return options.rows ?? [];
    }

    return [];
  });

  const sendEmail = vi.fn(async (message: { to: string; subject: string; html: string }) => {
    if (options.sendEmailImpl) {
      await options.sendEmailImpl(message);
    }
  });

  vi.doMock('../db/pool.js', () => ({
    query: mockQuery,
  }));
  vi.doMock('../services/emailService.js', () => ({
    sendEmail,
  }));
  vi.doMock('../core/config.js', () => ({
    config: {
      EMAIL_WORKER_BATCH_SIZE: 50,
      EMAIL_WORKER_POLL_INTERVAL_MS: 2000,
    },
  }));
  vi.doMock('../core/runtimeHeartbeat.js', () => ({
    publishRuntimeHeartbeat,
  }));

  const mod = await import('../email-worker.js');
  return { ...mod, mockQuery, sendEmail, publishRuntimeHeartbeat, queryCalls };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetModules();
  vi.doUnmock('../db/pool.js');
  vi.doUnmock('../services/emailService.js');
  vi.doUnmock('../core/config.js');
  vi.doUnmock('../core/runtimeHeartbeat.js');
});

describe('email-worker', () => {
  it('returns an empty summary when there are no pending emails', async () => {
    const { processEmailBatch, sendEmail, queryCalls } = await loadEmailWorker({ rows: [] });

    await expect(processEmailBatch()).resolves.toEqual({
      claimedCount: 0,
      sentCount: 0,
      retryCount: 0,
      failedCount: 0,
    });

    expect(sendEmail).not.toHaveBeenCalled();
    expect(queryCalls.some((call) => call.sql.includes('UPDATE email_queue AS eq'))).toBe(false);
  });

  it('batches sent, retry, and failed email updates after processing one claimed batch', async () => {
    const { processEmailBatch, sendEmail, queryCalls } = await loadEmailWorker({
      rows: [
        {
          id: 1,
          user_id: 'user-1',
          email: 'sent@example.com',
          subject: 'Sent',
          body_html: '<p>sent</p>',
          priority: 1,
          attempts: 0,
          max_attempts: 3,
        },
        {
          id: 2,
          user_id: 'user-2',
          email: 'retry@example.com',
          subject: 'Retry',
          body_html: '<p>retry</p>',
          priority: 2,
          attempts: 0,
          max_attempts: 3,
        },
        {
          id: 3,
          user_id: 'user-3',
          email: 'failed@example.com',
          subject: 'Failed',
          body_html: '<p>failed</p>',
          priority: 3,
          attempts: 2,
          max_attempts: 3,
        },
      ],
      sendEmailImpl: async ({ to }) => {
        if (to === 'retry@example.com') {
          throw new Error('temporary-smtp-error');
        }
        if (to === 'failed@example.com') {
          throw new Error('permanent-smtp-error');
        }
      },
    });

    await expect(processEmailBatch()).resolves.toEqual({
      claimedCount: 3,
      sentCount: 1,
      retryCount: 1,
      failedCount: 1,
    });

    expect(sendEmail).toHaveBeenCalledTimes(3);

    const finalizeCall = queryCalls.find((call) => call.sql.includes('UPDATE email_queue AS eq'));
    expect(finalizeCall).toBeDefined();
    expect(JSON.parse(String(finalizeCall?.params?.[0]))).toEqual([
      {
        id: 1,
        status: 'sent',
        attempts: 0,
        error: null,
      },
      {
        id: 2,
        status: 'pending',
        attempts: 1,
        error: 'temporary-smtp-error',
      },
      {
        id: 3,
        status: 'failed',
        attempts: 3,
        error: 'permanent-smtp-error',
      },
    ]);
  });

  it('publishes heartbeat updates while running one worker loop', async () => {
    vi.spyOn(process, 'once').mockImplementation((_event, _listener) => process);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(global, 'setInterval').mockImplementation(() => ({}) as ReturnType<typeof setInterval>);
    vi.spyOn(global, 'clearInterval').mockImplementation(() => undefined);
    vi.spyOn(global, 'setTimeout').mockImplementation(() => ({}) as ReturnType<typeof setTimeout>);

    const { startEmailWorker, publishRuntimeHeartbeat } = await loadEmailWorker({ rows: [] });

    await startEmailWorker();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(publishRuntimeHeartbeat).toHaveBeenNthCalledWith(
      1,
      'email_worker',
      expect.objectContaining({
        workerId: expect.stringMatching(/^email_worker_/),
        state: 'starting',
        details: { batchSize: 50 },
      }),
    );
    expect(publishRuntimeHeartbeat).toHaveBeenNthCalledWith(
      2,
      'email_worker',
      expect.objectContaining({
        workerId: expect.stringMatching(/^email_worker_/),
        state: 'processing',
        details: { batchSize: 50 },
      }),
    );
    expect(publishRuntimeHeartbeat).toHaveBeenNthCalledWith(
      3,
      'email_worker',
      expect.objectContaining({
        workerId: expect.stringMatching(/^email_worker_/),
        state: 'idle',
        details: {
          claimedCount: 0,
          sentCount: 0,
          retryCount: 0,
          failedCount: 0,
        },
      }),
    );
  });
});