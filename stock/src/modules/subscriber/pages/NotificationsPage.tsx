import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Typography, Button, Spin, Empty, message } from 'antd';
import {
  BellOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  InboxOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useAuth, useApi } from '../../../hooks/useAuth';
import { BottomNav } from '../../../components/BottomNav';
import { useI18n } from '../../../i18n';
import { appRoute } from '../../../routes';
import {
  ensureSubscriberInboxState,
  getSubscriberInboxPendingCounts,
  mergeSubscriberNotificationSnapshot,
  queueNotificationAck,
  queueNotificationRead,
  queueNotificationReadAll,
  type SubscriberInboxNotification,
  type SubscriberInboxOfflineState,
} from '../services/subscriberInboxOfflineService';

const { Title, Text } = Typography;
const LIMIT = 20;

interface NotifItem extends SubscriberInboxNotification {}

interface PagedResponse {
  items: NotifItem[];
  total: number;
  page: number;
  limit: number;
  hasMore?: boolean;
}

const TYPE_MARKER: Record<string, string> = {
  buy: 'BUY',
  buy_signal: 'BUY',
  add_signal: 'ADD',
  sell: 'SELL',
  sell_signal: 'SELL',
  stop_loss: 'RISK',
  stop_loss_signal: 'RISK',
  system: 'SYS',
};

function dedupeNotifications(items: NotifItem[]): NotifItem[] {
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export const NotificationsPage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const { t, formatDate } = useI18n();

  const [items, setItems] = useState<NotifItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [usingLocalSnapshot, setUsingLocalSnapshot] = useState(false);

  const applyInboxState = (state: SubscriberInboxOfflineState, options?: { useLocalSnapshot?: boolean }) => {
    setItems(state.notifications as NotifItem[]);
    setPendingSyncCount(getSubscriberInboxPendingCounts(user?.id ?? '').notifications);
    setUsingLocalSnapshot(Boolean(options?.useLocalSnapshot));
  };

  const load = useCallback(async (pg = 1, silent = false) => {
    if (!user) return;
    if (!silent) {
      setLoading(true);
    }

    try {
      setPendingSyncCount(getSubscriberInboxPendingCounts(user.id).notifications);

      const res = await apiFetch<PagedResponse>(`/api/notifications?page=${pg}&limit=${LIMIT}`);
      const nextItems = Array.isArray(res.items)
        ? res.items.map(item => ({
          ...item,
          trade_id: item.trade_id ?? null,
          body: item.body ?? null,
          ack_required: item.ack_required ?? false,
          acknowledged_at: item.acknowledged_at ?? null,
        }))
        : [];
      const currentItems = pg === 1 ? [] : ensureSubscriberInboxState(user.id).notifications as NotifItem[];
      const merged = mergeSubscriberNotificationSnapshot(user.id, dedupeNotifications([...currentItems, ...nextItems]));
      applyInboxState(merged);
      setHasMore(typeof res.hasMore === 'boolean' ? res.hasMore : pg * LIMIT < res.total);
      setPage(pg);
    } catch {
      const fallback = ensureSubscriberInboxState(user.id);
      applyInboxState(fallback, { useLocalSnapshot: true });
      if (!silent) {
        message.info('目前顯示最近一次保存的本機通知快照；需要時請點擊底部同步按鈕。');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [apiFetch, user]);

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }

    const localState = ensureSubscriberInboxState(user.id);
    applyInboxState(localState, { useLocalSnapshot: localState.notifications.length > 0 || localState.pending.length > 0 });
    setLoading(false);
    void load(1);
  }, [user, navigate, load]);

  const markRead = (id: string) => {
    if (!user) return;
    const queued = queueNotificationRead(user.id, id);
    applyInboxState(queued, { useLocalSnapshot: queued.pending.length > 0 });
  };

  const markAllRead = async () => {
    if (!user) return;
    setMarkingAll(true);
    try {
      const queued = queueNotificationReadAll(user.id);
      applyInboxState(queued, { useLocalSnapshot: queued.pending.length > 0 });
      message.success('已把全部已讀操作保存到本機；點擊底部同步按鈕後才會提交。');
    } catch {
      message.error(t('notifications.actionFailed'));
    } finally {
      setMarkingAll(false);
    }
  };

  const acknowledgeNotification = (id: string) => {
    if (!user) return;
    const queued = queueNotificationAck(user.id, id);
    applyInboxState(queued, { useLocalSnapshot: queued.pending.length > 0 });
    message.success('已把通知確認保存到本機；點擊底部同步按鈕後才會提交。');
  };

  const unreadCount = items.filter(item => !item.is_read).length;
  const readCount = items.length - unreadCount;
  const tradeLinkedCount = items.filter(item => Boolean(item.trade_id)).length;
  const ackRequiredCount = items.filter(item => item.ack_required && !item.acknowledged_at).length;
  const pendingActionCount = items.filter(item => item.pending).length;
  const latestUnread = items.find(item => !item.is_read);
  const typeLabels: Record<string, string> = {
    buy: t('notifications.type.buy'),
    buy_signal: t('notifications.type.buy'),
    add_signal: t('notifications.type.buy'),
    sell: t('notifications.type.sell'),
    sell_signal: t('notifications.type.sell'),
    stop_loss: t('notifications.type.stop_loss'),
    stop_loss_signal: t('notifications.type.stop_loss'),
    system: t('notifications.type.system'),
  };

  const fmtTime = (value: string) =>
    formatDate(value, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  const openNotification = (item: NotifItem) => {
    if (user && !item.is_read) {
      const queued = queueNotificationRead(user.id, item.id);
      applyInboxState(queued, { useLocalSnapshot: queued.pending.length > 0 });
    }

    if (item.trade_id) {
      navigate(appRoute(`trade/adjust?id=${encodeURIComponent(item.trade_id)}&notification=${encodeURIComponent(item.id)}`));
    }
  };

  const handleUnreadKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, item: NotifItem) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      void openNotification(item);
    }
  };

  return (
    <div className="mobile-shell">
      <div className="mobile-shell__inner">
        <div className="mobile-premium-hero">
          <div className="mobile-premium-hero__top">
            <div className="mobile-premium-hero__copy">
              <div className="mobile-eyebrow">{t('notifications.eyebrow')}</div>
              <Title level={2} className="mobile-page-title" style={{ fontSize: 32, margin: 0 }}>
                {t('notifications.title')}
              </Title>
              <Text className="mobile-page-subtitle" style={{ display: 'block' }}>
                {t('notifications.subtitle')}
              </Text>
            </div>
            <div className="mobile-premium-hero__actions">
              {unreadCount > 0 ? (
                <Button className="mobile-ghost-action" icon={<CheckOutlined />} loading={markingAll} onClick={() => void markAllRead()}>
                  {t('notifications.markAll')}
                </Button>
              ) : null}
              <Button className="mobile-ghost-action" icon={<BellOutlined />} onClick={() => navigate(appRoute('watchlist'))}>
                {t('notifications.watchlist')}
              </Button>
            </div>
          </div>
          <div className="mobile-inline-metrics">
            <span className="mobile-inline-metric">{t('notifications.metric.loaded')} <strong>{items.length}</strong></span>
            <span className="mobile-inline-metric">{t('notifications.metric.unread')} <strong>{unreadCount}</strong></span>
            <span className="mobile-inline-metric">{t('notifications.metric.read')} <strong>{readCount}</strong></span>
          </div>
        </div>

        {pendingSyncCount > 0 || usingLocalSnapshot ? (
          <div className="mobile-info-banner" style={{ marginBottom: 16 }}>
            {pendingSyncCount > 0
              ? `目前有 ${pendingSyncCount} 筆通知互動待同步；點擊底部同步按鈕後才會送出。`
              : '目前顯示最近一次保存的本機通知快照。'}
          </div>
        ) : null}

        <div className="mobile-summary-grid">
          <div className="mobile-summary-card">
            <div className="mobile-summary-label">{t('notifications.summary.total')}</div>
            <div className="mobile-summary-value">{items.length}</div>
            <div className="mobile-summary-caption">{t('notifications.summary.total.caption')}</div>
          </div>
          <div className="mobile-summary-card">
            <div className="mobile-summary-label">{t('notifications.summary.unread')}</div>
            <div className="mobile-summary-value">{unreadCount}</div>
            <div className="mobile-summary-caption">{t('notifications.summary.unread.caption')}</div>
          </div>
          <div className="mobile-summary-card">
            <div className="mobile-summary-label">{t('notifications.summary.read')}</div>
            <div className="mobile-summary-value">{readCount}</div>
            <div className="mobile-summary-caption">{t('notifications.summary.read.caption')}</div>
          </div>
        </div>

        <div className="subscriber-snapshot-grid">
          <article className="subscriber-snapshot-card is-info">
            <div className="subscriber-snapshot-card__eyebrow">交易連動</div>
            <div className="subscriber-snapshot-card__value">{tradeLinkedCount}</div>
            <div className="subscriber-snapshot-card__note">可直接跳到交易調整頁的事件</div>
          </article>
          <article className={`subscriber-snapshot-card ${ackRequiredCount > 0 ? 'is-warning' : 'is-success'}`}>
            <div className="subscriber-snapshot-card__eyebrow">需確認</div>
            <div className="subscriber-snapshot-card__value">{ackRequiredCount}</div>
            <div className="subscriber-snapshot-card__note">尚未完成確認的訊號與系統事件</div>
          </article>
          <article className={`subscriber-snapshot-card ${pendingActionCount > 0 ? 'is-warning' : 'is-neutral'}`}>
            <div className="subscriber-snapshot-card__eyebrow">待同步</div>
            <div className="subscriber-snapshot-card__value">{pendingActionCount}</div>
            <div className="subscriber-snapshot-card__note">{latestUnread ? `最新未讀 ${fmtTime(latestUnread.created_at)}` : '沒有未讀事件'}</div>
          </article>
        </div>

        {loading && items.length === 0 ? (
          <div className="mobile-panel" style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
        ) : items.length === 0 ? (
          <div className="mobile-panel mobile-empty">
            <Empty
              description={t('notifications.empty.title')}
              style={{ padding: 40, color: '#7b9586' }}
              image={<InboxOutlined style={{ fontSize: 42, color: '#67c98a' }} />}
            />
            <Button type="primary" onClick={() => navigate(appRoute('watchlist'))}>{t('notifications.empty.action')}</Button>
          </div>
        ) : (
          <>
            <div className="mobile-panel">
              <div className="mobile-section-header">
                <div>
                  <div className="mobile-section-title">{t('notifications.timeline.title')}</div>
                  <div className="mobile-section-note">{t('notifications.timeline.note')}</div>
                </div>
                <span className="mobile-soft-tag">{t('notifications.timeline.pending', { count: unreadCount })}</span>
              </div>
              <div className="subscriber-notification-stack">
                {items.map(item => {
                  const toneClass = item.type.includes('buy') || item.type.includes('add')
                    ? 'buy'
                    : item.type.includes('sell')
                      ? 'sell'
                      : item.type.includes('stop_loss')
                        ? 'risk'
                        : 'system';
                  const interactiveProps = (!item.is_read || Boolean(item.trade_id))
                    ? {
                        role: 'button' as const,
                        tabIndex: 0,
                        onClick: () => void openNotification(item),
                        onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => handleUnreadKeyDown(event, item),
                      }
                    : {};

                  return (
                    <article
                      key={item.id}
                      {...interactiveProps}
                      className={`subscriber-notification-card subscriber-notification-card--${toneClass}${item.is_read ? '' : ' is-unread'}`}
                    >
                      <div className="subscriber-notification-card__top">
                        <div>
                          <div className="subscriber-notification-card__eyebrow">
                            {TYPE_MARKER[item.type] ?? 'SYS'} · {typeLabels[item.type] ?? t('notifications.type.default')}
                          </div>
                          <div className="subscriber-notification-card__title">{item.title}</div>
                        </div>

                        <div className="subscriber-card-pills">
                          <span className={`subscriber-status-pill ${item.is_read ? 'is-neutral' : 'is-info'}`}>
                            {item.is_read ? t('notifications.state.read') : t('notifications.state.unread')}
                          </span>
                          {item.ack_required ? (
                            <span className={`subscriber-status-pill ${item.acknowledged_at ? 'is-success' : 'is-warning'}`}>
                              <SafetyCertificateOutlined /> {item.acknowledged_at ? '已確認' : '需確認'}
                            </span>
                          ) : null}
                          {item.pending ? (
                            <span className="subscriber-status-pill is-warning">
                              <SyncOutlined /> 待同步
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {item.body ? (
                        <Text className="subscriber-notification-card__body">{item.body}</Text>
                      ) : null}

                      <div className="subscriber-notification-card__footer">
                        <div className="subscriber-notification-card__meta">
                          <ClockCircleOutlined /> {fmtTime(item.created_at)}
                        </div>
                        <div className="subscriber-notification-card__actions">
                          {item.trade_id ? (
                            <Button
                              size="small"
                              onClick={event => {
                                event.stopPropagation();
                                void openNotification(item);
                              }}
                            >
                              查看交易
                            </Button>
                          ) : null}
                          {!item.is_read ? (
                            <Button
                              size="small"
                              onClick={event => {
                                event.stopPropagation();
                                markRead(item.id);
                              }}
                            >
                              標記已讀
                            </Button>
                          ) : null}
                          {item.ack_required && !item.acknowledged_at ? (
                            <Button
                              type="primary"
                              size="small"
                              onClick={event => {
                                event.stopPropagation();
                                void acknowledgeNotification(item.id);
                              }}
                            >
                              確認已讀
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>

            {hasMore ? (
              <div style={{ textAlign: 'center', padding: 16 }}>
                <Button type="link" loading={loading} onClick={() => void load(page + 1)}>
                  {t('notifications.loadMore')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>

      <BottomNav />
    </div>
  );
};
