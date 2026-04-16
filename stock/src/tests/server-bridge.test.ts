import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('serverBridge', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({}),
      }),
    );
  });

  it('wraps desktop alerts with analysis before sending to the local bridge', async () => {
    const { pushAlertToServer } = await import('../services/serverBridge');

    const alert = { id: 'alert_1', symbol: 'AAPL', type: 'buy' };
    const analysis = { symbol: 'AAPL', price: 123.45 };

    pushAlertToServer(alert, analysis);
    await Promise.resolve();

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toBe('/alerts');
    expect(init.method).toBe('POST');

    const body = JSON.parse(init.body);
    expect(body.source).toBe('desktop');
    expect(typeof body.emittedAt).toBe('number');
    expect(body.alert).toEqual(alert);
    expect(body.analysis).toEqual(analysis);
  });

  it('accepts deployed health payloads that expose service summary fields', async () => {
    const { isBridgeHealthPayload } = await import('../services/serverBridge');

    expect(isBridgeHealthPayload({
      status: 'ok',
      timestamp: '2026-04-02T21:36:40.391Z',
      services: { db: true, redis: true },
    })).toBe(true);
  });

  it('opens the alert websocket stream and forwards parsed frames', async () => {
    const sockets: Array<{
      url: string;
      readyState: number;
      closed: boolean;
      onmessage: ((event: { data: string }) => void) | null;
      close: () => void;
    }> = [];

    class FakeWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 3;

      url: string;
      readyState = FakeWebSocket.CONNECTING;
      closed = false;
      onmessage: ((event: { data: string }) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        sockets.push(this);
      }

      close(): void {
        this.closed = true;
        this.readyState = FakeWebSocket.CLOSED;
      }
    }

    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const onMessage = vi.fn();
    const { openAlertStream } = await import('../services/serverBridge');
    const close = await openAlertStream(onMessage);

    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toContain('/alerts/ws');

    sockets[0].onmessage?.({
      data: JSON.stringify({ type: 'alert', payload: { id: 'sig-1', level: 'L4' } }),
    });

    expect(onMessage).toHaveBeenCalledWith({
      type: 'alert',
      payload: { id: 'sig-1', level: 'L4' },
    });

    sockets[0].readyState = FakeWebSocket.OPEN;
    close();
    expect(sockets[0].closed).toBe(true);
  });

  it('fetches paper account and promotions through the local bridge', async () => {
    const mockFetch = fetch as any;
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ account_id: 'paper-main', equity: 101200, positions: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ([{ strategy_name: 'trend_continuation', timeframe: '1d' }]),
      });

    const { getPaperAccountFromServer, getStrategyPromotionsFromServer } = await import('../services/serverBridge');

    await expect(getPaperAccountFromServer()).resolves.toMatchObject({ account_id: 'paper-main' });
    await expect(getStrategyPromotionsFromServer()).resolves.toEqual([
      { strategy_name: 'trend_continuation', timeframe: '1d' },
    ]);

    expect(mockFetch.mock.calls[0][0]).toBe('/integrations/paper-account');
    expect(mockFetch.mock.calls[1][0]).toContain('/integrations/strategy-incubation/promotions');
  });

  it('returns null when factor snapshot is unavailable', async () => {
    (fetch as any).mockResolvedValueOnce({
      ok: false,
      headers: { get: () => 'application/json' },
      json: async () => ({ error: 'not_found' }),
    });

    const { getFactorSnapshotFromServer } = await import('../services/serverBridge');

    await expect(getFactorSnapshotFromServer('AAPL')).resolves.toBeNull();
  });

  it('lists and submits tradingagents feedback through the local bridge', async () => {
    const mockFetch = fetch as any;
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ([{ review_id: 'TA-1', feedback_type: 'follow', source: 'stock.desktop', feedback_id: 'fb-1', submitted_at: '2026-04-15T00:00:00Z' }]),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ review_id: 'TA-1', feedback_type: 'watch', source: 'stock.desktop', feedback_id: 'fb-2', submitted_at: '2026-04-15T00:01:00Z' }),
      });

    const {
      getTradingAgentsFeedbackFromServer,
      submitTradingAgentsFeedbackToServer,
    } = await import('../services/serverBridge');

    await expect(getTradingAgentsFeedbackFromServer('TA-1', 5)).resolves.toEqual([
      {
        review_id: 'TA-1',
        feedback_type: 'follow',
        source: 'stock.desktop',
        feedback_id: 'fb-1',
        submitted_at: '2026-04-15T00:00:00Z',
      },
    ]);
    await expect(submitTradingAgentsFeedbackToServer('TA-1', {
      feedback_type: 'watch',
      notes: 'Need confirmation.',
    })).resolves.toMatchObject({
      review_id: 'TA-1',
      feedback_type: 'watch',
      feedback_id: 'fb-2',
    });

    expect(mockFetch.mock.calls[0][0]).toContain('/integrations/tradingagents/reviews/TA-1/feedback?limit=5');
    expect(mockFetch.mock.calls[1][0]).toContain('/integrations/tradingagents/reviews/TA-1/feedback');
    expect(mockFetch.mock.calls[1][1]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({
      feedback_type: 'watch',
      notes: 'Need confirmation.',
    });
  });

  it('fetches the seven-project integration status snapshot', async () => {
    (fetch as any).mockResolvedValueOnce({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({
        generated_at: '2026-04-15T12:00:00Z',
        projects: [
          { key: 'stock', status: 'healthy' },
          { key: 'stock_py', status: 'healthy' },
          { key: 'vnpy', status: 'paper' },
        ],
      }),
    });

    const { getIntegrationStatusFromServer } = await import('../services/serverBridge');

    await expect(getIntegrationStatusFromServer()).resolves.toEqual({
      generated_at: '2026-04-15T12:00:00Z',
      projects: [
        { key: 'stock', status: 'healthy' },
        { key: 'stock_py', status: 'healthy' },
        { key: 'vnpy', status: 'paper' },
      ],
    });
    expect((fetch as any).mock.calls[0][0]).toBe('/integrations/status');
  });
});
