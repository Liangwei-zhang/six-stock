import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { config } from '../core/config.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { validate } from '../middleware/validate.js';
import {
  distributeDesktopSignal,
  type DesktopSignalPayload,
} from '../services/desktopSignalService.js';

const router = Router();

const alertSchema = z.object({
  symbol: z.string().min(1).max(20).transform(value => value.trim().toUpperCase()),
  type: z.enum(['buy', 'sell', 'top', 'bottom']),
  level: z.enum(['high', 'medium', 'low']).optional(),
  price: z.number().positive(),
  score: z.number().min(0).max(100),
  reasons: z.array(z.string().min(1)).max(10).default([]),
  message: z.string().max(1000).optional(),
  timestamp: z.number().int().positive().optional(),
  takeProfit: z.number().positive().optional(),
  stopLoss: z.number().positive().optional(),
  confirmationLevel: z.enum(['full', 'partial']).optional(),
});

const payloadSchema = z.object({
  source: z.string().max(50).default('desktop'),
  emittedAt: z.number().int().positive().optional(),
  alert: alertSchema,
  analysis: z.record(z.string(), z.unknown()).optional(),
});

function requireBearer(req: Request, res: Response, next: NextFunction): void {
  if (!config.INTERNAL_TOKEN) {
    if (config.NODE_ENV === 'production') {
      res.status(401).json({ error: 'INTERNAL_TOKEN is not configured, signal ingest is disabled' });
      return;
    }
    next();
    return;
  }

  const auth = req.headers.authorization ?? '';
  if (auth !== `Bearer ${config.INTERNAL_TOKEN}`) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  next();
}

router.post(
  '/desktop',
  requireBearer,
  validate(payloadSchema),
  asyncHandler(async (req, res) => {
    const routedAs = await distributeDesktopSignal(req.body as DesktopSignalPayload);
    res.status(202).json({ ok: true, routedAs });
  }),
);

export default router;
