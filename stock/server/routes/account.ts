import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { validate } from '../middleware/validate.js';
import { query, queryOne, transaction } from '../db/pool.js';
import { markActiveSymbolsDirty } from '../services/activeSymbols.js';

const router = Router();
router.use(authMiddleware);

const supportedCurrencies = ['USD', 'TWD', 'CNY', 'HKD', 'JPY', 'EUR', 'GBP'] as const;
const watchlistLimits: Record<string, number> = { free: 5, pro: 10, max: 20, premium: 20 };
const portfolioLimits: Record<string, number> = { free: 3, pro: 6, max: 12, premium: 12 };

const optionalPositiveCapitalSchema = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}, z.number().optional());

const optionalCurrencySchema = z.preprocess((value) => {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toUpperCase();
  return (supportedCurrencies as readonly string[]).includes(normalized) ? normalized : undefined;
}, z.enum(supportedCurrencies).optional());

const updateAccountSchema = z.object({
  total_capital: optionalPositiveCapitalSchema,
  currency:      optionalCurrencySchema,
  name:          z.string().max(50).optional(),
  locale:        z.string().optional(),
  timezone:      z.string().optional(),
});

const watchlistSnapshotItemSchema = z.object({
  symbol: z.string().min(1).max(20).transform(s => s.toUpperCase()),
  min_score: z.coerce.number().int().min(0).max(100).default(65),
  notify: z.boolean().default(true),
});

const portfolioSnapshotItemSchema = z.object({
  symbol: z.string().min(1).max(20).transform(s => s.toUpperCase()),
  shares: z.coerce.number().int('Shares must be a whole number').positive('Shares must be greater than 0'),
  avg_cost: z.coerce.number().positive('Average cost must be greater than 0'),
  target_profit: z.coerce.number().min(0.01).max(1).default(0.15),
  stop_loss: z.coerce.number().min(0.01).max(1).default(0.08),
  notify: z.boolean().default(true),
  notes: z.string().max(200).nullable().optional(),
});

const startSubscriptionSchema = z.object({
  allow_empty_portfolio: z.boolean().optional().default(false),
  account: z.object({
    total_capital: z.coerce.number().positive('Total capital must be greater than 0'),
    currency: z.enum(supportedCurrencies),
  }).optional(),
  watchlist: z.array(watchlistSnapshotItemSchema).optional(),
  portfolio: z.array(portfolioSnapshotItemSchema).optional(),
});

type WatchlistSnapshotInput = z.infer<typeof watchlistSnapshotItemSchema>;
type PortfolioSnapshotInput = z.infer<typeof portfolioSnapshotItemSchema>;

type UserExtra = {
  subscription?: {
    status?: unknown;
    started_at?: unknown;
    last_synced_at?: unknown;
    last_sync_reason?: unknown;
    snapshot?: unknown;
  };
};

type UserAccountCoreRow = {
  name: string | null;
  email: string;
  plan: string;
  locale: string | null;
  timezone: string | null;
  extra: unknown;
  total_capital: string | null;
  currency: string | null;
};

type PortfolioBreakdownRow = {
  symbol: string;
  shares: string;
  avg_cost: string;
  total_capital: string;
};

type WatchlistSnapshotRow = {
  symbol: string;
  notify: boolean;
  min_score: string;
};

type PortfolioSnapshotRow = {
  symbol: string;
  shares: string;
  avg_cost: string;
  target_profit: string | null;
  stop_loss: string | null;
  notify: boolean | null;
  notes: string | null;
};

type UserAccountDashboardRow = UserAccountCoreRow & {
  portfolio_value: string;
  portfolio_count: string;
  portfolio_items: PortfolioBreakdownRow[] | null;
  watchlist_total: string;
  watchlist_notify_enabled: string;
  push_device_count: string;
};

function normalizeUserExtra(extra: unknown): UserExtra {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
    return {};
  }
  return extra as UserExtra;
}

function dedupeBySymbol<T extends { symbol: string }>(items: T[]): T[] {
  const next = new Map<string, T>();
  for (const item of items) {
    next.set(item.symbol, item);
  }
  return Array.from(next.values());
}

function getMaxWatchlistCount(plan: string): number {
  return watchlistLimits[plan] ?? 10;
}

function getMaxPortfolioCount(plan: string): number {
  return portfolioLimits[plan] ?? 3;
}

function buildPortfolioSnapshot(items: PortfolioSnapshotInput[]) {
  return items.map(item => ({
    ...item,
    total_capital: parseFloat((item.shares * item.avg_cost).toFixed(2)),
    notes: item.notes ?? null,
  }));
}

async function loadPersistedWatchlistSnapshot(userId: string): Promise<WatchlistSnapshotInput[]> {
  const rows = await query<WatchlistSnapshotRow>(
    `SELECT symbol, notify, min_score::text AS min_score
     FROM user_watchlist
     WHERE user_id = $1
     ORDER BY created_at DESC, symbol ASC`,
    [userId],
  );

  return dedupeBySymbol(rows.map(row => ({
    symbol: row.symbol,
    notify: row.notify,
    min_score: Number(row.min_score ?? '65'),
  })));
}

async function loadPersistedPortfolioSnapshot(userId: string) {
  const rows = await query<PortfolioSnapshotRow>(
    `SELECT symbol,
            shares::text AS shares,
            avg_cost::text AS avg_cost,
            target_profit::text AS target_profit,
            stop_loss::text AS stop_loss,
            notify,
            notes
     FROM user_portfolio
     WHERE user_id = $1
     ORDER BY updated_at DESC, symbol ASC`,
    [userId],
  );

  return buildPortfolioSnapshot(dedupeBySymbol(rows.map(row => ({
    symbol: row.symbol,
    shares: Number(row.shares),
    avg_cost: Number(row.avg_cost),
    target_profit: row.target_profit == null ? 0.15 : Number(row.target_profit),
    stop_loss: row.stop_loss == null ? 0.08 : Number(row.stop_loss),
    notify: row.notify ?? true,
    notes: row.notes,
  }))));
}

async function loadUserAccountCore(userId: string): Promise<UserAccountCoreRow | null> {
  return queryOne<UserAccountCoreRow>(
    `SELECT
       u.name,
       u.email,
       u.plan,
       u.locale,
       u.timezone,
       u.extra,
       ua.total_capital,
       ua.currency
     FROM users u
     LEFT JOIN user_account ua ON ua.user_id = u.id
     WHERE u.id = $1`,
    [userId],
  );
}

async function loadUserAccountDashboard(userId: string): Promise<UserAccountDashboardRow | null> {
  return queryOne<UserAccountDashboardRow>(
    `SELECT
       u.name,
       u.email,
       u.plan,
       u.locale,
       u.timezone,
       u.extra,
       ua.total_capital,
       ua.currency,
       COALESCE(p.portfolio_value, 0)::text AS portfolio_value,
       COALESCE(p.portfolio_count, 0)::text AS portfolio_count,
       COALESCE(p.portfolio_items, '[]'::jsonb) AS portfolio_items,
       COALESCE(w.watchlist_total, 0)::text AS watchlist_total,
       COALESCE(w.watchlist_notify_enabled, 0)::text AS watchlist_notify_enabled,
       COALESCE(ps.push_device_count, 0)::text AS push_device_count
     FROM users u
     LEFT JOIN user_account ua ON ua.user_id = u.id
     LEFT JOIN LATERAL (
       SELECT
         COALESCE(SUM(up.total_capital), 0)::numeric AS portfolio_value,
         COUNT(*)::int AS portfolio_count,
         COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'symbol', up.symbol,
               'shares', up.shares,
               'avg_cost', up.avg_cost,
               'total_capital', up.total_capital
             )
             ORDER BY up.total_capital DESC, up.symbol ASC
           ),
           '[]'::jsonb
         ) AS portfolio_items
       FROM user_portfolio up
       WHERE up.user_id = u.id
     ) p ON true
     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)::int AS watchlist_total,
         COUNT(*) FILTER (WHERE notify = true)::int AS watchlist_notify_enabled
       FROM user_watchlist
       WHERE user_id = u.id
     ) w ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS push_device_count
       FROM push_subscriptions
       WHERE user_id = u.id AND is_active = true
     ) ps ON true
     WHERE u.id = $1`,
    [userId],
  );
}

async function loadAccountChecklistSummary(userId: string): Promise<{
  watchlist_total: string;
  watchlist_notify_enabled: string;
  push_device_count: string;
}> {
  const row = await queryOne<{
    watchlist_total: string;
    watchlist_notify_enabled: string;
    push_device_count: string;
  }>(
    `SELECT
       COALESCE(w.watchlist_total, 0)::text AS watchlist_total,
       COALESCE(w.watchlist_notify_enabled, 0)::text AS watchlist_notify_enabled,
       COALESCE(ps.push_device_count, 0)::text AS push_device_count
     FROM (SELECT 1) anchor
     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)::int AS watchlist_total,
         COUNT(*) FILTER (WHERE notify = true)::int AS watchlist_notify_enabled
       FROM user_watchlist
       WHERE user_id = $1
     ) w ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS push_device_count
       FROM push_subscriptions
       WHERE user_id = $1 AND is_active = true
     ) ps ON true`,
    [userId],
  );

  return row ?? {
    watchlist_total: '0',
    watchlist_notify_enabled: '0',
    push_device_count: '0',
  };
}

async function loadStartSubscriptionSummary(userId: string): Promise<{
  watchlist_total: string;
  watchlist_notify_enabled: string;
  portfolio_count: string;
  push_device_count: string;
}> {
  const row = await queryOne<{
    watchlist_total: string;
    watchlist_notify_enabled: string;
    portfolio_count: string;
    push_device_count: string;
  }>(
    `SELECT
       COALESCE(w.watchlist_total, 0)::text AS watchlist_total,
       COALESCE(w.watchlist_notify_enabled, 0)::text AS watchlist_notify_enabled,
       COALESCE(p.portfolio_count, 0)::text AS portfolio_count,
       COALESCE(ps.push_device_count, 0)::text AS push_device_count
     FROM (SELECT 1) anchor
     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)::int AS watchlist_total,
         COUNT(*) FILTER (WHERE notify = true)::int AS watchlist_notify_enabled
       FROM user_watchlist
       WHERE user_id = $1
     ) w ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS portfolio_count
       FROM user_portfolio
       WHERE user_id = $1
     ) p ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS push_device_count
       FROM push_subscriptions
       WHERE user_id = $1 AND is_active = true
     ) ps ON true`,
    [userId],
  );

  return row ?? {
    watchlist_total: '0',
    watchlist_notify_enabled: '0',
    portfolio_count: '0',
    push_device_count: '0',
  };
}

function buildUserResponse(userRow: UserAccountCoreRow) {
  return {
    name: userRow.name,
    email: userRow.email,
    plan: userRow.plan,
    locale: userRow.locale,
    timezone: userRow.timezone,
    extra: userRow.extra,
  };
}

function buildSubscriptionState(
  extra: unknown,
  summary: {
    totalCapital: number;
    currency: string;
    watchlistCount: number;
    watchlistNotifyEnabled: number;
    portfolioCount: number;
    pushDeviceCount: number;
  },
) {
  const normalizedExtra = normalizeUserExtra(extra);
  const rawSubscription = normalizedExtra.subscription && typeof normalizedExtra.subscription === 'object'
    ? normalizedExtra.subscription
    : {};
  const rawStatus = rawSubscription.status === 'active' || rawSubscription.status === 'draft'
    ? rawSubscription.status
    : null;

  const fallbackStatus = summary.totalCapital > 0 && (summary.watchlistCount > 0 || summary.portfolioCount > 0)
    ? 'active'
    : 'draft';

  return {
    status: rawStatus ?? fallbackStatus,
    startedAt: typeof rawSubscription.started_at === 'string' ? rawSubscription.started_at : null,
    lastSyncedAt: typeof rawSubscription.last_synced_at === 'string' ? rawSubscription.last_synced_at : null,
    lastSyncReason: typeof rawSubscription.last_sync_reason === 'string' ? rawSubscription.last_sync_reason : null,
    checklist: {
      hasCapital: summary.totalCapital > 0,
      currency: summary.currency,
      watchlistCount: summary.watchlistCount,
      watchlistNotifyEnabled: summary.watchlistNotifyEnabled,
      portfolioCount: summary.portfolioCount,
      pushDeviceCount: summary.pushDeviceCount,
    },
  };
}

router.get('/profile', asyncHandler(async (req, res) => {
  const userId = req.userId!;
  const userRow = await loadUserAccountCore(userId);

  if (!userRow) {
    return res.status(404).json({ error: 'User not found' });
  }

  res.json({
    user: {
      name: userRow.name,
      email: userRow.email,
      plan: userRow.plan,
      locale: userRow.locale,
      timezone: userRow.timezone,
    },
    account: {
      totalCapital: parseFloat(userRow.total_capital ?? '0'),
      currency: userRow.currency ?? 'USD',
    },
  });
}));

/**
 * GET /api/account
 * 返回帳戶資訊 + 動態計算可用現金
 */
router.get('/', asyncHandler(async (req, res) => {
  const userId = req.userId!;

  const userRow = await loadUserAccountDashboard(userId);

  if (!userRow) {
    return res.status(404).json({ error: 'User not found' });
  }

  const portfolioRows = Array.isArray(userRow.portfolio_items) ? userRow.portfolio_items : [];
  const totalCapital = parseFloat(userRow.total_capital ?? '0');
  const portfolioValue = parseFloat(userRow.portfolio_value ?? '0');
  const availableCash = totalCapital - portfolioValue;
  const watchlistCount = Number(userRow.watchlist_total ?? 0);
  const watchlistNotifyEnabled = Number(userRow.watchlist_notify_enabled ?? 0);
  const pushDeviceCount = Number(userRow.push_device_count ?? 0);
  const portfolioCount = Number(userRow.portfolio_count ?? portfolioRows.length);
  const subscription = buildSubscriptionState(userRow.extra, {
    totalCapital,
    currency: userRow.currency ?? 'USD',
    watchlistCount,
    watchlistNotifyEnabled,
    portfolioCount,
    pushDeviceCount,
  });

  res.json({
    user: buildUserResponse(userRow),
    account: {
      totalCapital,
      currency: userRow.currency ?? 'USD',
      portfolioValue: parseFloat(portfolioValue.toFixed(2)),
      availableCash: parseFloat(availableCash.toFixed(2)),
      portfolioPct: totalCapital > 0
        ? parseFloat((portfolioValue / totalCapital * 100).toFixed(1))
        : 0,
    },
    portfolio: portfolioRows.map(p => ({
      symbol: p.symbol,
      shares: parseFloat(p.shares),
      avgCost: parseFloat(p.avg_cost),
      totalCapital: parseFloat(p.total_capital),
      pct: totalCapital > 0
        ? parseFloat((parseFloat(p.total_capital) / totalCapital * 100).toFixed(1))
        : 0,
    })),
    watchlist: {
      total: watchlistCount,
      notifyEnabled: watchlistNotifyEnabled,
    },
    subscription,
  });
}));

/**
 * PUT /api/account
 * 更新總資金 / 語言 / 時區 / 名稱
 */
router.put(
  '/',
  validate(updateAccountSchema),
  asyncHandler(async (req, res) => {
    const userId = req.userId!;
    const body = req.body as z.infer<typeof updateAccountSchema>;

    if (body.total_capital !== undefined || body.currency !== undefined) {
      await query(
        `INSERT INTO user_account (user_id, total_capital, currency, updated_at)
         VALUES ($1, COALESCE($2, 0), COALESCE($3, 'USD'), now())
         ON CONFLICT (user_id) DO UPDATE SET
           total_capital = CASE WHEN $2 IS NULL THEN user_account.total_capital ELSE $2 END,
           currency      = CASE WHEN $3 IS NULL THEN user_account.currency ELSE $3 END,
           updated_at    = now()`,
        [userId, body.total_capital ?? null, body.currency ?? null]
      );
    }

    const updates: string[] = [];
    const params: unknown[] = [userId];
    if (body.name !== undefined)     { params.push(body.name);     updates.push(`name = $${params.length}`);     }
    if (body.locale !== undefined)   { params.push(body.locale);   updates.push(`locale = $${params.length}`);   }
    if (body.timezone !== undefined) { params.push(body.timezone); updates.push(`timezone = $${params.length}`); }

    if (updates.length > 0) {
      await query(
        `UPDATE users SET ${updates.join(', ')} WHERE id = $1`,
        params
      );
    }

    res.json({ message: 'Account updated successfully' });
  })
);

router.post(
  '/start-subscription',
  validate(startSubscriptionSchema),
  asyncHandler(async (req, res) => {
    const userId = req.userId!;
    const body = req.body as z.infer<typeof startSubscriptionSchema>;

    const [userRow, summaryRow, persistedWatchlist, persistedPortfolio] = await Promise.all([
      loadUserAccountCore(userId),
      loadStartSubscriptionSummary(userId),
      body.watchlist ? Promise.resolve<WatchlistSnapshotInput[] | null>(null) : loadPersistedWatchlistSnapshot(userId),
      body.portfolio ? Promise.resolve<ReturnType<typeof buildPortfolioSnapshot> | null>(null) : loadPersistedPortfolioSnapshot(userId),
    ]);

    if (!userRow) {
      return res.status(404).json({ error: 'User not found' });
    }

    const incomingWatchlist = body.watchlist ? dedupeBySymbol(body.watchlist) : null;
    const incomingPortfolio = body.portfolio
      ? buildPortfolioSnapshot(dedupeBySymbol(body.portfolio))
      : null;
    const effectiveWatchlist = incomingWatchlist ?? persistedWatchlist;
    const effectivePortfolio = incomingPortfolio ?? persistedPortfolio;

    const totalCapital = body.account?.total_capital ?? parseFloat(userRow.total_capital ?? '0');
    const currency = body.account?.currency ?? userRow.currency ?? 'USD';
    const watchlistCount = effectiveWatchlist?.length ?? Number(summaryRow.watchlist_total ?? 0);
    const watchlistNotifyEnabled = effectiveWatchlist
      ? effectiveWatchlist.filter(item => item.notify).length
      : Number(summaryRow.watchlist_notify_enabled ?? 0);
    const portfolioCount = effectivePortfolio?.length ?? Number(summaryRow.portfolio_count ?? 0);
    const pushDeviceCount = Number(summaryRow.push_device_count ?? 0);

    if (totalCapital <= 0) {
      return res.status(400).json({ error: '請先設定總資金，再開始訂閱' });
    }

    if (watchlistCount <= 0) {
      return res.status(400).json({ error: '請至少新增一個關注標的，再開始訂閱' });
    }

    if (portfolioCount <= 0 && !body.allow_empty_portfolio) {
      return res.status(400).json({ error: '目前尚未填入持倉，如確認空倉請以 allow_empty_portfolio 重新提交' });
    }

    if (incomingWatchlist && watchlistCount > getMaxWatchlistCount(userRow.plan)) {
      return res.status(400).json({
        error: `Watchlist limit reached (${getMaxWatchlistCount(userRow.plan)} symbols)`,
      });
    }

    if (incomingPortfolio && portfolioCount > getMaxPortfolioCount(userRow.plan)) {
      return res.status(400).json({
        error: `Portfolio limit reached (${getMaxPortfolioCount(userRow.plan)} positions)`,
      });
    }

    const currentExtra = normalizeUserExtra(userRow.extra);
    const currentSubscription = currentExtra.subscription && typeof currentExtra.subscription === 'object'
      ? currentExtra.subscription
      : {};
    const currentSnapshot = currentSubscription.snapshot && typeof currentSubscription.snapshot === 'object'
      ? currentSubscription.snapshot as Record<string, unknown>
      : {};
    const nowIso = new Date().toISOString();
    const snapshotWatchlist = effectiveWatchlist ?? (Array.isArray(currentSnapshot.watchlist) ? currentSnapshot.watchlist : []);
    const snapshotPortfolio = effectivePortfolio ?? (Array.isArray(currentSnapshot.portfolio) ? currentSnapshot.portfolio : []);
    const nextExtra = {
      ...currentExtra,
      subscription: {
        ...currentSubscription,
        status: 'active',
        started_at: typeof currentSubscription.started_at === 'string' ? currentSubscription.started_at : nowIso,
        last_synced_at: nowIso,
        last_sync_reason: 'manual-start',
        snapshot: {
          ...currentSnapshot,
          total_capital: totalCapital,
          currency,
          watchlist: snapshotWatchlist,
          portfolio: snapshotPortfolio,
          watchlist_count: watchlistCount,
          watchlist_notify_enabled: watchlistNotifyEnabled,
          portfolio_count: portfolioCount,
          push_device_count: pushDeviceCount,
          allow_empty_portfolio: body.allow_empty_portfolio,
        },
      },
    };

    await transaction(async client => {
      if (body.account) {
        await client.query(
          `INSERT INTO user_account (user_id, total_capital, currency, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (user_id) DO UPDATE SET
             total_capital = EXCLUDED.total_capital,
             currency = EXCLUDED.currency,
             updated_at = now()`,
          [userId, totalCapital, currency],
        );
      }

      if (incomingWatchlist) {
        const symbols = incomingWatchlist.map(item => item.symbol);
        if (symbols.length > 0) {
          await client.query(
            `INSERT INTO symbols (symbol, name)
             SELECT symbol, symbol
             FROM unnest($1::text[]) AS input(symbol)
             ON CONFLICT (symbol) DO NOTHING`,
            [symbols],
          );
        }

        await client.query(
          `DELETE FROM user_watchlist
           WHERE user_id = $1 AND NOT (symbol = ANY($2::text[]))`,
          [userId, symbols],
        );

        for (const item of incomingWatchlist) {
          await client.query(
            `INSERT INTO user_watchlist (user_id, symbol, notify, min_score)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, symbol) DO UPDATE SET
               notify = EXCLUDED.notify,
               min_score = EXCLUDED.min_score`,
            [userId, item.symbol, item.notify, item.min_score],
          );
        }
      }

      if (incomingPortfolio) {
        const symbols = incomingPortfolio.map(item => item.symbol);
        if (symbols.length > 0) {
          await client.query(
            `INSERT INTO symbols (symbol, name)
             SELECT symbol, symbol
             FROM unnest($1::text[]) AS input(symbol)
             ON CONFLICT (symbol) DO NOTHING`,
            [symbols],
          );
        }

        await client.query(
          `DELETE FROM user_portfolio
           WHERE user_id = $1 AND NOT (symbol = ANY($2::text[]))`,
          [userId, symbols],
        );

        for (const item of incomingPortfolio) {
          await client.query(
            `INSERT INTO user_portfolio
               (user_id, symbol, shares, avg_cost, total_capital, target_profit, stop_loss, notify, notes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (user_id, symbol) DO UPDATE SET
               shares = EXCLUDED.shares,
               avg_cost = EXCLUDED.avg_cost,
               total_capital = EXCLUDED.total_capital,
               target_profit = EXCLUDED.target_profit,
               stop_loss = EXCLUDED.stop_loss,
               notify = EXCLUDED.notify,
               notes = EXCLUDED.notes,
               updated_at = now()`,
            [
              userId,
              item.symbol,
              item.shares,
              item.avg_cost,
              item.total_capital,
              item.target_profit,
              item.stop_loss,
              item.notify,
              item.notes,
            ],
          );
        }
      }

      await client.query(
        `UPDATE users
            SET extra = $2::jsonb
          WHERE id = $1`,
        [userId, JSON.stringify(nextExtra)],
      );
    });

    if (incomingWatchlist || incomingPortfolio) {
      await markActiveSymbolsDirty();
    }

    res.json({
      message: '訂閱已開始，監控快照已同步',
      subscription: buildSubscriptionState(nextExtra, {
        totalCapital,
        currency,
        watchlistCount,
        watchlistNotifyEnabled,
        portfolioCount,
        pushDeviceCount,
      }),
    });
  }),
);

export default router;
