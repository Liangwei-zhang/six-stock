import React, { useEffect, useState } from 'react';
import { Button, Form, InputNumber, Alert, Spin, Typography, Result } from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth, useApi } from '../../../hooks/useAuth';
import { useI18n } from '../../../i18n';
import { appLoginRoute, appRoute } from '../../../routes';
import { readJsonIfAvailable } from '../../../utils/http';
import {
  cacheSubscriberTradeSnapshot,
  getCachedSubscriberTrade,
  getSubscriberInboxPendingCounts,
  queueNotificationRead,
  queueTradeAdjust,
  queueTradeConfirm,
  queueTradeIgnore,
  type SubscriberCachedTrade,
} from '../services/subscriberInboxOfflineService';

const { Title, Text } = Typography;

interface TradeInfo {
  id: string;
  symbol: string;
  action: string;
  suggested_shares: number;
  suggested_price: number;
  suggested_amount: number;
  status: string;
  pending_action?: TradeCompletedStatus | null;
  pending?: boolean;
  actual_shares?: number | null;
  actual_price?: number | null;
  actual_amount?: number | null;
}

interface TradeInfoResponse {
  trade: TradeInfo;
  isExpired: boolean;
  expiresAt: string;
}

type TradeCompletedStatus = 'confirmed' | 'adjusted' | 'ignored';

function mapCachedTrade(snapshot: SubscriberCachedTrade): TradeInfo {
  return {
    id: snapshot.id,
    symbol: snapshot.symbol,
    action: snapshot.action,
    suggested_shares: snapshot.suggested_shares,
    suggested_price: snapshot.suggested_price,
    suggested_amount: snapshot.suggested_amount,
    status: snapshot.status,
    pending_action: snapshot.pending_action,
    pending: snapshot.pending,
    actual_shares: snapshot.actual_shares,
    actual_price: snapshot.actual_price,
    actual_amount: snapshot.actual_amount,
  };
}

export default function TradeAdjustPage() {
  const { t, formatCurrency, formatNumber } = useI18n();
  const { user } = useAuth();
  const apiFetch = useApi();
  const navigate = useNavigate();
  const location = useLocation();
  const [form] = Form.useForm();
  const params = new URLSearchParams(location.search);
  const tradeId = params.get('id');
  const token = params.get('t');
  const notificationId = params.get('notification');
  const isAppMode = Boolean(tradeId && !token);

  const [trade, setTrade] = useState<TradeInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [ignoring, setIgnoring] = useState(false);
  const [completedStatus, setCompletedStatus] = useState<TradeCompletedStatus | null>(null);
  const [completionMode, setCompletionMode] = useState<'synced' | 'queued' | null>(null);
  const [error, setError] = useState('');
  const [isExpired, setIsExpired] = useState(false);
  const [usingLocalSnapshot, setUsingLocalSnapshot] = useState(false);
  const [pendingTradeCount, setPendingTradeCount] = useState(0);

  useEffect(() => {
    if (!isAppMode || user) return;
    navigate(appLoginRoute(`${location.pathname}${location.search}`), { replace: true });
  }, [isAppMode, user, navigate, location.pathname, location.search]);

  useEffect(() => {
    let active = true;

    const applyCachedTrade = (snapshot: SubscriberCachedTrade | null, options?: { useLocalSnapshot?: boolean }) => {
      if (!snapshot || !active) return false;
      setTrade(mapCachedTrade(snapshot));
      setIsExpired(snapshot.isExpired);
      setPendingTradeCount(user?.id ? getSubscriberInboxPendingCounts(user.id).trades : 0);
      setUsingLocalSnapshot(Boolean(options?.useLocalSnapshot));
      form.setFieldsValue({
        actual_shares: snapshot.actual_shares ?? snapshot.suggested_shares,
        actual_price: snapshot.actual_price ?? snapshot.suggested_price,
      });
      return true;
    };

    const loadTrade = async () => {
      if (!tradeId) {
        setError(t('tradeAdjust.missingLink'));
        setLoading(false);
        return;
      }

      if (!token && !user) {
        return;
      }

      if (isAppMode && user) {
        applyCachedTrade(getCachedSubscriberTrade(user.id, tradeId), { useLocalSnapshot: true });
      }

      setLoading(true);
      try {
        let data: (TradeInfoResponse & { error?: string }) | null = null;
        let ok = true;

        if (token) {
          const res = await fetch(`/api/trade/${tradeId}/info?t=${token}`);
          data = await readJsonIfAvailable<TradeInfoResponse & { error?: string }>(res);
          ok = res.ok;
        } else {
          data = await apiFetch<TradeInfoResponse>(`/api/trade/${tradeId}/app-info`);
        }

        if (!active) return;
        if (!data) {
          setError(t('tradeAdjust.networkError'));
          return;
        }
        if (!ok || !data.trade) {
          setError(data.error ?? t('tradeAdjust.missingLink'));
          return;
        }

        if (isAppMode && user) {
          const cachedState = cacheSubscriberTradeSnapshot(user.id, {
            id: data.trade.id,
            symbol: data.trade.symbol,
            action: data.trade.action,
            suggested_shares: data.trade.suggested_shares,
            suggested_price: data.trade.suggested_price,
            suggested_amount: data.trade.suggested_amount,
            status: data.trade.status,
            expiresAt: data.expiresAt,
            isExpired: data.isExpired,
          }, { source: 'remote' });
          applyCachedTrade(cachedState.trades[data.trade.id]);
          setPendingTradeCount(getSubscriberInboxPendingCounts(user.id).trades);
        } else {
          setTrade(data.trade);
        }

        setError('');
        setIsExpired(data.isExpired);
        setUsingLocalSnapshot(false);
        form.setFieldsValue({
          actual_shares: data.trade.actual_shares ?? data.trade.suggested_shares,
          actual_price: data.trade.actual_price ?? data.trade.suggested_price,
        });
      } catch {
        if (!active) return;
        if (isAppMode && user && applyCachedTrade(getCachedSubscriberTrade(user.id, tradeId), { useLocalSnapshot: true })) {
          setError('');
          return;
        }
        setError(t('tradeAdjust.networkError'));
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadTrade();
    return () => {
      active = false;
    };
  }, [tradeId, token, user, form, t, apiFetch, isAppMode]);

  useEffect(() => {
    if (!isAppMode || !user || !notificationId) return;
    const queued = queueNotificationRead(user.id, notificationId);
    setPendingTradeCount(getSubscriberInboxPendingCounts(user.id).trades);
    if (queued.pending.length > 0) {
      setUsingLocalSnapshot(true);
    }
  }, [isAppMode, user, notificationId]);

  const getErrorMessage = (fallback: string, cause: unknown) => {
    if (cause instanceof Error && cause.message) {
      return cause.message;
    }
    return fallback;
  };

  const applyQueuedTrade = (
    nextStatus: TradeCompletedStatus,
    queuedSnapshot: SubscriberCachedTrade | null,
  ) => {
    if (!user) return;

    setPendingTradeCount(getSubscriberInboxPendingCounts(user.id).trades);
    if (queuedSnapshot) {
      setTrade(mapCachedTrade(queuedSnapshot));
    }

    setCompletedStatus(nextStatus);
    setCompletionMode('queued');
    setUsingLocalSnapshot(true);
  };

  const handleConfirm = async () => {
    if (!tradeId || !isAppMode || !user || !trade) return;

    setConfirming(true);
    setError('');
    try {
      const queued = queueTradeConfirm(user.id, {
        id: trade.id,
        symbol: trade.symbol,
        action: trade.action,
        suggested_shares: trade.suggested_shares,
        suggested_price: trade.suggested_price,
        suggested_amount: trade.suggested_amount,
        status: trade.status,
        isExpired,
      });
      applyQueuedTrade('confirmed', queued.trades[trade.id] ?? null);
    } catch (cause) {
      setError(getErrorMessage(t('tradeAdjust.submissionFailed'), cause));
    } finally {
      setConfirming(false);
    }
  };

  const handleIgnore = async () => {
    if (!tradeId || !isAppMode || !user || !trade) return;

    setIgnoring(true);
    setError('');
    try {
      const queued = queueTradeIgnore(user.id, {
        id: trade.id,
        symbol: trade.symbol,
        action: trade.action,
        suggested_shares: trade.suggested_shares,
        suggested_price: trade.suggested_price,
        suggested_amount: trade.suggested_amount,
        status: trade.status,
        isExpired,
      });
      applyQueuedTrade('ignored', queued.trades[trade.id] ?? null);
    } catch (cause) {
      setError(getErrorMessage(t('tradeAdjust.submissionFailed'), cause));
    } finally {
      setIgnoring(false);
    }
  };

  const handleSubmit = async (values: { actual_shares: number; actual_price: number }) => {
    if (!tradeId) return;

    setSubmitting(true);
    setError('');
    try {
      if (token) {
        const res = await fetch(`/api/trade/${tradeId}/adjust?t=${token}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(values),
        });
        const data = await readJsonIfAvailable<{ message?: string; error?: string }>(res);
        if (!data) {
          setError(t('tradeAdjust.networkError'));
          return;
        }
        if (!res.ok) {
          setError(data.error ?? t('tradeAdjust.submissionFailed'));
          return;
        }
        setCompletedStatus('adjusted');
        setCompletionMode('synced');
        setTrade(prev => prev ? {
          ...prev,
          status: 'adjusted',
          actual_shares: values.actual_shares,
          actual_price: values.actual_price,
          actual_amount: Number((values.actual_shares * values.actual_price).toFixed(2)),
        } : prev);
      } else if (user && trade) {
        const queued = queueTradeAdjust(user.id, {
          id: trade.id,
          symbol: trade.symbol,
          action: trade.action,
          suggested_shares: trade.suggested_shares,
          suggested_price: trade.suggested_price,
          suggested_amount: trade.suggested_amount,
          status: trade.status,
          isExpired,
        }, values);
        applyQueuedTrade('adjusted', queued.trades[trade.id] ?? null);
      }
    } catch (cause) {
      setError(getErrorMessage(t('tradeAdjust.networkError'), cause));
    } finally {
      setSubmitting(false);
    }
  };

  const actionKey = trade?.action ?? params.get('action') ?? '';
  const symbol = trade?.symbol ?? params.get('symbol') ?? '';
  const actionLabel = actionKey === 'sell'
    ? t('tradeAdjust.action.sell')
    : actionKey === 'buy'
      ? t('tradeAdjust.action.buy')
      : t('tradeAdjust.action.trade');
  const displayStatus = completedStatus
    ?? trade?.pending_action
    ?? (trade && trade.status !== 'pending' ? trade.status as TradeCompletedStatus : null);
  const displayMode = completionMode
    ?? (trade?.pending_action ? 'queued' : (trade && trade.status !== 'pending' ? 'synced' : null));

  const successConfig = displayStatus === 'ignored'
    ? displayMode === 'queued'
      ? {
          status: 'info' as const,
          title: '已保存待同步',
          subtitle: `忽略 ${symbol} 的交易動作已保存到本機；點擊底部同步按鈕後才會送出。`,
        }
      : {
          status: 'info' as const,
          title: t('tradeSuccess.ignored.title'),
          subtitle: t('tradeSuccess.ignored.subtitle', { symbol }),
        }
    : displayStatus === 'adjusted'
      ? displayMode === 'queued'
        ? {
            status: 'info' as const,
            title: '已保存待同步',
            subtitle: `調整 ${symbol} 的實際成交資料已保存到本機；點擊底部同步按鈕後才會送出。`,
          }
        : {
            status: 'success' as const,
            title: t('tradeSuccess.adjusted.title'),
            subtitle: t('tradeSuccess.adjusted.subtitle', { symbol }),
          }
      : displayStatus === 'confirmed'
        ? displayMode === 'queued'
          ? {
              status: 'info' as const,
              title: '已保存待同步',
              subtitle: `確認 ${symbol} 的交易動作已保存到本機；點擊底部同步按鈕後才會送出。`,
            }
          : {
              status: 'success' as const,
              title: t('tradeSuccess.confirmed.title'),
              subtitle: t('tradeSuccess.confirmed.subtitle', { symbol }),
            }
        : null;

  if (loading) {
    return (
      <div className="mobile-shell mobile-shell--auth">
        <Spin size="large" />
      </div>
    );
  }

  if (successConfig) {
    return (
      <div className="mobile-result-shell">
        <Result
          status={successConfig.status}
          title={successConfig.title}
          subTitle={successConfig.subtitle}
          extra={<Button type="primary" href={appRoute()}>{t('tradeSuccess.openHome')}</Button>}
          className="mobile-result-card"
        />
      </div>
    );
  }

  if (isExpired) {
    return (
      <div className="mobile-result-shell">
        <Result
          status="warning"
          title={t('tradeAdjust.expired.title')}
          subTitle={t('tradeAdjust.expired.subtitle')}
          extra={<Button type="primary" href={appRoute()}>{t('tradeSuccess.openHome')}</Button>}
          className="mobile-result-card"
        />
      </div>
    );
  }

  if (error && !trade) {
    return (
      <div className="mobile-result-shell">
        <Result
          status="error"
          title={t('tradeAdjust.title')}
          subTitle={error}
          extra={<Button type="primary" href={appRoute()}>{t('tradeSuccess.openHome')}</Button>}
          className="mobile-result-card"
        />
      </div>
    );
  }

  return (
    <div className="mobile-shell mobile-shell--auth">
      <div className="mobile-auth-card">
        <div className="mobile-auth-hero">
          <div className="mobile-eyebrow">{t('tradeAdjust.eyebrow')}</div>
          <div className="mobile-auth-icon">成交</div>
          <Title level={3} className="mobile-page-title" style={{ fontSize: 30, margin: 0 }}>{t('tradeAdjust.title')}</Title>
          <Text className="mobile-page-subtitle" style={{ display: 'block' }}>
            {symbol
              ? t('tradeAdjust.subtitle.withSymbol', { action: actionLabel, symbol })
              : t('tradeAdjust.subtitle.generic')}
          </Text>
        </div>

        {usingLocalSnapshot || pendingTradeCount > 0 ? (
          <div className="mobile-info-banner" style={{ marginBottom: 16 }}>
            {pendingTradeCount > 0
              ? `目前有 ${pendingTradeCount} 筆交易互動待同步；點擊底部同步按鈕後才會送出。`
              : '目前顯示最近一次保存的本機交易快照。'}
          </div>
        ) : null}

        <div className="mobile-feature-grid">
          <div className="mobile-feature-card">
            <div className="mobile-feature-value">{trade ? formatNumber(trade.actual_shares ?? trade.suggested_shares, { maximumFractionDigits: 0 }) : '0'}</div>
            <div className="mobile-feature-label">{t('tradeAdjust.form.executedShares')}</div>
          </div>
          <div className="mobile-feature-card">
            <div className="mobile-feature-value">{trade ? formatCurrency(trade.actual_price ?? trade.suggested_price, 'USD', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '$0.00'}</div>
            <div className="mobile-feature-label">{t('tradeAdjust.form.averagePrice')}</div>
          </div>
          <div className="mobile-feature-card">
            <div className="mobile-feature-value">{symbol || '--'}</div>
            <div className="mobile-feature-label">{actionLabel}</div>
          </div>
        </div>

        <div className="mobile-info-banner">
          {t('tradeAdjust.info')}
          {trade ? (
            <div style={{ marginTop: 8, fontWeight: 600 }}>
              建議金額：{formatCurrency(trade.suggested_amount, 'USD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          ) : null}
        </div>

        {isAppMode && trade ? (
          <div className="mobile-info-banner" style={{ marginTop: 16 }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>{t('tradeAdjust.appAction.title')}</div>
            <div>{t('tradeAdjust.appAction.note')}</div>
            <div style={{ display: 'flex', gap: 12, marginTop: 12, flexWrap: 'wrap' }}>
              <Button type="primary" size="large" loading={confirming} onClick={() => void handleConfirm()}>
                {t('tradeAdjust.confirmSuggested')}
              </Button>
              <Button danger size="large" loading={ignoring} onClick={() => void handleIgnore()}>
                {t('tradeAdjust.ignoreSuggested')}
              </Button>
            </div>
          </div>
        ) : null}

        {error ? (
          <Alert
            type="error"
            message={error}
            style={{ marginTop: 16, marginBottom: 16 }}
            showIcon
          />
        ) : null}

        <Form form={form} layout="vertical" onFinish={values => void handleSubmit(values as { actual_shares: number; actual_price: number })}>
          <Form.Item
            name="actual_shares"
            label={t('tradeAdjust.form.executedShares')}
            rules={[{ required: true, message: t('tradeAdjust.form.executedSharesRequired') }]}
          >
            <InputNumber
              size="large"
              style={{ width: '100%' }}
              min={1}
              step={1}
              precision={0}
              placeholder={t('tradeAdjust.form.executedSharesPlaceholder')}
            />
          </Form.Item>

          <Form.Item
            name="actual_price"
            label={t('tradeAdjust.form.averagePrice')}
            rules={[{ required: true, message: t('tradeAdjust.form.averagePriceRequired') }]}
          >
            <InputNumber
              size="large"
              style={{ width: '100%' }}
              min={0.01}
              step={0.01}
              prefix="$"
              placeholder={t('tradeAdjust.form.averagePricePlaceholder')}
              formatter={value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
              parser={value => parseFloat((value ?? '').replace(/,/g, '')) as never}
            />
          </Form.Item>

          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={submitting}
            style={{ height: 48, fontSize: 16 }}
          >
            {t('tradeAdjust.submit')}
          </Button>
        </Form>

        <div className="mobile-helper-list">
          <div className="mobile-helper-item">{t('tradeAdjust.helper.average')}</div>
          <div className="mobile-helper-item">{isAppMode ? t('tradeAdjust.helper.appMode') : t('tradeAdjust.helper.validLink')}</div>
        </div>
      </div>
    </div>
  );
}
