/**
 * 桌面橋接器共享狀態
 * 供 /alerts 路由和 /health 路由共用
 */

const MAX_ALERTS = 100;

export interface BridgeAlert {
  source?: string;
  emittedAt?: number;
  receivedAt: number;
  alert: unknown;
  analysis?: unknown;
}

const alertBuffer: BridgeAlert[] = [];
const listeners = new Set<(payload: BridgeAlert) => void>();

export function getAlertCount(): number {
  return alertBuffer.length;
}

export function pushBridgeAlert(payload: Omit<BridgeAlert, 'receivedAt'>): void {
  const entry = { ...payload, receivedAt: Date.now() };
  alertBuffer.push(entry);
  if (alertBuffer.length > MAX_ALERTS) {
    alertBuffer.shift();
  }
  for (const listener of listeners) {
    listener(entry);
  }
}

export function getBridgeAlerts(): BridgeAlert[] {
  return [...alertBuffer];
}

export function subscribeBridgeAlerts(listener: (payload: BridgeAlert) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
