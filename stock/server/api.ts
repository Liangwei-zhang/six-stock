import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { WebSocket, WebSocketServer } from 'ws';
import { config, corsOrigins } from './core/config.js';
import { pool } from './db/pool.js';
import { redis } from './core/cache.js';
import { blacklistMiddleware, rateLimiter } from './middleware/rateLimiter.js';
import { requestLogger } from './core/monitoring.js';
import { pushBridgeAlert, getBridgeAlerts, subscribeBridgeAlerts } from './core/bridgeState.js';
import healthRouter from './routes/health.js';
import monitoringRouter from './routes/monitoring.js';
import authRouter from './routes/auth.js';
import accountRouter from './routes/account.js';
import watchlistRouter from './routes/watchlist.js';
import portfolioRouter from './routes/portfolio.js';
import searchRouter from './routes/search.js';
import tradeRouter from './routes/trade.js';
import notificationRouter from './routes/notification.js';
import signalIngestRouter from './routes/signalIngest.js';
import tradingAgentsWebhookRouter from './routes/tradingAgentsWebhook.js';
import stockPyBridgeRouter from './routes/stockPyBridge.js';

const app = express();

app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: false,
  hsts: { maxAge: 31_536_000, includeSubDomains: true },
}));

app.use(cors({
  origin: corsOrigins,
  credentials: true,
}));

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

app.use(blacklistMiddleware);
app.use(requestLogger);

const YAHOO_SYMBOL_RE = /^[A-Za-z0-9.\-^=:]{1,20}$/;
const YAHOO_ALLOWED_PARAMS = new Set([
  'interval',
  'range',
  'period1',
  'period2',
  'events',
  'includePrePost',
]);

app.get(
  '/api/yahoo/:symbol',
  rateLimiter(120, 60),
  async (req, res) => {
    const { symbol } = req.params;
    if (!YAHOO_SYMBOL_RE.test(symbol)) {
      res.status(400).json({ error: 'Invalid symbol format' });
      return;
    }

    const filteredParams = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query as Record<string, string>)) {
      if (YAHOO_ALLOWED_PARAMS.has(key)) {
        filteredParams.set(key, value);
      }
    }

    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${filteredParams.toString()}`;

    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StockSignal/2.0)' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        res.status(response.status).json({ error: `Yahoo returned ${response.status}` });
        return;
      }
      res.json(await response.json());
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Proxy error' });
    }
  },
);

const BINANCE_ALLOWED_PATH_RE = /^\/?(api\/v3\/(ping|ticker|klines|depth|trades|exchangeInfo)|fapi\/v1\/(klines|ticker|depth))/;
const BINANCE_ALLOWED_PARAMS = new Set([
  'symbol',
  'interval',
  'limit',
  'startTime',
  'endTime',
]);

app.get(
  /^\/api\/binance\/(.+)$/,
  rateLimiter(120, 60),
  async (req, res) => {
    const upstreamPath = String(req.params[0] ?? '');
    if (!BINANCE_ALLOWED_PATH_RE.test(upstreamPath)) {
      res.status(403).json({ error: 'This Binance endpoint is not allowed' });
      return;
    }

    const filteredParams = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query as Record<string, string>)) {
      if (BINANCE_ALLOWED_PARAMS.has(key)) {
        filteredParams.set(key, value);
      }
    }

    const url = `https://api.binance.com/${upstreamPath}${filteredParams.size ? `?${filteredParams.toString()}` : ''}`;

    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StockSignal/2.0)' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        res.status(response.status).json({ error: `Binance returned ${response.status}` });
        return;
      }
      res.json(await response.json());
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Proxy error' });
    }
  },
);

app.use('/health', healthRouter);
app.use('/api/monitoring', monitoringRouter);
app.use('/api/auth', authRouter);
app.use('/api/account', accountRouter);
app.use('/api/watchlist', watchlistRouter);
app.use('/api/portfolio', portfolioRouter);
app.use('/api/search', searchRouter);
app.use('/api/trade', tradeRouter);
app.use('/api/notifications', notificationRouter);
app.use('/api/signals', signalIngestRouter);
app.use('/internal/integrations/tradingagents', tradingAgentsWebhookRouter);
app.use('/integrations', stockPyBridgeRouter);

// ── 桌面橋接器：警報收集 ──
app.get('/alerts', (_req, res) => {
  res.json(getBridgeAlerts());
});

app.post('/alerts', rateLimiter(300, 60), (req, res) => {
  const body = req.body as Record<string, unknown>;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Invalid body' });
    return;
  }
  pushBridgeAlert({
    source: typeof body.source === 'string' ? body.source : 'desktop',
    emittedAt: typeof body.emittedAt === 'number' ? body.emittedAt : Date.now(),
    alert: body.alert,
    analysis: body.analysis,
  });
  res.json({ ok: true });
});

// ── 桌面橋接器：Telegram 轉發 ──
app.post('/api/telegram', rateLimiter(30, 60), async (req, res) => {
  const body = req.body as Record<string, unknown>;
  if (!body || typeof body.message !== 'string' || !body.message.trim()) {
    res.status(400).json({ error: 'message is required' });
    return;
  }

  const targetsRaw = config.TELEGRAM_TARGETS;
  if (!targetsRaw) {
    res.status(202).json({ ok: true, sent: 0, total: 0, skipped: true, reason: 'telegram_not_configured' });
    return;
  }

  let targets: Array<{ botToken: string; chatId: string; name?: string }>;
  try {
    targets = JSON.parse(targetsRaw) as typeof targets;
    if (!Array.isArray(targets) || targets.length === 0) throw new Error('empty');
  } catch {
    res.status(500).json({ error: 'Invalid TELEGRAM_TARGETS format' });
    return;
  }

  const message = body.message.trim();
  const results = await Promise.allSettled(
    targets.map(t =>
      fetch(`https://api.telegram.org/bot${t.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: t.chatId, text: message }),
      })
    )
  );

  const sent = results.filter(r => r.status === 'fulfilled').length;
  res.json({ ok: true, sent, total: targets.length });
});

app.use((_req, res) => {
  res.status(404).json({ error: '接口不存在' });
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  console.error('[API Error]', message, stack ?? '');
  res.status(500).json({
    error: '服务器内部错误',
    ...(config.NODE_ENV !== 'production' ? { detail: message } : {}),
  });
});

const PORT = config.PORT;

redis.connect().catch((err: Error) => {
  console.error('[Redis] 启动连接失败:', err.message);
});

const server = app.listen(PORT, () => {
  console.log(`API listening on http://localhost:${PORT}`);
  console.log(`Environment: ${config.NODE_ENV}`);

  if (process.send) {
    process.send('ready');
  }
});

const alertWebSocketServer = new WebSocketServer({ noServer: true });

alertWebSocketServer.on('connection', socket => {
  socket.send(JSON.stringify({ type: 'snapshot', alerts: getBridgeAlerts() }));
});

const unsubscribeBridgeAlerts = subscribeBridgeAlerts(payload => {
  const frame = JSON.stringify({ type: 'alert', payload });
  for (const client of alertWebSocketServer.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(frame);
    }
  }
});

server.on('upgrade', (request, socket, head) => {
  const requestUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
  if (requestUrl.pathname !== '/alerts/ws') {
    socket.destroy();
    return;
  }
  alertWebSocketServer.handleUpgrade(request, socket, head, ws => {
    alertWebSocketServer.emit('connection', ws, request);
  });
});

async function gracefulShutdown(signal: string): Promise<void> {
  console.log(`[API] Received ${signal}, shutting down...`);

  server.close();
  unsubscribeBridgeAlerts();
  alertWebSocketServer.close();
  await new Promise(resolve => setTimeout(resolve, 2000));

  await Promise.allSettled([
    pool.end().then(() => console.log('[DB] Pool closed')),
    redis.quit().then(() => console.log('[Redis] Closed')),
  ]);

  console.log('[API] Shutdown complete');
  process.exit(0);
}

process.once('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.once('SIGINT', () => void gracefulShutdown('SIGINT'));

export default app;
