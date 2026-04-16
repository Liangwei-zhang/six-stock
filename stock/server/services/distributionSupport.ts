import { query, queryOne } from '../db/pool.js';

export async function hasPendingTrade(
  userId: string,
  symbol: string,
  actions: string[],
): Promise<boolean> {
  if (actions.length === 0) return false;

  const row = await queryOne<{ id: string }>(
    `SELECT id
       FROM trade_log
      WHERE user_id = $1
        AND symbol = $2
        AND action = ANY($3::trade_action[])
        AND status = 'pending'
        AND expires_at > now()
      LIMIT 1`,
    [userId, symbol, actions],
  );

  return Boolean(row);
}

export async function loadPendingTradeActions(
  userIds: string[],
  symbol: string,
  actions: string[],
): Promise<Map<string, Set<string>>> {
  const pending = new Map<string, Set<string>>();
  if (userIds.length === 0 || actions.length === 0) return pending;

  const rows = await query<{ user_id: string; action: string }>(
    `SELECT DISTINCT user_id, action::text AS action
       FROM trade_log
      WHERE user_id = ANY($1::uuid[])
        AND symbol = $2
        AND action = ANY($3::trade_action[])
        AND status = 'pending'
        AND expires_at > now()`,
    [userIds, symbol, actions],
  );

  for (const row of rows) {
    const actionsForUser = pending.get(row.user_id) ?? new Set<string>();
    actionsForUser.add(row.action);
    pending.set(row.user_id, actionsForUser);
  }

  return pending;
}

export async function loadPortfolioTotals(userIds: string[]): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (userIds.length === 0) return totals;

  const rows = await query<{ user_id: string; total_capital: string }>(
    `SELECT user_id, COALESCE(SUM(total_capital), 0)::text AS total_capital
       FROM user_portfolio
      WHERE user_id = ANY($1::uuid[])
      GROUP BY user_id`,
    [userIds],
  );

  for (const row of rows) {
    totals.set(row.user_id, parseFloat(row.total_capital));
  }

  return totals;
}

export function summarizeReasons(reasons: string[], fallback: string): string {
  const cleaned = reasons
    .map(reason => reason.trim())
    .filter(Boolean)
    .slice(0, 3);

  if (cleaned.length === 0) return fallback;
  return cleaned.join('; ');
}
