export interface SubscriberPlanLimits {
  watchlist: number;
  portfolio: number;
}

const DEFAULT_LIMITS: SubscriberPlanLimits = {
  watchlist: 10,
  portfolio: 6,
};

const PLAN_LIMITS: Record<string, SubscriberPlanLimits> = {
  free: { watchlist: 5, portfolio: 3 },
  pro: { watchlist: 10, portfolio: 6 },
  max: { watchlist: 20, portfolio: 12 },
  premium: { watchlist: 20, portfolio: 12 },
};

export function getSubscriberPlanLimits(plan?: string | null): SubscriberPlanLimits {
  if (!plan) {
    return DEFAULT_LIMITS;
  }

  return PLAN_LIMITS[plan] ?? DEFAULT_LIMITS;
}

export function getMaxWatchlistCount(plan?: string | null): number {
  return getSubscriberPlanLimits(plan).watchlist;
}

export function getMaxPortfolioCount(plan?: string | null): number {
  return getSubscriberPlanLimits(plan).portfolio;
}

export function formatWatchlistLimitMessage(limit: number): string {
  return `目前方案最多可追蹤 ${limit} 個標的，請先移除舊標的或升級方案。`;
}

export function formatPortfolioLimitMessage(limit: number): string {
  return `目前方案最多可持有 ${limit} 個標的，請先移除舊持倉或升級方案。`;
}