import type { Request, Response, NextFunction } from 'express';
import { authMiddleware } from './authMiddleware.js';
import { queryOne } from '../db/pool.js';
import { isAdminEmail } from '../services/userService.js';

export async function adminMiddleware(req: Request, res: Response, next: NextFunction) {
  await authMiddleware(req, res, async () => {
    const userId = req.userId;
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const user = await queryOne<{ email: string }>(
      `SELECT email FROM users WHERE id = $1`,
      [userId],
    );

    if (!user || !isAdminEmail(user.email)) {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }

    next();
  });
}
