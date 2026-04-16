import { config, tradingAgentsServiceEnabled } from '../core/config.js';
import {
  normalizeTradingAgentsAcceptedJob,
  normalizeTradingAgentsStockProjection,
} from './tradingAgentsProjection.js';
import type {
  TradingAgentsAcceptedJob,
  TradingAgentsJobSubmitPayload,
  TradingAgentsStockResultProjection,
} from './tradingAgentsTypes.js';

type TradingAgentsLookupResult = {
  httpStatus: number;
  projection: TradingAgentsStockResultProjection | null;
};

function serviceBaseUrl(): string | null {
  const value = config.TRADINGAGENTS_SERVICE_BASE_URL?.trim();
  return value ? value.replace(/\/+$/, '') : null;
}

export function isTradingAgentsIntegrationEnabled(): boolean {
  return tradingAgentsServiceEnabled && Boolean(serviceBaseUrl());
}

function createHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (config.TRADINGAGENTS_SERVICE_AUTH_TOKEN) {
    headers.Authorization = `Bearer ${config.TRADINGAGENTS_SERVICE_AUTH_TOKEN}`;
  }

  return headers;
}

async function readJsonLike(response: Response): Promise<unknown> {
  const raw = await response.text();
  if (!raw.trim()) return null;

  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const objectPayload = payload as Record<string, unknown>;
    const error = typeof objectPayload.error === 'string' ? objectPayload.error : null;
    const detail = typeof objectPayload.detail === 'string' ? objectPayload.detail : null;
    const errorMessage = typeof objectPayload.error_message === 'string' ? objectPayload.error_message : null;
    return errorMessage ?? error ?? detail ?? fallback;
  }

  return fallback;
}

export async function submitTradingAgentsJob(payload: TradingAgentsJobSubmitPayload): Promise<TradingAgentsAcceptedJob> {
  const baseUrl = serviceBaseUrl();
  if (!tradingAgentsServiceEnabled || !baseUrl) {
    throw new Error('TradingAgents service is not configured');
  }

  const response = await fetch(`${baseUrl}/jobs`, {
    method: 'POST',
    headers: createHeaders(),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(Math.max(1000, config.TRADINGAGENTS_SERVICE_TIMEOUT_MS)),
  });

  const body = await readJsonLike(response);
  if (!response.ok) {
    throw new Error(extractErrorMessage(body, `TradingAgents submit failed with ${response.status}`));
  }

  const accepted = normalizeTradingAgentsAcceptedJob(body);
  if (!accepted) {
    throw new Error('TradingAgents returned an invalid accepted job payload');
  }

  return accepted;
}

export async function fetchTradingAgentsStockResult(requestId: string): Promise<TradingAgentsLookupResult> {
  const baseUrl = serviceBaseUrl();
  if (!tradingAgentsServiceEnabled || !baseUrl) {
    throw new Error('TradingAgents service is not configured');
  }

  const lookupUrl = new URL(`${baseUrl}/jobs/by-request/${encodeURIComponent(requestId)}/stock-result`);
  lookupUrl.searchParams.set('include_full_result_payload', 'false');

  const response = await fetch(lookupUrl, {
    headers: createHeaders(),
    signal: AbortSignal.timeout(Math.max(1000, config.TRADINGAGENTS_SERVICE_TIMEOUT_MS)),
  });

  const body = await readJsonLike(response);
  if (![200, 202, 404, 409].includes(response.status)) {
    throw new Error(extractErrorMessage(body, `TradingAgents lookup failed with ${response.status}`));
  }

  return {
    httpStatus: response.status,
    projection: normalizeTradingAgentsStockProjection(body),
  };
}