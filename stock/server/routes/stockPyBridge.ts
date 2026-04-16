import express from 'express';
import { checkDbHealth } from '../db/pool.js';
import { checkRedisHealth } from '../core/cache.js';
import { getAlertCount } from '../core/bridgeState.js';

const router = express.Router();
const DEFAULT_STOCK_PY_BASE_URLS = ['http://127.0.0.1:8000', 'http://127.0.0.1:8012'] as const;

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function resolveStockPyBaseUrls(): string[] {
  const explicitBaseUrl = process.env.STOCK_PY_PUBLIC_BASE_URL?.trim();
  const candidates = explicitBaseUrl
    ? [explicitBaseUrl, ...DEFAULT_STOCK_PY_BASE_URLS]
    : [...DEFAULT_STOCK_PY_BASE_URLS];
  return Array.from(new Set(candidates.filter(Boolean).map(normalizeBaseUrl)));
}

function resolveTimeoutMs(): number {
  const parsed = Number.parseInt(process.env.STOCK_PY_PUBLIC_TIMEOUT_MS ?? '5000', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5000;
}

function buildUpstreamUrl(baseUrl: string, pathname: string, query: Record<string, unknown> = {}): string {
  const url = new URL(pathname, `${baseUrl}/`);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      value.forEach(item => {
        if (item !== undefined && item !== null && item !== '') {
          url.searchParams.append(key, String(item));
        }
      });
      continue;
    }
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function fetchFromStockPy(
  pathname: string,
  query: Record<string, unknown> = {},
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
  } = {},
): Promise<{
  response: Response;
  baseUrl: string;
}> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  const init: RequestInit = {
    method,
    signal: AbortSignal.timeout(resolveTimeoutMs()),
    headers,
  };

  if (method !== 'GET' && options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  const baseUrls = resolveStockPyBaseUrls();
  let lastResponse: Response | null = null;
  let lastBaseUrl = baseUrls[0] ?? DEFAULT_STOCK_PY_BASE_URLS[0];
  let lastError: Error | null = null;

  for (const baseUrl of baseUrls) {
    lastBaseUrl = baseUrl;
    try {
      const response = await fetch(buildUpstreamUrl(baseUrl, pathname, query), init);
      if (response.ok) {
        return { response, baseUrl };
      }
      lastResponse = response;
    } catch (error: unknown) {
      lastError = error instanceof Error ? error : new Error('Unknown bridge error');
    }
  }

  if (lastResponse) {
    return { response: lastResponse, baseUrl: lastBaseUrl };
  }

  throw lastError ?? new Error('Unknown bridge error');
}

async function proxyJson(
  res: express.Response,
  pathname: string,
  query: Record<string, unknown> = {},
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
  } = {},
): Promise<void> {
  try {
    const { response } = await fetchFromStockPy(pathname, query, options);
    const contentType = response.headers.get('content-type') ?? 'application/json';
    const raw = await response.text();
    res.status(response.status);
    res.setHeader('Content-Type', contentType);
    res.send(raw);
  } catch (error: unknown) {
    res.status(502).json({
      error: 'stock_py_bridge_unavailable',
      detail: error instanceof Error ? error.message : 'Unknown bridge error',
    });
  }
}

router.get('/paper-account', async (_req, res) => {
  await proxyJson(res, '/v1/paper-account');
});

router.get('/paper-account/fills', async (req, res) => {
  await proxyJson(res, '/v1/paper-account/fills', {
    limit: req.query.limit ?? 20,
  });
});

router.get('/strategy-incubation/promotions', async (req, res) => {
  await proxyJson(res, '/v1/strategy-incubation/promotions', {
    timeframe: req.query.timeframe ?? '1d',
    limit: req.query.limit ?? 8,
  });
});

router.get('/factor-snapshots', async (req, res) => {
  await proxyJson(res, '/v1/factor-snapshots', {
    limit: req.query.limit ?? 20,
  });
});

router.get('/factor-snapshots/:symbol', async (req, res) => {
  await proxyJson(res, `/v1/factor-snapshots/${encodeURIComponent(req.params.symbol)}`);
});

router.get('/tradingagents/reviews/:reviewId/feedback', async (req, res) => {
  await proxyJson(
    res,
    `/v1/tradingagents/reviews/${encodeURIComponent(req.params.reviewId)}/feedback`,
    { limit: req.query.limit ?? 20 },
  );
});

router.post('/tradingagents/reviews/:reviewId/feedback', async (req, res) => {
  await proxyJson(
    res,
    `/v1/tradingagents/reviews/${encodeURIComponent(req.params.reviewId)}/feedback`,
    {},
    {
      method: 'POST',
      body: req.body ?? {},
    },
  );
});

router.get('/status', async (_req, res) => {
  const [db, redisOk] = await Promise.all([checkDbHealth(), checkRedisHealth()]);
  const stockStatus = {
    key: 'stock',
    label: 'stock',
    role: '预警推送前端 + 用户反馈',
    mode: 'online',
    status: db && redisOk ? 'healthy' : 'degraded',
    configured: true,
    detail: db && redisOk
      ? 'desktop bridge / alerts / feedback ready'
      : 'desktop bridge dependencies degraded',
    endpoint: null,
    updated_at: new Date().toISOString(),
    meta: {
      services: { db, redis: redisOk },
      alerts: getAlertCount(),
    },
  };

  let lastFailure: { detail: string; endpoint: string } | null = null;

  for (const baseUrl of resolveStockPyBaseUrls()) {
    try {
      const response = await fetch(buildUpstreamUrl(baseUrl, '/v1/integrations/status'), {
        method: 'GET',
        signal: AbortSignal.timeout(resolveTimeoutMs()),
        headers: {
          Accept: 'application/json',
        },
      });
      const payload = await response.json().catch(() => null);
      if (response.ok && payload && Array.isArray(payload.projects)) {
        res.json({
          generated_at: payload.generated_at ?? new Date().toISOString(),
          projects: [stockStatus, ...payload.projects],
        });
        return;
      }
      lastFailure = {
        detail: response.ok ? 'stock-py status upstream returned an invalid payload' : `stock-py status upstream returned ${response.status}`,
        endpoint: baseUrl,
      };
    } catch (error: unknown) {
      lastFailure = {
        detail: error instanceof Error ? error.message : 'Unknown bridge error',
        endpoint: baseUrl,
      };
    }
  }

  res.status(200).json({
    generated_at: new Date().toISOString(),
    projects: [
      stockStatus,
      {
        key: 'stock_py',
        label: 'stock-py',
        role: '控制平面主脑',
        mode: 'online',
        status: 'degraded',
        configured: true,
        detail: lastFailure?.detail ?? 'Unknown bridge error',
        endpoint: lastFailure?.endpoint ?? resolveStockPyBaseUrls()[0] ?? DEFAULT_STOCK_PY_BASE_URLS[0],
        updated_at: new Date().toISOString(),
        meta: {},
      },
    ],
  });
});

export default router;
