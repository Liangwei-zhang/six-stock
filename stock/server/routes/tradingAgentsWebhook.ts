import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { config } from '../core/config.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { normalizeTradingAgentsStockProjection } from '../services/tradingAgentsProjection.js';
import { upsertTradingAgentsProjection } from '../services/tradingAgentsRepository.js';

const router = Router();

const projectionSchema = z.object({
  request_id: z.string().min(1),
  job_id: z.string().min(1),
  ticker: z.string().min(1).max(20).transform(value => value.trim().toUpperCase()),
  analysis_date: z.string().min(1),
  tradingagents_status: z.enum(['queued', 'running', 'succeeded', 'failed', 'canceled']),
  final_action: z.string().nullable().optional(),
  decision_summary: z.string().nullable().optional(),
  error_code: z.string().nullable().optional(),
  error_message: z.string().nullable().optional(),
  report_uri: z.string().nullable().optional(),
  result_uri: z.string().nullable().optional(),
  youtube_video_id: z.string().nullable().optional(),
  youtube_url: z.string().nullable().optional(),
  result_payload: z.record(z.string(), z.unknown()).nullable().optional(),
  attempt_count: z.number().int().nonnegative().nullable().optional(),
  started_at: z.string().nullable().optional(),
  finished_at: z.string().nullable().optional(),
  duration_ms: z.number().int().nonnegative().nullable().optional(),
});

const webhookSchema = z.object({
  event: z.literal('job_terminal'),
  delivered_at: z.string().optional(),
  projection: projectionSchema,
});

function requireTradingAgentsWebhookAuth(req: Request, res: Response, next: NextFunction): void {
  const token = config.TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN?.trim();
  if (!token) {
    if (config.NODE_ENV === 'production') {
      res.status(503).json({ error: 'TradingAgents webhook token is not configured' });
      return;
    }
    next();
    return;
  }

  const authorization = req.headers.authorization ?? '';
  if (authorization !== `Bearer ${token}`) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  next();
}

router.post(
  '/job-terminal',
  requireTradingAgentsWebhookAuth,
  asyncHandler(async (req, res) => {
    if (req.headers['x-tradingagents-event'] !== 'job_terminal') {
      return res.status(400).json({ error: 'Invalid TradingAgents event header' });
    }

    const parsed = webhookSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid TradingAgents webhook payload', detail: parsed.error.flatten() });
    }

    const projection = normalizeTradingAgentsStockProjection(parsed.data.projection);
    if (!projection) {
      return res.status(400).json({ error: 'Unable to normalize TradingAgents projection payload' });
    }

    await upsertTradingAgentsProjection(projection, {
      source: 'webhook',
      observedAt: parsed.data.delivered_at,
    });

    res.status(202).json({ ok: true, requestId: projection.request_id });
  }),
);

export default router;