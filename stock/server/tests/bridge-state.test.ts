import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('bridgeState', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('stores bridge alerts and notifies subscribers', async () => {
    const { getBridgeAlerts, pushBridgeAlert, subscribeBridgeAlerts } = await import('../core/bridgeState');
    const listener = vi.fn();
    const unsubscribe = subscribeBridgeAlerts(listener);

    pushBridgeAlert({
      source: 'stock-py',
      emittedAt: 1_711_000_000_000,
      alert: { id: 'sig-1', symbol: 'AAPL', level: 'L2' },
      analysis: { alert_decision: { decision_level: 'L2' } },
    });

    const alerts = getBridgeAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].receivedAt).toEqual(expect.any(Number));
    expect(alerts[0].source).toBe('stock-py');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    pushBridgeAlert({ alert: { id: 'sig-2' } });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps only the most recent 100 bridge alerts', async () => {
    const { getBridgeAlerts, pushBridgeAlert } = await import('../core/bridgeState');

    for (let index = 0; index < 101; index += 1) {
      pushBridgeAlert({ alert: { id: `sig-${index}` } });
    }

    const alerts = getBridgeAlerts();
    expect(alerts).toHaveLength(100);
    expect((alerts[0].alert as { id: string }).id).toBe('sig-1');
    expect((alerts[alerts.length - 1].alert as { id: string }).id).toBe('sig-100');
  });
});
