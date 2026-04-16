import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config, corsOrigins } from './core/config.js';
import { pool } from './db/pool.js';
import { redis } from './core/cache.js';
import { blacklistMiddleware } from './middleware/rateLimiter.js';
import { requestLogger } from './core/monitoring.js';
import healthRouter from './routes/health.js';
import adminRouter from './routes/admin.js';
import runtimeMonitoringRouter from './routes/runtimeMonitoring.js';
import { startBacktestRefreshScheduler } from './services/backtestRefreshScheduler.js';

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

app.use('/health', healthRouter);
app.use('/admin-api/monitoring/runtime', runtimeMonitoringRouter);
app.use('/admin-api', adminRouter);

app.use((_req, res) => {
  res.status(404).json({ error: '接口不存在' });
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  console.error('[Admin API Error]', message, stack ?? '');
  res.status(500).json({
    error: '服务器内部错误',
    ...(config.NODE_ENV !== 'production' ? { detail: message } : {}),
  });
});

const server = app.listen(config.ADMIN_PORT, () => {
  console.log(`Admin API listening on http://localhost:${config.ADMIN_PORT}`);
  console.log(`Environment: ${config.NODE_ENV}`);

  if (process.send) {
    process.send('ready');
  }
});

const stopBacktestRefreshScheduler = startBacktestRefreshScheduler();

async function gracefulShutdown(signal: string): Promise<void> {
  console.log(`[Admin API] Received ${signal}, shutting down...`);

  server.close();
  stopBacktestRefreshScheduler();
  await new Promise(resolve => setTimeout(resolve, 2000));

  await Promise.allSettled([
    pool.end().then(() => console.log('[DB] Pool closed')),
    redis.quit().then(() => console.log('[Redis] Closed')),
  ]);

  console.log('[Admin API] Shutdown complete');
  process.exit(0);
}

process.once('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.once('SIGINT', () => void gracefulShutdown('SIGINT'));

export default app;
