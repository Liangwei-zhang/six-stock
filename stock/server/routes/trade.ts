import { Router } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { validate } from '../middleware/validate.js';
import { query, queryOne, transaction } from '../db/pool.js';
import { config } from '../core/config.js';

const router = Router();

interface TradeExtraShape {
  sellStageId?: string | null;
  sellPlan?: {
    baseShares?: number;
    stages?: Array<{
      id: string;
      label: string;
      triggerPct: number;
      sellPct: number;
    }>;
  };
  sellProgress?: {
    completedStageIds?: string[];
  };
  [key: string]: unknown;
}

interface PortfolioExtraShape {
  sell_plan?: {
    baseShares: number;
    stages: Array<{
      id: string;
      label: string;
      triggerPct: number;
      sellPct: number;
    }>;
  };
  sell_progress?: {
    completedStageIds: string[];
  };
  [key: string]: unknown;
}

function verifyLinkToken(
  tradeRow: { user_id: string; link_token: string; link_sig: string; symbol: string },
  token: string,
): boolean {
  if (tradeRow.link_token !== token) return false;
  const expected = crypto.createHmac('sha256', config.TRADE_LINK_SECRET)
    .update(`${token}:${tradeRow.user_id}:${tradeRow.symbol}`)
    .digest('hex');

  return crypto.timingSafeEqual(
    Buffer.from(tradeRow.link_sig),
    Buffer.from(expected),
  );
}

function parseJsonObject<T extends object>(value: unknown): T {
  if (!value) return {} as T;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as T : {} as T;
    } catch {
      return {} as T;
    }
  }
  return typeof value === 'object' && !Array.isArray(value) ? value as T : {} as T;
}

function resetPortfolioSellProgress(
  currentExtra: unknown,
  shares: number,
  tradeExtra: TradeExtraShape,
): PortfolioExtraShape {
  const parsed = parseJsonObject<PortfolioExtraShape>(currentExtra);
  const stages = Array.isArray(tradeExtra.sellPlan?.stages) ? tradeExtra.sellPlan!.stages : parsed.sell_plan?.stages ?? [];

  return {
    ...parsed,
    sell_plan: {
      baseShares: shares,
      stages,
    },
    sell_progress: {
      completedStageIds: [],
    },
  };
}

function markSellStageCompleted(currentExtra: unknown, tradeExtra: TradeExtraShape): PortfolioExtraShape {
  const parsed = parseJsonObject<PortfolioExtraShape>(currentExtra);
  const existingCompleted = new Set(parsed.sell_progress?.completedStageIds ?? []);
  if (tradeExtra.sellStageId) existingCompleted.add(tradeExtra.sellStageId);

  return {
    ...parsed,
    sell_plan: {
      baseShares: parsed.sell_plan?.baseShares ?? tradeExtra.sellPlan?.baseShares ?? 0,
      stages: parsed.sell_plan?.stages ?? tradeExtra.sellPlan?.stages ?? [],
    },
    sell_progress: {
      completedStageIds: [...existingCompleted],
    },
  };
}

const confirmQuerySchema = z.object({
  action: z.enum(['accept', 'ignore']),
  t: z.string().min(1),
});

const tradeInfoQuerySchema = z.object({
  t: z.string().min(1),
});

interface TradeRow {
  id: string;
  user_id: string;
  symbol: string;
  action: string;
  suggested_shares: string;
  suggested_price: string;
  suggested_amount: string;
  status: string;
  link_token: string;
  link_sig: string;
  expires_at: string;
  extra?: unknown;
}

async function getTradeRow(id: string): Promise<TradeRow | null> {
  return queryOne<TradeRow>(
    `SELECT * FROM trade_log WHERE id = $1`,
    [id],
  );
}

async function getTradeRowForUser(id: string, userId: string): Promise<TradeRow | null> {
  return queryOne<TradeRow>(
    `SELECT * FROM trade_log WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );
}

function isTradeExpired(trade: Pick<TradeRow, 'expires_at'>): boolean {
  return new Date(trade.expires_at) < new Date();
}

function serializeTrade(trade: TradeRow) {
  return {
    id: trade.id,
    symbol: trade.symbol,
    action: trade.action,
    suggested_shares: parseFloat(trade.suggested_shares),
    suggested_price: parseFloat(trade.suggested_price),
    suggested_amount: parseFloat(trade.suggested_amount),
    status: trade.status,
  };
}

function getTradeUnavailableError(trade: TradeRow): string | null {
  if (trade.status !== 'pending') {
    return 'This trade has already been processed';
  }

  if (isTradeExpired(trade)) {
    return 'This trade has expired';
  }

  return null;
}

async function ignoreTrade(id: string): Promise<void> {
  await query(
    `UPDATE trade_log SET status = 'ignored', confirmed_at = now() WHERE id = $1`,
    [id],
  );
}

async function acknowledgeTradeReceipts(tradeId: string, userId: string): Promise<void> {
  await query(
    `UPDATE message_receipts
        SET opened_at = COALESCE(opened_at, now()),
            acknowledged_at = COALESCE(acknowledged_at, now()),
            manual_follow_up_status = CASE
              WHEN manual_follow_up_status <> 'none'::receipt_follow_up_status THEN 'resolved'::receipt_follow_up_status
              ELSE manual_follow_up_status
            END,
            manual_follow_up_updated_at = CASE
              WHEN manual_follow_up_status <> 'none'::receipt_follow_up_status THEN now()
              ELSE manual_follow_up_updated_at
            END,
            updated_at = now()
      WHERE trade_id = $1 AND user_id = $2`,
    [tradeId, userId],
  );
}

async function applyTradeExecution(
  trade: TradeRow,
  actualShares: number,
  actualPrice: number,
  nextStatus: 'confirmed' | 'adjusted',
): Promise<number> {
  const actualAmount = parseFloat((actualShares * actualPrice).toFixed(2));
  const tradeExtra = parseJsonObject<TradeExtraShape>(trade.extra);

  await transaction(async client => {
    const shares = actualShares;
    const price = actualPrice;

    if (trade.action === 'buy' || trade.action === 'add') {
      await client.query(
        `INSERT INTO user_portfolio (user_id, symbol, shares, avg_cost, total_capital)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, symbol) DO UPDATE SET
           avg_cost = (user_portfolio.shares * user_portfolio.avg_cost + $3 * $4)
                      / (user_portfolio.shares + $3),
           shares = user_portfolio.shares + $3,
           total_capital = (user_portfolio.shares + $3) *
                           ((user_portfolio.shares * user_portfolio.avg_cost + $3 * $4)
                            / (user_portfolio.shares + $3)),
           updated_at = now()`,
        [trade.user_id, trade.symbol, shares, price, actualAmount],
      );
    } else if (trade.action === 'sell') {
      const existing = await client.query<{
        shares: string;
        avg_cost: string;
        extra: unknown;
      }>(
        `SELECT shares, avg_cost, extra FROM user_portfolio
         WHERE user_id = $1 AND symbol = $2`,
        [trade.user_id, trade.symbol],
      );

      if (existing.rows.length > 0) {
        const remain = parseFloat(existing.rows[0].shares) - shares;

        if (remain <= 0.001) {
          await client.query(
            `DELETE FROM user_portfolio WHERE user_id = $1 AND symbol = $2`,
            [trade.user_id, trade.symbol],
          );
        } else {
          const nextExtra = markSellStageCompleted(existing.rows[0].extra, tradeExtra);
          await client.query(
            `UPDATE user_portfolio SET shares = $3,
             total_capital = $3 * avg_cost,
             extra = $4,
             updated_at = now()
             WHERE user_id = $1 AND symbol = $2`,
            [trade.user_id, trade.symbol, remain, JSON.stringify(nextExtra)],
          );
        }
      }
    }

    await client.query(
      `UPDATE trade_log SET
         status = $2::trade_status,
         actual_shares = $3,
         actual_price = $4,
         actual_amount = $5,
         confirmed_at = now()
       WHERE id = $1`,
      [trade.id, nextStatus, actualShares, actualPrice, actualAmount],
    );
  });

  if (trade.action === 'buy' || trade.action === 'add') {
    const row = await queryOne<{ shares: string; extra: unknown }>(
      `SELECT shares, extra FROM user_portfolio WHERE user_id = $1 AND symbol = $2`,
      [trade.user_id, trade.symbol],
    );
    if (row) {
      const nextExtra = resetPortfolioSellProgress(row.extra, parseFloat(row.shares), tradeExtra);
      await query(
        `UPDATE user_portfolio SET extra = $3, updated_at = now()
         WHERE user_id = $1 AND symbol = $2`,
        [trade.user_id, trade.symbol, JSON.stringify(nextExtra)],
      );
    }
  }

  return actualAmount;
}

router.get(
  '/:id/info',
  validate(tradeInfoQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { t } = req.query as { t: string };

    const trade = await getTradeRow(id);

    if (!trade) return res.status(404).json({ error: 'Trade record not found' });
    if (!verifyLinkToken(trade, t)) return res.status(403).json({ error: 'Invalid link token' });

    res.json({
      trade: serializeTrade(trade),
      isExpired: isTradeExpired(trade),
      expiresAt: trade.expires_at,
    });
  }),
);

router.get(
  '/:id/app-info',
  authMiddleware,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const trade = await getTradeRowForUser(id, req.userId!);

    if (!trade) return res.status(404).json({ error: 'Trade record not found' });

    res.json({
      trade: serializeTrade(trade),
      isExpired: isTradeExpired(trade),
      expiresAt: trade.expires_at,
    });
  }),
);

router.get(
  '/:id/confirm',
  validate(confirmQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { action, t } = req.query as { action: 'accept' | 'ignore'; t: string };

    const trade = await getTradeRow(id);

    if (!trade) return res.status(404).send(renderPage('X', 'Trade record not found'));
    if (trade.status !== 'pending') {
      return res.send(renderPage('i', `This suggestion is already ${statusLabel(trade.status)} and does not need another action.`));
    }
    if (isTradeExpired(trade)) {
      return res.send(renderPage('!', 'This confirmation link has expired. Links are valid for 24 hours.'));
    }
    if (!verifyLinkToken(trade, t)) {
      return res.status(403).send(renderPage('!', 'This link is invalid or no longer available.'));
    }

    return res.send(renderConfirmPage({
      id,
      token: t,
      action,
      symbol: trade.symbol,
      tradeAction: trade.action,
      suggestedShares: parseFloat(trade.suggested_shares),
      suggestedPrice: parseFloat(trade.suggested_price),
      suggestedAmount: parseFloat(trade.suggested_amount),
    }));
  }),
);

router.post(
  '/:id/confirm',
  validate(confirmQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { action, t } = req.query as { action: 'accept' | 'ignore'; t: string };

    const trade = await getTradeRow(id);

    if (!trade) return res.status(404).send(renderPage('X', 'Trade record not found'));
    if (trade.status !== 'pending') {
      return res.send(renderPage('i', `This suggestion is already ${statusLabel(trade.status)} and does not need another action.`));
    }
    if (isTradeExpired(trade)) {
      return res.send(renderPage('!', 'This confirmation link has expired. Links are valid for 24 hours.'));
    }
    if (!verifyLinkToken(trade, t)) {
      return res.status(403).send(renderPage('!', 'This link is invalid or no longer available.'));
    }

    if (action === 'ignore') {
      await ignoreTrade(id);
      await acknowledgeTradeReceipts(trade.id, trade.user_id);
      return res.send(renderPage('OK', 'This suggestion has been ignored.'));
    }

    await applyTradeExecution(
      trade,
      parseFloat(trade.suggested_shares),
      parseFloat(trade.suggested_price),
      'confirmed',
    );
    await acknowledgeTradeReceipts(trade.id, trade.user_id);

    return res.send(renderPage('OK', 'Confirmed. Your portfolio has been updated automatically.'));
  }),
);

router.post(
  '/:id/app-confirm',
  authMiddleware,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const trade = await getTradeRowForUser(id, req.userId!);

    if (!trade) return res.status(404).json({ error: 'Trade record not found' });

    const unavailableError = getTradeUnavailableError(trade);
    if (unavailableError) {
      return res.status(400).json({ error: unavailableError });
    }

    await applyTradeExecution(
      trade,
      parseFloat(trade.suggested_shares),
      parseFloat(trade.suggested_price),
      'confirmed',
    );
    await acknowledgeTradeReceipts(trade.id, trade.user_id);

    res.json({ message: 'Trade confirmed' });
  }),
);

router.post(
  '/:id/app-ignore',
  authMiddleware,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const trade = await getTradeRowForUser(id, req.userId!);

    if (!trade) return res.status(404).json({ error: 'Trade record not found' });

    const unavailableError = getTradeUnavailableError(trade);
    if (unavailableError) {
      return res.status(400).json({ error: unavailableError });
    }

    await ignoreTrade(id);
    await acknowledgeTradeReceipts(trade.id, trade.user_id);
    res.json({ message: 'Trade ignored' });
  }),
);

const adjustSchema = z.object({
  actual_shares: z.number().positive(),
  actual_price: z.number().positive(),
});

router.post(
  '/:id/adjust',
  validate(adjustSchema),
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { t } = req.query as { t?: string };
    const { actual_shares, actual_price } = req.body as z.infer<typeof adjustSchema>;

    if (!t) return res.status(400).json({ error: 'Missing verification token' });

    const trade = await getTradeRow(id);

    if (!trade) return res.status(404).json({ error: 'Trade record not found' });
    if (trade.status !== 'pending') return res.status(400).json({ error: 'This trade has already been processed' });
    if (isTradeExpired(trade)) return res.status(400).json({ error: 'This link has expired' });
    if (!verifyLinkToken(trade, t)) return res.status(403).json({ error: 'Invalid link token' });

    const actualAmount = await applyTradeExecution(trade, actual_shares, actual_price, 'adjusted');
    await acknowledgeTradeReceipts(trade.id, trade.user_id);

    res.json({ message: 'Actual execution recorded', actual_amount: actualAmount });
  }),
);

router.post(
  '/:id/app-adjust',
  authMiddleware,
  validate(adjustSchema),
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { actual_shares, actual_price } = req.body as z.infer<typeof adjustSchema>;
    const trade = await getTradeRowForUser(id, req.userId!);

    if (!trade) return res.status(404).json({ error: 'Trade record not found' });

    const unavailableError = getTradeUnavailableError(trade);
    if (unavailableError) {
      return res.status(400).json({ error: unavailableError });
    }

    const actualAmount = await applyTradeExecution(trade, actual_shares, actual_price, 'adjusted');
    await acknowledgeTradeReceipts(trade.id, trade.user_id);

    res.json({ message: 'Actual execution recorded', actual_amount: actualAmount });
  }),
);

function statusLabel(status: string): string {
  const map: Record<string, string> = {
    confirmed: 'confirmed',
    adjusted: 'adjusted',
    ignored: 'ignored',
    expired: 'expired',
  };

  return map[status] ?? status;
}

function renderPage(emoji: string, msg: string): string {
  return `<!DOCTYPE html><html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Stock Signal</title>
<style>body{font-family:sans-serif;display:flex;justify-content:center;align-items:center;
min-height:100dvh;margin:0;background:#f0f2f5}
.card{background:#fff;border-radius:20px;padding:40px 32px;text-align:center;
max-width:320px;box-shadow:0 4px 20px rgba(0,0,0,.08)}
.emoji{font-size:56px;margin-bottom:16px}
p{color:#555;font-size:15px;line-height:1.6}
a{color:#1677ff;font-size:13px}</style></head>
<body><div class="card">
<div class="emoji">${emoji}</div>
<p>${msg}</p>
<a href="/">Back to Home</a>
</div></body></html>`;
}

function renderConfirmPage(params: {
  id: string;
  token: string;
  action: 'accept' | 'ignore';
  symbol: string;
  tradeAction: string;
  suggestedShares: number;
  suggestedPrice: number;
  suggestedAmount: number;
}): string {
  const actionLabel = params.action === 'ignore' ? 'Ignore suggestion' : 'Confirm suggestion';
  const helperText = params.action === 'ignore'
    ? 'Ignoring will close this pending suggestion without updating the portfolio.'
    : 'Confirming will update the portfolio using the suggested execution values shown below.';

  return `<!DOCTYPE html><html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Confirm stock signal</title>
<style>
body{font-family:sans-serif;display:flex;justify-content:center;align-items:center;min-height:100dvh;margin:0;background:#f0f2f5}
.card{background:#fff;border-radius:20px;padding:32px;text-align:left;max-width:420px;box-shadow:0 4px 20px rgba(0,0,0,.08)}
.chip{display:inline-block;background:#eef7f0;color:#256d3d;border-radius:999px;padding:4px 10px;font-size:12px;margin-bottom:14px}
.meta{color:#555;font-size:14px;line-height:1.8;margin:16px 0}
.actions{display:flex;gap:12px;margin-top:20px}
button,a{appearance:none;border:none;border-radius:12px;padding:12px 16px;font-size:14px;text-decoration:none;cursor:pointer}
button{background:#1677ff;color:#fff}
a{background:#f5f5f5;color:#333}
.muted{color:#777;font-size:13px;line-height:1.6}
</style></head>
<body><div class="card">
<div class="chip">${params.tradeAction.toUpperCase()} · ${params.symbol}</div>
<h2 style="margin:0 0 8px">${actionLabel}</h2>
<div class="muted">${helperText}</div>
<div class="meta">
  <div>Suggested shares: <strong>${params.suggestedShares}</strong></div>
  <div>Suggested price: <strong>$${params.suggestedPrice.toFixed(2)}</strong></div>
  <div>Suggested amount: <strong>$${params.suggestedAmount.toFixed(2)}</strong></div>
</div>
<form method="POST" action="/api/trade/${params.id}/confirm?action=${params.action}&t=${encodeURIComponent(params.token)}">
  <div class="actions">
    <button type="submit">${actionLabel}</button>
    <a href="/trade/adjust?id=${params.id}&t=${encodeURIComponent(params.token)}">Adjust execution</a>
  </div>
</form>
</div></body></html>`;
}

export default router;
