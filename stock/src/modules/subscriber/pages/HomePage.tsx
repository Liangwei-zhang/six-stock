import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Typography, Spin, Button, message } from 'antd';
import {
  BellOutlined,
  CreditCardOutlined,
  FundOutlined,
  NotificationOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useAuth, useApi } from '../../../hooks/useAuth';
import { BottomNav } from '../../../components/BottomNav';
import { useI18n } from '../../../i18n';
import { appRoute } from '../../../routes';
import { ensureSubscriberOfflineState, mergeSubscriberRemoteSnapshot } from '../services/subscriberOfflineService';

const { Title, Text } = Typography;

interface PortfolioItem {
  id: string;
  symbol: string;
  shares: number;
  avg_cost: number;
  total_capital: number;
  target_profit: number;
  stop_loss: number;
  notify?: boolean;
  notes?: string | null;
}

interface WatchlistSyncItem {
  symbol: string;
  notify: boolean;
  min_score?: number;
}

interface AccountProfileResponse {
  account: {
    totalCapital: number;
    currency: string;
  };
}

interface AccountData {
  totalCapital: number;
  portfolioValue: number;
  availableCash: number;
  portfolioPct: number;
  currency: string;
  portfolio: PortfolioItem[];
  watchlistTotal: number;
  watchlistNotifyEnabled: number;
  subscription: {
    status: 'draft' | 'active';
    startedAt: string | null;
    lastSyncedAt: string | null;
    lastSyncReason: string | null;
    checklist: {
      hasCapital: boolean;
      currency: string;
      watchlistCount: number;
      watchlistNotifyEnabled: number;
      portfolioCount: number;
      pushDeviceCount: number;
    };
  };
}

interface AccountResponse {
  account: {
    totalCapital: number;
    portfolioValue: number;
    availableCash: number;
    portfolioPct: number;
    currency: string;
  };
  watchlist: {
    total: number;
    notifyEnabled: number;
  };
  portfolio: Array<{
    symbol: string;
    shares: number;
    avgCost: number;
    totalCapital: number;
    pct: number;
  }>;
  subscription: {
    status: 'draft' | 'active';
    startedAt: string | null;
    lastSyncedAt: string | null;
    lastSyncReason: string | null;
    checklist: {
      hasCapital: boolean;
      currency: string;
      watchlistCount: number;
      watchlistNotifyEnabled: number;
      portfolioCount: number;
      pushDeviceCount: number;
    };
  };
}

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const { t, formatCurrency, formatNumber, formatDate } = useI18n();
  const [messageApi, messageContextHolder] = message.useMessage();
  const [data, setData] = useState<AccountData | null>(null);
  const [loading, setLoading] = useState(true);
  const [startingSubscription, setStartingSubscription] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);

  const fmtMoney = (value: number, currency = 'USD', digits = 0) =>
    formatCurrency(value, currency, { minimumFractionDigits: digits, maximumFractionDigits: digits });

  const fmtShares = (value: number) =>
    formatNumber(Math.trunc(value), { maximumFractionDigits: 0 });

  const fmtPct = (value: number, digits = 1) =>
    formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });

  const loadAccount = async () => {
    if (!user) return;

    const localState = ensureSubscriberOfflineState(user.id, {
      name: user.name,
      email: user.email,
      locale: user.locale,
      timezone: user.timezone,
    });
    setPendingSyncCount(localState.pending.length);

    const res = await apiFetch<AccountResponse>('/api/account');

    const merged = mergeSubscriberRemoteSnapshot(
      user.id,
      {
        account: {
          name: user.name,
          email: user.email,
          totalCapital: res.account.totalCapital,
          currency: res.account.currency,
          locale: user.locale,
          timezone: user.timezone,
        },
        portfolio: res.portfolio.map(item => ({
          id: `${item.symbol}-${item.shares}-${item.avgCost}`,
          symbol: item.symbol,
          shares: item.shares,
          avg_cost: item.avgCost,
          total_capital: item.totalCapital,
          target_profit: 0.15,
          stop_loss: 0.08,
          notify: true,
          notes: null,
          updated_at: new Date().toISOString(),
        })),
      },
      {
        name: user.name,
        email: user.email,
        locale: user.locale,
        timezone: user.timezone,
      },
    );

    const useLocalWatchlist = localState.watchlist.length > 0
      || localState.pending.some(operation => operation.type.startsWith('watchlist'));
    const totalCapital = merged.account.totalCapital ?? res.account.totalCapital;
    const currency = merged.account.currency ?? res.account.currency;
    const portfolioValue = merged.portfolio.reduce((sum, item) => sum + item.total_capital, 0);
    const availableCash = Math.max(0, totalCapital - portfolioValue);
    const portfolioPct = totalCapital > 0
      ? Math.max(0, Math.min(100, (portfolioValue / totalCapital) * 100))
      : 0;

    setData({
      totalCapital,
      portfolioValue,
      availableCash,
      portfolioPct,
      currency,
      watchlistTotal: useLocalWatchlist ? merged.watchlist.length : (res.watchlist?.total ?? 0),
      watchlistNotifyEnabled: useLocalWatchlist
        ? merged.watchlist.filter(item => item.notify).length
        : (res.watchlist?.notifyEnabled ?? 0),
      subscription: res.subscription,
      portfolio: merged.portfolio.map(item => ({
        id: item.id,
        symbol: item.symbol,
        shares: item.shares,
        avg_cost: item.avg_cost,
        total_capital: item.total_capital,
        target_profit: item.target_profit,
        stop_loss: item.stop_loss,
      })),
    });
  };

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }

    const localState = ensureSubscriberOfflineState(user.id, {
      name: user.name,
      email: user.email,
      locale: user.locale,
      timezone: user.timezone,
    });
    setPendingSyncCount(localState.pending.length);

    loadAccount()
      .catch((error: unknown) => {
        if (error instanceof Error && error.message === 'SESSION_EXPIRED') {
          return;
        }
        void messageApi.error(t('settings.loadFailed'));
      })
      .finally(() => setLoading(false));
  }, [messageApi, navigate, t, user]);

  const handleStartSubscription = async () => {
    if (!data || !user) return;

    setStartingSubscription(true);
    try {
      const localState = ensureSubscriberOfflineState(user.id, {
        name: user.name,
        email: user.email,
        locale: user.locale,
        timezone: user.timezone,
      });
      setPendingSyncCount(localState.pending.length);
      if (localState.pending.length > 0) {
        void messageApi.warning(t('home.subscription.startBlockedPending'));
        return;
      }

      const allowEmptyPortfolio = localState.portfolio.length === 0;
      if (allowEmptyPortfolio) {
        const confirmed = window.confirm(t('home.subscription.emptyPortfolioConfirm'));
        if (!confirmed) return;
      }

      const watchlistPayload = localState.watchlist.length > 0
        ? localState.watchlist.map(item => ({
          symbol: item.symbol,
          notify: item.notify,
          min_score: item.min_score ?? 65,
        }))
        : undefined;
      const portfolioPayload = localState.portfolio.length > 0
        ? localState.portfolio.map(item => ({
          symbol: item.symbol,
          shares: item.shares,
          avg_cost: item.avg_cost,
          target_profit: item.target_profit,
          stop_loss: item.stop_loss,
          notify: item.notify ?? true,
          notes: item.notes ?? undefined,
        }))
        : undefined;

      const wasActive = data.subscription.status === 'active';
      await apiFetch('/api/account/start-subscription', {
        method: 'POST',
        body: JSON.stringify({
          allow_empty_portfolio: allowEmptyPortfolio,
          account: {
            total_capital: localState.account.totalCapital ?? data.totalCapital,
            currency: localState.account.currency ?? data.currency,
          },
          watchlist: watchlistPayload,
          portfolio: portfolioPayload,
        }),
      });
      await loadAccount();
      void messageApi.success(wasActive ? t('home.subscription.resyncSuccess') : t('home.subscription.startSuccess'));
    } catch (error) {
      if (error instanceof Error && error.message === 'SESSION_EXPIRED') {
        return;
      }
      void messageApi.error(error instanceof Error ? error.message : t('home.subscription.startFailed'));
    } finally {
      setStartingSubscription(false);
    }
  };

  if (loading) {
    return (
      <div className="mobile-shell">
        {messageContextHolder}
        <div
          className="mobile-shell__inner"
          style={{ minHeight: '60dvh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <Spin size="large" />
        </div>
        <BottomNav />
      </div>
    );
  }

  if (!data) {
    return <div className="mobile-shell">{messageContextHolder}<div className="mobile-shell__inner" /><BottomNav /></div>;
  }

  const portfolioPct = data.totalCapital > 0
    ? Math.max(0, Math.min(100, (data.portfolioValue / data.totalCapital) * 100))
    : 0;
  const cashPct = Math.max(0, 100 - portfolioPct);
  const sortedPortfolio = [...data.portfolio].sort((a, b) => b.total_capital - a.total_capital);
  const needsCapitalSetup = data.totalCapital <= 0;
  const subscriptionActive = data.subscription.status === 'active';
  const canStartSubscription = data.subscription.checklist.hasCapital && data.subscription.checklist.watchlistCount > 0;
  const subscriptionActionLabel = subscriptionActive ? t('home.subscription.resync') : t('home.subscription.start');
  const subscriptionStatusLabel = subscriptionActive ? t('home.subscription.status.active') : t('home.subscription.status.pending');
  const subscriptionStatusTone = subscriptionActive ? '#166534' : '#92400e';
  const lastSyncLabel = data.subscription.lastSyncedAt
    ? formatDate(data.subscription.lastSyncedAt, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    : null;
  const largestHolding = sortedPortfolio[0] ?? null;
  const actionCards = [
    {
      key: 'watchlist',
      title: t('home.action.watchlist.title'),
      note: t('home.action.watchlist.note'),
      icon: <NotificationOutlined />,
      route: appRoute('watchlist'),
    },
    {
      key: 'portfolio',
      title: t('home.action.portfolio.title'),
      note: t('home.action.portfolio.note'),
      icon: <FundOutlined />,
      route: appRoute('portfolio'),
    },
    {
      key: 'notifications',
      title: t('home.action.notifications.title'),
      note: t('home.action.notifications.note'),
      icon: <BellOutlined />,
      route: appRoute('notifications'),
    },
    {
      key: 'settings',
      title: t('home.action.settings.title'),
      note: t('home.action.settings.note'),
      icon: <SettingOutlined />,
      route: appRoute('settings'),
    },
  ] as const;
  const topHoldings = sortedPortfolio.slice(0, 3);
  const statusCards = [
    {
      label: t('home.totalCapital'),
      value: fmtMoney(data.totalCapital, data.currency, 0),
      note: `${t('home.split.portfolio')} ${fmtPct(portfolioPct)}% · ${t('home.split.cash')} ${fmtPct(cashPct)}%`,
    },
    {
      label: t('home.card.watchlist'),
      value: `${data.watchlistTotal}`,
      note: t('home.card.watchlist.note', { count: data.watchlistNotifyEnabled }),
    },
    {
      label: t('home.card.portfolio'),
      value: `${data.portfolio.length}`,
      note: largestHolding
        ? t('home.card.portfolio.note.symbol', { symbol: largestHolding.symbol })
        : t('home.card.portfolio.note.empty'),
    },
  ] as const;

  return (
    <div className="mobile-shell">
      {messageContextHolder}
      <div className="mobile-shell__inner">
        <div className="mobile-premium-hero">
          <div className="mobile-premium-hero__top">
            <div className="mobile-premium-hero__copy">
              <div className="mobile-eyebrow">{t('home.eyebrow')}</div>
              <Title level={2} className="mobile-page-title" style={{ fontSize: 34, lineHeight: 1.08, margin: 0 }}>
                {t('home.title')}
              </Title>
            </div>
            <div className="mobile-premium-hero__actions">
              <Button className="mobile-ghost-action" icon={<BellOutlined />} onClick={() => navigate(appRoute('notifications'))}>
                {t('home.action.inbox')}
              </Button>
              <Button className="mobile-ghost-action" icon={<SettingOutlined />} onClick={() => navigate(appRoute('settings'))}>
                {t('home.action.settings')}
              </Button>
            </div>
          </div>
          <div className="mobile-inline-metrics">
            <span className="mobile-inline-metric">{t('home.metric.base')} <strong>{data.currency}</strong></span>
            <span className="mobile-inline-metric">{t('home.metric.portfolio')} <strong>{fmtPct(portfolioPct)}%</strong></span>
            <span className="mobile-inline-metric">{t('home.metric.cash')} <strong>{fmtPct(cashPct)}%</strong></span>
          </div>
          <div className="subscriber-snapshot-grid">
            {statusCards.map(card => (
              <article key={card.label} className="subscriber-snapshot-card is-info">
                <div className="subscriber-snapshot-card__eyebrow">{card.label}</div>
                <div className="subscriber-snapshot-card__value">{card.value}</div>
                <div className="subscriber-snapshot-card__note">{card.note}</div>
              </article>
            ))}
          </div>
        </div>

        {pendingSyncCount > 0 ? (
          <div className="mobile-info-banner">
            {t('home.subscription.banner.pending', { count: pendingSyncCount })}
          </div>
        ) : null}

        <div className="subscriber-action-grid">
          {actionCards.map((card) => (
            <button
              key={card.key}
              type="button"
              className="subscriber-action-card"
              onClick={() => navigate(card.route)}
            >
              <span className="subscriber-action-card__icon">{card.icon}</span>
              <span className="subscriber-action-card__title">{card.title}</span>
              <span className="subscriber-action-card__note">{card.note}</span>
            </button>
          ))}
        </div>

        <div className="mobile-panel mobile-panel--highlight">
          <div className="mobile-section-header">
            <div>
              <div className="mobile-section-title">
                {subscriptionActive ? t('home.subscription.section.activeTitle') : t('home.subscription.section.inactiveTitle')}
              </div>
              <div className="mobile-section-note">
                {t('home.subscription.section.note')}
              </div>
            </div>
            <span className="mobile-soft-tag" style={{ color: subscriptionStatusTone }}>{subscriptionStatusLabel}</span>
          </div>

          <div className="subscriber-snapshot-grid" style={{ marginTop: 14 }}>
            <article className={`subscriber-snapshot-card ${data.subscription.checklist.hasCapital ? 'is-success' : 'is-warning'}`}>
              <div className="subscriber-snapshot-card__eyebrow">{t('home.subscription.checklist.capital')}</div>
              <div className="subscriber-snapshot-card__value">{data.subscription.checklist.hasCapital ? t('common.done') : t('common.notDone')}</div>
              <div className="subscriber-snapshot-card__note">{t('home.editCapital')}</div>
            </article>
            <article className={data.subscription.checklist.watchlistCount > 0 ? 'subscriber-snapshot-card is-success' : 'subscriber-snapshot-card is-warning'}>
              <div className="subscriber-snapshot-card__eyebrow">{t('home.subscription.checklist.watchlist')}</div>
              <div className="subscriber-snapshot-card__value">{data.subscription.checklist.watchlistCount}</div>
              <div className="subscriber-snapshot-card__note">{t('home.card.watchlist.note', { count: data.watchlistNotifyEnabled })}</div>
            </article>
            <article className={data.subscription.checklist.portfolioCount > 0 ? 'subscriber-snapshot-card is-success' : 'subscriber-snapshot-card is-info'}>
              <div className="subscriber-snapshot-card__eyebrow">{t('home.subscription.checklist.holdings')}</div>
              <div className="subscriber-snapshot-card__value">{data.subscription.checklist.portfolioCount}</div>
              <div className="subscriber-snapshot-card__note">{largestHolding ? largestHolding.symbol : t('home.card.portfolio.note.empty')}</div>
            </article>
            <article className={data.subscription.checklist.pushDeviceCount > 0 ? 'subscriber-snapshot-card is-success' : 'subscriber-snapshot-card is-warning'}>
              <div className="subscriber-snapshot-card__eyebrow">{t('home.subscription.checklist.push')}</div>
              <div className="subscriber-snapshot-card__value">{data.subscription.checklist.pushDeviceCount}</div>
              <div className="subscriber-snapshot-card__note">{lastSyncLabel ? t('home.card.syncState.note.synced', { time: lastSyncLabel }) : t('home.card.syncState.note.idle')}</div>
            </article>
          </div>

          <div className="mobile-info-banner" style={{ marginTop: 14 }}>
            {canStartSubscription
              ? t('home.subscription.banner.synced', { time: lastSyncLabel ?? t('home.card.syncState.value.idle') })
              : t('home.subscription.banner.prereq')}
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
            <Button type="primary" loading={startingSubscription} disabled={!canStartSubscription} onClick={() => void handleStartSubscription()}>
              {subscriptionActionLabel}
            </Button>
            <Button onClick={() => navigate(appRoute('watchlist'))}>{t('home.subscription.editWatchlist')}</Button>
            <Button onClick={() => navigate(appRoute('portfolio'))}>{t('home.subscription.editPortfolio')}</Button>
          </div>
        </div>

        {needsCapitalSetup ? (
          <div className="mobile-info-banner">
            <div style={{ fontWeight: 700, marginBottom: 6 }}>{t('onboard.infoTitle')}</div>
            <div>{t('settings.form.totalCapitalFootnote')}</div>
            <Button type="link" style={{ paddingInline: 0, marginTop: 8 }} onClick={() => navigate(appRoute('settings'))}>
              {t('home.editCapital')}
            </Button>
          </div>
        ) : null}

        <div className="mobile-panel mobile-panel--highlight">
          <div className="mobile-section-header">
            <div>
              <div className="mobile-section-title">{t('home.breakdown.title')}</div>
              <div className="mobile-section-note">{t('home.breakdown.note')}</div>
            </div>
            <span className="mobile-soft-tag">{t('home.breakdown.lines', { count: sortedPortfolio.length })}</span>
          </div>

          {sortedPortfolio.length === 0 ? (
            <div className="mobile-empty">
              <Text className="mobile-muted">{t('home.breakdown.empty')}</Text>
              <Button type="primary" style={{ marginTop: 12 }} onClick={() => navigate(appRoute('portfolio'))}>
                {t('home.breakdown.addFirst')}
              </Button>
            </div>
          ) : (
            <div className="mobile-allocation-list">
              {largestHolding ? (
                <div className="mobile-info-banner" style={{ marginBottom: 0 }}>
                  <SafetyCertificateOutlined style={{ marginRight: 8 }} />
                  {t('home.breakdown.largestLine', {
                    symbol: largestHolding.symbol,
                    pct: fmtPct((largestHolding.total_capital / Math.max(data.totalCapital, 1)) * 100),
                  })}
                </div>
              ) : null}
              {topHoldings.map(item => {
                const itemPct = data.totalCapital > 0 ? (item.total_capital / data.totalCapital) * 100 : 0;
                return (
                  <article key={item.id} className="subscriber-portfolio-card">
                    <div className="subscriber-portfolio-card__header">
                      <div>
                        <div className="subscriber-portfolio-card__symbol">{item.symbol}</div>
                        <div className="subscriber-portfolio-card__meta">
                          <span>{fmtShares(item.shares)} {t('home.breakdown.shares')}</span>
                          <span>{t('home.breakdown.avg', { price: fmtMoney(item.avg_cost, data.currency, 2) })}</span>
                        </div>
                      </div>
                      <div className="subscriber-portfolio-card__value">
                        <strong>{fmtMoney(item.total_capital, data.currency, 0)}</strong>
                        <span>{t('home.breakdown.ofTotal', { pct: fmtPct(itemPct) })}</span>
                      </div>
                    </div>
                    <div className="mobile-allocation-bar">
                      <span style={{ width: `${Math.min(100, Math.max(itemPct, 8))}%` }} />
                    </div>

                    <div className="subscriber-portfolio-card__rules">
                      <span className="subscriber-status-pill is-success">
                        <SyncOutlined /> {t('home.breakdown.target', { pct: fmtPct(item.target_profit * 100, 0) })}
                      </span>
                      <span className="subscriber-status-pill is-warning">
                        <CreditCardOutlined /> {t('home.breakdown.stopLoss', { pct: fmtPct(item.stop_loss * 100, 0) })}
                      </span>
                      <span className="subscriber-status-pill is-info">
                        <SafetyCertificateOutlined /> {itemPct >= 20 ? t('home.breakdown.corePosition') : t('home.breakdown.satellitePosition')}
                      </span>
                    </div>
                  </article>
                );
              })}
              {sortedPortfolio.length > topHoldings.length ? (
                <Button onClick={() => navigate(appRoute('portfolio'))}>
                  查看全部持仓
                </Button>
              ) : null}
            </div>
          )}
        </div>

      </div>

      <BottomNav />
    </div>
  );
};
