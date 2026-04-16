import { readJsonIfAvailable } from '../utils/http.js';
import {
  FactorSnapshotSummary,
  IntegrationStatusSnapshotSummary,
  PaperAccountSummary,
  PaperFillSummary,
  StrategyPromotionSummary,
  TradingAgentsReviewFeedbackDraft,
  TradingAgentsReviewFeedbackSummary,
} from '../types';

const CONFIGURED_SERVER_URL = normalizeBaseUrl(
  (import.meta.env.VITE_SERVER_URL as string | undefined) ?? ''
);

const API_KEY = import.meta.env.VITE_API_KEY ?? '';
const DISCOVERY_PORTS = [3000, 3001, 3002, 3003, 3004, 3005];

export const SERVER_URL = CONFIGURED_SERVER_URL;

let resolvedServerUrl: string | null = CONFIGURED_SERVER_URL || null;
let resolvingServerUrl: Promise<string> | null = null;

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function buildUrl(baseUrl: string, path: string): string {
  return `${baseUrl}${path}`;
}

function writeHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (API_KEY) headers['X-API-Key'] = API_KEY;
  return headers;
}

function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 3000): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  return fetch(url, { ...init, signal: controller.signal })
    .finally(() => globalThis.clearTimeout(timer));
}

function candidateServerUrls(): string[] {
  const candidates = new Set<string>();

  const addCandidate = (value: string | null | undefined) => {
    if (value === undefined || value === null) return;
    candidates.add(normalizeBaseUrl(value));
  };

  addCandidate(CONFIGURED_SERVER_URL);

  if (typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)) {
    addCandidate('');

    const { protocol, hostname, port } = window.location;
    const currentPort = Number.parseInt(port, 10);
    const ports = [
      ...(Number.isFinite(currentPort) ? [currentPort] : []),
      ...DISCOVERY_PORTS,
    ];

    for (const candidatePort of ports) {
      addCandidate(`${protocol}//${hostname}:${candidatePort}`);
    }
  } else {
    for (const candidatePort of DISCOVERY_PORTS) {
      addCandidate(`http://localhost:${candidatePort}`);
    }
  }

  return Array.from(candidates);
}

export function isBridgeHealthPayload(payload: Record<string, unknown> | null): boolean {
  if (!payload) return false;

  const hasCompatibleStatus = payload.status === 'ok' || payload.status === 'degraded';
  const hasCompatibleTimestamp =
    typeof payload.timestamp === 'number' || typeof payload.timestamp === 'string';
  const hasLegacyBridgeMetrics =
    typeof payload.alerts === 'number' && typeof payload.sseClients === 'number';
  const hasServiceSummary = typeof payload.services === 'object' && payload.services !== null;

  return hasCompatibleStatus && hasCompatibleTimestamp && (hasLegacyBridgeMetrics || hasServiceSummary);
}

async function probeBridge(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetchWithTimeout(buildUrl(baseUrl, '/health'), { method: 'GET' }, 900);
    if (!response.ok) return false;

    const payload = await readJsonIfAvailable<Record<string, unknown>>(response);
    return isBridgeHealthPayload(payload ?? null);
  } catch {
    return false;
  }
}

export async function resolveServerUrl(): Promise<string> {
  if (import.meta.env.MODE === 'test') {
    return SERVER_URL;
  }

  if (resolvedServerUrl !== null) {
    return resolvedServerUrl;
  }

  if (!resolvingServerUrl) {
    resolvingServerUrl = (async () => {
      for (const candidate of candidateServerUrls()) {
        if (await probeBridge(candidate)) {
          resolvedServerUrl = candidate;
          return candidate;
        }
      }

      resolvedServerUrl = SERVER_URL;
      return resolvedServerUrl;
    })().finally(() => {
      resolvingServerUrl = null;
    });
  }

  return resolvingServerUrl;
}

export async function fetchViaServer(
  path: string,
  init: RequestInit = {},
  timeoutMs = 8000
): Promise<Response> {
  const baseUrl = await resolveServerUrl();
  return fetchWithTimeout(buildUrl(baseUrl, path), init, timeoutMs);
}

export async function getResolvedServerUrl(): Promise<string> {
  return resolveServerUrl();
}

export { writeHeaders };

function toWebSocketBaseUrl(baseUrl: string): string {
  if (!baseUrl) {
    if (typeof window === 'undefined') {
      return 'ws://localhost:3000';
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}`;
  }
  if (baseUrl.startsWith('https://')) {
    return `wss://${baseUrl.slice('https://'.length)}`;
  }
  if (baseUrl.startsWith('http://')) {
    return `ws://${baseUrl.slice('http://'.length)}`;
  }
  return baseUrl;
}

export async function openAlertStream(
  onMessage: (payload: unknown) => void,
): Promise<() => void> {
  if (typeof WebSocket === 'undefined') {
    return () => {};
  }

  const baseUrl = await resolveServerUrl();
  const socket = new WebSocket(`${toWebSocketBaseUrl(baseUrl)}/alerts/ws`);

  socket.onmessage = event => {
    try {
      onMessage(JSON.parse(String(event.data)));
    } catch {
      // Ignore malformed bridge frames.
    }
  };

  return () => {
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close();
    }
  };
}

export function pushAlertToServer(alert: unknown, analysis?: unknown): void {
  void fetchViaServer('/alerts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source: 'desktop',
      emittedAt: Date.now(),
      alert,
      analysis,
    }),
  }).catch(() => {
    // Silent fallback keeps the desktop app usable without the bridge.
  });
}

export function sendTelegramViaServer(message: string): void {
  void fetchViaServer('/api/telegram', {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify({ message }),
  }).catch(() => {
    // Silent fallback keeps alerts usable when Telegram is unavailable.
  });
}

export async function getAlertsFromServer(): Promise<unknown[]> {
  try {
    const response = await fetchViaServer('/alerts', { method: 'GET' });
    if (!response.ok) return [];
    return await readJsonIfAvailable<unknown[]>(response) ?? [];
  } catch {
    return [];
  }
}

export async function getPaperAccountFromServer(): Promise<PaperAccountSummary | null> {
  try {
    const response = await fetchViaServer('/integrations/paper-account', { method: 'GET' });
    if (!response.ok) return null;
    return await readJsonIfAvailable<PaperAccountSummary>(response);
  } catch {
    return null;
  }
}

export async function getPaperFillsFromServer(limit = 8): Promise<PaperFillSummary[]> {
  try {
    const response = await fetchViaServer(`/integrations/paper-account/fills?limit=${encodeURIComponent(String(limit))}`, { method: 'GET' });
    if (!response.ok) return [];
    return await readJsonIfAvailable<PaperFillSummary[]>(response) ?? [];
  } catch {
    return [];
  }
}

export async function getStrategyPromotionsFromServer(
  timeframe = '1d',
  limit = 8,
): Promise<StrategyPromotionSummary[]> {
  try {
    const response = await fetchViaServer(
      `/integrations/strategy-incubation/promotions?timeframe=${encodeURIComponent(timeframe)}&limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET' },
    );
    if (!response.ok) return [];
    return await readJsonIfAvailable<StrategyPromotionSummary[]>(response) ?? [];
  } catch {
    return [];
  }
}

export async function getFactorSnapshotFromServer(symbol: string): Promise<FactorSnapshotSummary | null> {
  if (!symbol.trim()) return null;
  try {
    const response = await fetchViaServer(`/integrations/factor-snapshots/${encodeURIComponent(symbol.trim())}`, { method: 'GET' });
    if (!response.ok) return null;
    return await readJsonIfAvailable<FactorSnapshotSummary>(response);
  } catch {
    return null;
  }
}

export async function getIntegrationStatusFromServer(): Promise<IntegrationStatusSnapshotSummary | null> {
  try {
    const response = await fetchViaServer('/integrations/status', { method: 'GET' });
    if (!response.ok) return null;
    return await readJsonIfAvailable<IntegrationStatusSnapshotSummary>(response);
  } catch {
    return null;
  }
}

export async function getTradingAgentsFeedbackFromServer(
  reviewId: string,
  limit = 20,
): Promise<TradingAgentsReviewFeedbackSummary[]> {
  const normalizedReviewId = reviewId.trim();
  if (!normalizedReviewId) return [];
  try {
    const response = await fetchViaServer(
      `/integrations/tradingagents/reviews/${encodeURIComponent(normalizedReviewId)}/feedback?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET' },
    );
    if (!response.ok) return [];
    return await readJsonIfAvailable<TradingAgentsReviewFeedbackSummary[]>(response) ?? [];
  } catch {
    return [];
  }
}

export async function submitTradingAgentsFeedbackToServer(
  reviewId: string,
  payload: TradingAgentsReviewFeedbackDraft,
): Promise<TradingAgentsReviewFeedbackSummary | null> {
  const normalizedReviewId = reviewId.trim();
  if (!normalizedReviewId) return null;
  try {
    const response = await fetchViaServer(
      `/integrations/tradingagents/reviews/${encodeURIComponent(normalizedReviewId)}/feedback`,
      {
        method: 'POST',
        headers: writeHeaders(),
        body: JSON.stringify(payload),
      },
    );
    if (!response.ok) return null;
    return await readJsonIfAvailable<TradingAgentsReviewFeedbackSummary>(response);
  } catch {
    return null;
  }
}
