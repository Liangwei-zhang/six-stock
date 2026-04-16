import type { NextFunction, Request, Response } from 'express';
import { config } from '../core/config.js';

export function requireInternalBearer(req: Request, res: Response, next: NextFunction): void {
  if (!config.INTERNAL_TOKEN) {
    if (config.NODE_ENV === 'production') {
      res.status(401).json({ error: 'INTERNAL_TOKEN is not configured, internal monitoring endpoints are disabled' });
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