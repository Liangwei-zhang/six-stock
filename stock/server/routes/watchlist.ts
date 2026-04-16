import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { validate } from '../middleware/validate.js';
import { query, queryOne } from '../db/pool.js';
import { markActiveSymbolsDirty } from '../services/activeSymbols.js';

const router = Router();
router.use(authMiddleware);

// 查詢 user plan 的最大關注數
async function getMaxWatchlist(userId: string): Promise<number> {
  const row = await queryOne<{ plan: string }>(
    `SELECT plan FROM users WHERE id = $1`,
    [userId]
  );
  if (!row) return 10;
  const limits: Record<string, number> = { free: 5, pro: 10, max: 20, premium: 20 };
  return limits[row.plan] ?? 10;
}

const addSchema = z.object({
  symbol:    z.string().trim().min(1).max(20).transform(s => s.toUpperCase()),
  min_score: z.coerce.number().int().min(0).max(100).default(65),
  notify:    z.boolean().default(true),
});

const updateSchema = z.object({
  min_score: z.number().int().min(0).max(100).optional(),
  notify:    z.boolean().optional(),
});

/** GET /api/watchlist */
router.get('/', asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const rows = await query(
    `SELECT w.id, w.symbol, w.notify, w.min_score, w.created_at,
            s.name, s.name_zh, s.asset_type, s.sector
     FROM user_watchlist w
     LEFT JOIN symbols s ON s.symbol = w.symbol
     WHERE w.user_id = $1
     ORDER BY w.created_at DESC`,
    [userId]
  );
  res.json(rows);
}));

/** POST /api/watchlist */
router.post('/', validate(addSchema), asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const { symbol, min_score, notify } = req.body as z.infer<typeof addSchema>;

  const existing = await queryOne<{ id: string }>(
    `SELECT id::text AS id
     FROM user_watchlist
     WHERE user_id = $1
       AND UPPER(BTRIM(symbol)) = $2
     LIMIT 1`,
    [userId, symbol],
  );

  if (!existing) {
    const [countRow, max] = await Promise.all([
      queryOne<{ count: string }>(
        `SELECT COUNT(*) as count FROM user_watchlist WHERE user_id = $1`,
        [userId]
      ),
      getMaxWatchlist(userId),
    ]);
    if (Number(countRow?.count ?? 0) >= max) {
      return res.status(400).json({
        error: `Watchlist limit reached (${max} symbols)`,
      });
    }
  }

  // 確保 symbol 存在（若不存在則自動創建佔位）
  await query(
    `INSERT INTO symbols (symbol, name) VALUES ($1, $1)
     ON CONFLICT (symbol) DO NOTHING`,
    [symbol]
  );

  const row = existing
    ? await queryOne(
      `UPDATE user_watchlist
       SET symbol = $3,
           notify = $4,
           min_score = $5
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [existing.id, userId, symbol, notify, min_score]
    )
    : await queryOne(
      `INSERT INTO user_watchlist (user_id, symbol, notify, min_score)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [userId, symbol, notify, min_score]
    );

  await markActiveSymbolsDirty();

  res.status(existing ? 200 : 201).json(row);
}));

/** PUT /api/watchlist/:id */
router.put('/:id', validate(updateSchema), asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const { id } = req.params;
  const body = req.body as z.infer<typeof updateSchema>;

  const updates: string[] = [];
  const params: unknown[] = [id, userId];
  if (body.min_score !== undefined) { params.push(body.min_score); updates.push(`min_score = $${params.length}`); }
  if (body.notify !== undefined)    { params.push(body.notify);    updates.push(`notify = $${params.length}`);    }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No valid fields to update' });
  }

  const row = await queryOne(
    `UPDATE user_watchlist SET ${updates.join(', ')}
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    params
  );
  if (!row) return res.status(404).json({ error: 'Watchlist item not found' });

  await markActiveSymbolsDirty();
  res.json(row);
}));

/** DELETE /api/watchlist/:id */
router.delete('/:id', asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const { id } = req.params;

  const row = await queryOne(
    `DELETE FROM user_watchlist WHERE id = $1 AND user_id = $2 RETURNING symbol`,
    [id, userId]
  );
  if (!row) return res.status(404).json({ error: 'Watchlist item not found' });

  await markActiveSymbolsDirty();
  res.json({ message: 'Deleted successfully' });
}));

export default router;
