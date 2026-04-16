import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Typography, List, Switch, Button, Modal, Input,
  Spin, message, Empty, Tag,
} from 'antd';
import { BellOutlined, ClockCircleOutlined, DeleteOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { useAuth, useApi } from '../../../hooks/useAuth';
import { BottomNav } from '../../../components/BottomNav';
import { useI18n } from '../../../i18n';
import { appRoute } from '../../../routes';
import { searchSymbols } from '../../../services/searchService';
import {
  ensureSubscriberOfflineState,
  mergeSubscriberRemoteSnapshot,
  queueWatchlistAdd,
  queueWatchlistDelete,
  queueWatchlistUpdate,
  type SubscriberOfflineState,
} from '../services/subscriberOfflineService';
import { formatWatchlistLimitMessage, getMaxWatchlistCount } from '../services/subscriberPlanLimits';

const { Title, Text } = Typography;

interface WatchItem {
  id: string;
  symbol: string;
  notify: boolean;
  min_score?: number;
  created_at: string;
  pending?: boolean;
}

interface SearchResult {
  symbol: string;
  name: string;
  assetType: string;
  exchange?: string;
}

interface AccountResponse {
  account: {
    totalCapital: number;
  };
}

export const WatchlistPage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const { t, formatDate } = useI18n();
  const searchRequestRef = useRef(0);

  const [items, setItems] = useState<WatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [addingSymbol, setAddingSymbol] = useState<string | null>(null);
  const [totalCapital, setTotalCapital] = useState(0);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [usingLocalSnapshot, setUsingLocalSnapshot] = useState(false);

  const applyOfflineState = (state: SubscriberOfflineState, options?: { useLocalSnapshot?: boolean }) => {
    setItems(state.watchlist as WatchItem[]);
    setTotalCapital(state.account.totalCapital ?? 0);
    setPendingSyncCount(state.pending.length);
    setUsingLocalSnapshot(Boolean(options?.useLocalSnapshot) || state.pending.length > 0);
  };

  const load = async (silent = false) => {
    if (!user) return;
    if (!silent) {
      setLoading(true);
    }

    try {
      const [watchlist, account] = await Promise.all([
        apiFetch<WatchItem[]>('/api/watchlist'),
        apiFetch<AccountResponse>('/api/account/profile'),
      ]);
      const merged = mergeSubscriberRemoteSnapshot(
        user.id,
        {
          account: {
            name: user.name,
            email: user.email,
            locale: user.locale,
            timezone: user.timezone,
            totalCapital: account.account.totalCapital ?? 0,
          },
          watchlist: watchlist.map(item => ({
            ...item,
            min_score: item.min_score ?? 65,
          })),
        },
      );
      applyOfflineState(merged);
    } catch {
      const fallback = ensureSubscriberOfflineState(user.id, {
        name: user.name,
        email: user.email,
        locale: user.locale,
        timezone: user.timezone,
      });
      applyOfflineState(fallback, { useLocalSnapshot: true });
      if (!silent) {
        message.info('目前顯示本機追蹤清單草稿；需要時請點擊底部同步按鈕。');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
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
    applyOfflineState(localState, { useLocalSnapshot: localState.watchlist.length > 0 || localState.pending.length > 0 });
    setLoading(false);
    void load();
  }, [user, navigate]);

  useEffect(() => {
    if (!searchOpen) {
      return;
    }

    const query = searchQ.trim();
    if (query.length < 1) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    const requestId = ++searchRequestRef.current;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await searchSymbols(query);
        if (requestId !== searchRequestRef.current) {
          return;
        }
        setSearchResults(Array.isArray(res) ? res : []);
      } catch {
        if (requestId === searchRequestRef.current) {
          setSearchResults([]);
        }
      } finally {
        if (requestId === searchRequestRef.current) {
          setSearching(false);
        }
      }
    }, 280);

    return () => {
      window.clearTimeout(timer);
    };
  }, [searchOpen, searchQ]);

  const handleCloseSearch = () => {
    searchRequestRef.current += 1;
    setSearchOpen(false);
    setSearchQ('');
    setSearchResults([]);
    setSearching(false);
    setAddingSymbol(null);
  };

  const handleAdd = async (searchResult: SearchResult) => {
    if (!user) return;

    const normalizedSymbol = searchResult.symbol.toUpperCase();
    const planWatchlistLimit = getMaxWatchlistCount(user.plan);
    if (items.some(item => item.symbol.toUpperCase() === normalizedSymbol)) {
      message.info(`${normalizedSymbol} 已在追蹤清單中`);
      handleCloseSearch();
      return;
    }

    if (items.length >= planWatchlistLimit) {
      message.warning(formatWatchlistLimitMessage(planWatchlistLimit));
      return;
    }

    setAddingSymbol(normalizedSymbol);

    const queued = queueWatchlistAdd(
      user.id,
      { symbol: normalizedSymbol, notify: true, min_score: 65 },
      {
        name: user.name,
        email: user.email,
        locale: user.locale,
        timezone: user.timezone,
      },
    );
    applyOfflineState(queued, { useLocalSnapshot: queued.pending.length > 0 });
    handleCloseSearch();
    message.success(`已將 ${normalizedSymbol} 保存到本機草稿；點擊底部同步按鈕後才會提交。`);
  };

  const handleToggleNotify = async (item: WatchItem, notify: boolean) => {
    if (!user) return;

    const queued = queueWatchlistUpdate(
      user.id,
      item.id,
      { notify },
      {
        name: user.name,
        email: user.email,
        locale: user.locale,
        timezone: user.timezone,
      },
    );
    applyOfflineState(queued, { useLocalSnapshot: queued.pending.length > 0 });
    message.success(`已將 ${item.symbol} 的提醒設定保存到本機草稿。`);
  };

  const handleDelete = async (id: string, symbol: string) => {
    if (!user) return;

    const queued = queueWatchlistDelete(
      user.id,
      id,
      {
        name: user.name,
        email: user.email,
        locale: user.locale,
        timezone: user.timezone,
      },
    );
    applyOfflineState(queued, { useLocalSnapshot: queued.pending.length > 0 });
    message.success(`已從本機草稿移除 ${symbol}；點擊底部同步按鈕後才會提交。`);
  };

  const requestDelete = (id: string, symbol: string) => {
    Modal.confirm({
      title: t('watchlist.removeConfirm', { symbol }),
      content: '這會先把刪除操作保存到本機草稿；點擊底部同步按鈕後才會正式提交。',
      okText: t('common.remove'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: () => handleDelete(id, symbol),
    });
  };

  const fmtDate = (value: string) =>
    formatDate(value, { month: 'short', day: 'numeric' });

  const alertsEnabled = items.filter(item => item.notify).length;
  const latestAdd = items.length > 0
    ? [...items].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at))[0]
    : null;
  const needsCapitalSetup = totalCapital <= 0;
  const maxWatchlistCount = getMaxWatchlistCount(user?.plan);
  const trackedSymbols = new Set(items.map(item => item.symbol.toUpperCase()));
  const manualAddSymbol = searchQ.trim().toUpperCase();
  const isWatchlistAtLimit = items.length >= maxWatchlistCount;
  const canManualAdd = /^[A-Z][A-Z0-9.-]{0,9}$/.test(manualAddSymbol)
    && !trackedSymbols.has(manualAddSymbol)
    && !isWatchlistAtLimit;
  const manualAddHint = searchQ.trim().length === 0
    ? null
    : trackedSymbols.has(manualAddSymbol)
      ? `${manualAddSymbol} 已在追蹤清單中`
      : isWatchlistAtLimit
        ? formatWatchlistLimitMessage(maxWatchlistCount)
      : canManualAdd
        ? `按 Enter 可直接加入 ${manualAddSymbol}`
        : '代碼格式示例：AAPL、TSLA、BTC-USD';

  return (
    <div className="mobile-shell">
      <div className="mobile-shell__inner">
        <div className="mobile-premium-hero">
          <div className="mobile-premium-hero__top">
            <div className="mobile-premium-hero__copy">
              <div className="mobile-eyebrow">{t('watchlist.eyebrow')}</div>
              <Title level={2} className="mobile-page-title" style={{ fontSize: 32, margin: 0 }}>
                {t('watchlist.title')}
              </Title>
            </div>
            <div className="mobile-premium-hero__actions">
              <Button type="primary" icon={<PlusOutlined />} onClick={() => setSearchOpen(true)}>
                {t('watchlist.addSymbol')}
              </Button>
              <Button className="mobile-ghost-action" icon={<BellOutlined />} onClick={() => navigate(appRoute('notifications'))}>
                {t('watchlist.inbox')}
              </Button>
            </div>
          </div>
          <div className="mobile-inline-metrics">
            <span className="mobile-inline-metric">{t('watchlist.metric.tracked')} <strong>{items.length}</strong></span>
            <span className="mobile-inline-metric">{t('watchlist.metric.alerts')} <strong>{alertsEnabled}</strong></span>
            <span className="mobile-inline-metric">{t('watchlist.metric.latest')} <strong>{latestAdd ? latestAdd.symbol : '--'}</strong></span>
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

        {pendingSyncCount > 0 || usingLocalSnapshot ? (
          <div className="mobile-info-banner">
            {pendingSyncCount > 0
              ? `目前有 ${pendingSyncCount} 筆追蹤清單本機變更待同步；點擊底部同步按鈕後才會送出。`
              : '目前顯示最近一次保存的本機追蹤清單快照。'}
          </div>
        ) : null}

        {isWatchlistAtLimit ? (
          <div className="mobile-info-banner">
            {formatWatchlistLimitMessage(maxWatchlistCount)}
          </div>
        ) : null}

        <div className="mobile-panel mobile-panel--highlight">
          <div className="mobile-section-header">
            <div>
              <div className="mobile-section-title">{t('watchlist.section.title')}</div>
            </div>
            <span className="mobile-soft-tag">{t('watchlist.metric.tracked')} {items.length}</span>
          </div>
          {loading ? (
            <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
          ) : items.length === 0 ? (
            <div className="mobile-empty">
              <Empty description={t('watchlist.empty.title')} style={{ padding: 20, color: '#7b9586' }} />
              <Button type="primary" onClick={() => setSearchOpen(true)}>{t('watchlist.empty.action')}</Button>
            </div>
          ) : (
            <div className="mobile-list">
              {items.map(item => (
                <div key={item.id} className="mobile-list-card mobile-list-card--active mobile-list-card--ledger">
                  <div className="mobile-list-row">
                    <div>
                      <Text strong className="mobile-symbol">{item.symbol}</Text>
                      <div className="mobile-allocation-meta" style={{ marginTop: 6 }}>
                        <span>{item.notify ? t('watchlist.item.alertsEnabled') : t('watchlist.item.alertsPaused')}</span>
                        <span>{t('watchlist.item.added', { date: fmtDate(item.created_at) })}</span>
                      </div>
                    </div>
                  </div>
                  <div className="mobile-chip-row" style={{ marginTop: 12 }}>
                    <span className="mobile-soft-tag mobile-soft-tag--list">
                      <BellOutlined /> {item.notify ? t('watchlist.tag.alertsOn') : t('watchlist.tag.alertsOff')}
                    </span>
                    <span className="mobile-soft-tag mobile-soft-tag--list">
                      <ClockCircleOutlined /> {fmtDate(item.created_at)}
                    </span>
                    {item.pending ? (
                      <span className="mobile-soft-tag mobile-soft-tag--list">待同步</span>
                    ) : null}
                  </div>
                  <div className="mobile-list-actions">
                    <Switch
                      size="small"
                      checked={item.notify}
                      onChange={value => void handleToggleNotify(item, value)}
                    />
                    <Button
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      size="small"
                      onClick={() => requestDelete(item.id, item.symbol)}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <Modal
        open={searchOpen}
        title={t('watchlist.search.title')}
        footer={null}
        rootClassName="mobile-modal"
        onCancel={handleCloseSearch}
        styles={{ content: { background: '#ffffff' }, header: { background: '#ffffff', color: '#183024' } }}
      >
        <Input
          prefix={<SearchOutlined />}
          placeholder={t('watchlist.search.placeholder')}
          value={searchQ}
          onChange={event => setSearchQ(event.target.value)}
          onPressEnter={() => {
            if (!manualAddSymbol) return;
            if (canManualAdd) {
              void handleAdd({ symbol: manualAddSymbol, name: '手動輸入', assetType: 'manual' });
              return;
            }
            if (trackedSymbols.has(manualAddSymbol)) {
              message.info(`${manualAddSymbol} 已在追蹤清單中`);
            }
          }}
          allowClear
          autoFocus
          style={{ background: '#ffffff', border: '1px solid rgba(93, 187, 123, 0.18)', color: '#183024' }}
        />

        {manualAddHint ? (
          <div style={{ marginTop: 8, color: '#648070', fontSize: 12 }}>{manualAddHint}</div>
        ) : null}

        {canManualAdd ? (
          <Button
            block
            style={{ marginTop: 12 }}
            loading={addingSymbol === manualAddSymbol}
            onClick={() => void handleAdd({ symbol: manualAddSymbol, name: '手動輸入', assetType: 'manual' })}
          >
            直接加入 {manualAddSymbol}
          </Button>
        ) : null}

        {searching ? (
          <div style={{ textAlign: 'center', padding: 16 }}><Spin size="small" /></div>
        ) : null}

        <List
          style={{ marginTop: 8, maxHeight: 320, overflowY: 'auto' }}
          dataSource={searchResults}
          locale={{ emptyText: searchQ ? t('watchlist.search.empty') : t('watchlist.search.start') }}
          renderItem={searchResult => {
            const normalizedSymbol = searchResult.symbol.toUpperCase();
            const isTracked = trackedSymbols.has(normalizedSymbol);
            const isAdding = addingSymbol === normalizedSymbol;

            return (
              <List.Item style={{ padding: '10px 0', borderBottom: '1px solid rgba(93, 187, 123, 0.14)' }}>
                <div style={{ width: '100%', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                  <div>
                    <Text strong style={{ color: '#183024' }}>{searchResult.symbol}</Text>
                    <Text style={{ color: '#5f7a6a', marginLeft: 8, fontSize: 13 }}>{searchResult.name}</Text>
                    <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <Tag color="green" style={{ marginInlineEnd: 0 }}>{searchResult.assetType}</Tag>
                      {searchResult.exchange ? (
                        <Tag color="default" style={{ marginInlineEnd: 0 }}>{searchResult.exchange}</Tag>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    type={isTracked ? 'default' : 'primary'}
                    size="small"
                    disabled={isTracked || isWatchlistAtLimit}
                    loading={isAdding}
                    onClick={() => void handleAdd(searchResult)}
                  >
                    {isTracked ? t('watchlist.metric.tracked') : isWatchlistAtLimit ? '已達上限' : t('watchlist.addSymbol')}
                  </Button>
                </div>
              </List.Item>
            );
          }}
        />
      </Modal>

      <BottomNav />
    </div>
  );
};
