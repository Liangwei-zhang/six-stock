import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Button, Modal, message } from 'antd';
import { HomeOutlined, StarOutlined, LineChartOutlined, SettingOutlined, SyncOutlined } from '@ant-design/icons';
import { useI18n } from '../i18n';
import { appRoute } from '../routes';
import { useSubscriberSync } from '../modules/subscriber/hooks/useSubscriberSync';
import { formatSubscriberSyncErrorCategory } from '../modules/subscriber/services/subscriberSyncGovernance';

const TABS = [
  { path: appRoute(),             labelKey: 'nav.home',      icon: <HomeOutlined /> },
  { path: appRoute('watchlist'),  labelKey: 'nav.watchlist', icon: <StarOutlined /> },
  { path: appRoute('portfolio'),  labelKey: 'nav.portfolio', icon: <LineChartOutlined /> },
  { path: appRoute('settings'),   labelKey: 'nav.settings',  icon: <SettingOutlined /> },
] as const;

function formatSyncTime(locale: string, value: string | null): string | null {
  if (!value) return null;
  return new Intl.DateTimeFormat(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

export const BottomNav: React.FC = () => {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { t, locale } = useI18n();
  const {
    pendingTotal,
    pendingDrafts,
    pendingInbox,
    isSyncing,
    retrySync,
    clearPendingQueues,
    lastError,
    lastErrorCategory,
    lastAttemptAt,
    lastSuccessAt,
    lastQueueClearedAt,
    needsRefreshAfterQueueClear,
  } = useSubscriberSync();
  const showSyncBanner = pendingTotal > 0 || needsRefreshAfterQueueClear || (isSyncing && (pendingDrafts > 0 || pendingInbox > 0));
  const syncBreakdown = [
    pendingDrafts > 0 ? t('sync.banner.breakdown.data', { count: pendingDrafts }) : null,
    pendingInbox > 0 ? t('sync.banner.breakdown.inbox', { count: pendingInbox }) : null,
  ].filter(Boolean).join(' / ');
  const lastSuccessLabel = formatSyncTime(locale, lastSuccessAt);
  const lastAttemptLabel = formatSyncTime(locale, lastAttemptAt);
  const lastClearedLabel = formatSyncTime(locale, lastQueueClearedAt);
  const syncMetaLabel = needsRefreshAfterQueueClear
    ? (lastClearedLabel ? t('sync.banner.meta.clearedAt', { time: lastClearedLabel }) : t('sync.banner.meta.cleared'))
    : lastError
      ? t('sync.banner.meta.error', { category: formatSubscriberSyncErrorCategory(lastErrorCategory), message: lastError })
      : lastSuccessLabel
        ? t('sync.banner.meta.success', { time: lastSuccessLabel })
        : t('sync.banner.meta.idle');

  const handleClearQueue = () => {
    Modal.confirm({
      title: t('sync.banner.confirm.clearTitle'),
      content: navigator.onLine
        ? t('sync.banner.confirm.clearOnline')
        : t('sync.banner.confirm.clearOffline'),
      okText: t('sync.banner.confirm.clearOk'),
      cancelText: t('sync.banner.confirm.clearCancel'),
      okButtonProps: { danger: true },
      onOk: () => {
        clearPendingQueues();
        if (navigator.onLine) {
          window.location.reload();
          return;
        }
        message.info(t('sync.banner.clearOfflineSuccess'));
      },
    });
  };

  return (
    <>
      {showSyncBanner ? (
        <div className="mobile-sync-banner">
          <div style={{ minWidth: 0 }}>
            <div className="mobile-sync-banner__title">
              {needsRefreshAfterQueueClear
                ? t('sync.banner.title.cleared')
                : isSyncing
                  ? t('sync.banner.title.syncing', { count: pendingTotal })
                  : t('sync.banner.title.pending', { count: pendingTotal })}
            </div>
            <div className="mobile-sync-banner__meta">
              {syncMetaLabel}
              {syncBreakdown ? ` ｜ ${syncBreakdown}` : ''}
              {!needsRefreshAfterQueueClear && lastAttemptLabel ? ` ｜ ${t('sync.banner.meta.lastAttempt', { time: lastAttemptLabel })}` : ''}
            </div>
          </div>
          <div className="mobile-sync-banner__actions">
            <Button
              type="primary"
              size="small"
              icon={<SyncOutlined spin={isSyncing} />}
              onClick={() => {
                if (needsRefreshAfterQueueClear) {
                  window.location.reload();
                  return;
                }
                void retrySync();
              }}
              disabled={isSyncing}
            >
              {needsRefreshAfterQueueClear ? t('sync.banner.action.refresh') : (isSyncing ? t('sync.banner.action.syncing') : t('sync.banner.action.syncNow'))}
            </Button>
            {!needsRefreshAfterQueueClear && pendingTotal > 0 ? (
              <Button size="small" danger onClick={handleClearQueue}>
                {t('sync.banner.action.clearQueue')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <nav className="mobile-nav">
        {TABS.map(tab => {
          const active = pathname === tab.path;
          return (
            <button
              type="button"
              key={tab.path}
              className={`mobile-nav__tab${active ? ' is-active' : ''}`}
              onClick={() => navigate(tab.path)}
            >
              <span className="mobile-nav__icon">
                {tab.icon}
              </span>
              <span className="mobile-nav__label">{t(tab.labelKey)}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
};
