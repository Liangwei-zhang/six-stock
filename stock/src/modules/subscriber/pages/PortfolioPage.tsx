import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Typography, Button, Modal, Input, InputNumber,
  Spin, message, Form, List, Tag,
} from 'antd';
import {
  BankOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  SearchOutlined,
  SettingOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useAuth, useApi } from '../../../hooks/useAuth';
import { BottomNav } from '../../../components/BottomNav';
import { useI18n } from '../../../i18n';
import { appRoute } from '../../../routes';
import { searchSymbols } from '../../../services/searchService';
import {
  ensureSubscriberOfflineState,
  mergeSubscriberRemoteSnapshot,
  queuePortfolioDelete,
  queuePortfolioSave,
  type SubscriberOfflineState,
} from '../services/subscriberOfflineService';
import { formatPortfolioLimitMessage, getMaxPortfolioCount } from '../services/subscriberPlanLimits';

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
  updated_at?: string;
  pending?: boolean;
}

interface AccountSummary {
  totalCapital: number;
  currency: string;
}

interface AccountResponse {
  account: AccountSummary;
}

interface SearchResult {
  symbol: string;
  name: string;
  assetType: string;
  exchange?: string;
}

export const PortfolioPage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const { t, formatCurrency, formatNumber } = useI18n();
  const [form] = Form.useForm();
  const symbolSearchRequestRef = useRef(0);

  const [items, setItems] = useState<PortfolioItem[]>([]);
  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editItem, setEditItem] = useState<PortfolioItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [usingLocalSnapshot, setUsingLocalSnapshot] = useState(false);
  const [symbolQuery, setSymbolQuery] = useState('');
  const [symbolSearchResults, setSymbolSearchResults] = useState<SearchResult[]>([]);
  const [symbolSearching, setSymbolSearching] = useState(false);

  const fmtMoney = (value: number, currency = 'USD', digits = 2) =>
    formatCurrency(value, currency, { minimumFractionDigits: digits, maximumFractionDigits: digits });

  const fmtShares = (value: number) =>
    formatNumber(Math.trunc(value), { maximumFractionDigits: 0 });

  const fmtPct = (value: number, digits = 1) =>
    formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });

  const applyOfflineState = (state: SubscriberOfflineState, options?: { useLocalSnapshot?: boolean }) => {
    setItems(state.portfolio as PortfolioItem[]);
    setAccount({
      totalCapital: state.account.totalCapital ?? 0,
      currency: state.account.currency ?? 'USD',
    });
    setPendingSyncCount(state.pending.length);
    setUsingLocalSnapshot(Boolean(options?.useLocalSnapshot) || state.pending.length > 0);
  };

  const load = async (silent = false) => {
    if (!user) return;
    if (!silent) {
      setLoading(true);
    }

    try {
      const [portfolio, acc] = await Promise.all([
        apiFetch<PortfolioItem[]>('/api/portfolio'),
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
            plan: user.plan,
            totalCapital: acc.account.totalCapital,
            currency: acc.account.currency,
          },
          portfolio: portfolio.map(item => ({
            ...item,
            target_profit: item.target_profit ?? 0.15,
            stop_loss: item.stop_loss ?? 0.08,
            notify: item.notify ?? true,
            notes: item.notes ?? null,
            updated_at: item.updated_at ?? new Date().toISOString(),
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
        plan: user.plan,
      });
      applyOfflineState(fallback, { useLocalSnapshot: true });
      if (!silent) {
        message.info('目前顯示本機持倉草稿；需要時請點擊底部同步按鈕。');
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
      plan: user.plan,
    });
    applyOfflineState(localState, { useLocalSnapshot: localState.portfolio.length > 0 || localState.pending.length > 0 });
    setLoading(false);
    void load();
  }, [user, navigate]);

  useEffect(() => {
    if (!modalOpen || !!editItem) {
      return;
    }

    const query = symbolQuery.trim();
    if (query.length < 1) {
      setSymbolSearchResults([]);
      setSymbolSearching(false);
      return;
    }

    const requestId = ++symbolSearchRequestRef.current;
    const timer = window.setTimeout(async () => {
      setSymbolSearching(true);
      try {
        const results = await searchSymbols(query);
        if (requestId !== symbolSearchRequestRef.current) {
          return;
        }
        setSymbolSearchResults(Array.isArray(results) ? results : []);
      } catch {
        if (requestId === symbolSearchRequestRef.current) {
          setSymbolSearchResults([]);
        }
      } finally {
        if (requestId === symbolSearchRequestRef.current) {
          setSymbolSearching(false);
        }
      }
    }, 280);

    return () => {
      window.clearTimeout(timer);
    };
  }, [modalOpen, editItem, symbolQuery]);

  const openAdd = () => {
    const maxPortfolioCount = getMaxPortfolioCount(user?.plan);
    if (items.length >= maxPortfolioCount) {
      message.warning(formatPortfolioLimitMessage(maxPortfolioCount));
      return;
    }

    setEditItem(null);
    form.resetFields();
    symbolSearchRequestRef.current += 1;
    setSymbolQuery('');
    setSymbolSearchResults([]);
    setSymbolSearching(false);
    setModalOpen(true);
  };

  const openEdit = (item: PortfolioItem) => {
    setEditItem(item);
    form.setFieldsValue({
      symbol: item.symbol,
      shares: Math.trunc(item.shares),
      avg_cost: item.avg_cost,
    });
    symbolSearchRequestRef.current += 1;
    setSymbolQuery(item.symbol);
    setSymbolSearchResults([]);
    setSymbolSearching(false);
    setModalOpen(true);
  };

  const closeForm = () => {
    symbolSearchRequestRef.current += 1;
    setModalOpen(false);
    setEditItem(null);
    form.resetFields();
    setSymbolQuery('');
    setSymbolSearchResults([]);
    setSymbolSearching(false);
  };

  const handleSelectSymbol = (searchResult: SearchResult) => {
    const normalizedSymbol = searchResult.symbol.toUpperCase();
    form.setFieldValue('symbol', normalizedSymbol);
    setSymbolQuery(normalizedSymbol);
    setSymbolSearchResults([]);
    setSymbolSearching(false);
  };

  const handleSave = async () => {
    let vals: { symbol: string; shares: number; avg_cost: number };
    try {
      vals = await form.validateFields();
    } catch {
      return;
    }
    if (!user) return;

    const maxPortfolioCount = getMaxPortfolioCount(user.plan);
    if (!editItem && items.length >= maxPortfolioCount) {
      message.warning(formatPortfolioLimitMessage(maxPortfolioCount));
      return;
    }

    setSaving(true);
    try {
      const symbol = editItem?.symbol ?? vals.symbol?.toUpperCase();
      const queued = queuePortfolioSave(
        user.id,
        {
          symbol,
          shares: Math.trunc(Number(vals.shares)),
          avg_cost: Number(vals.avg_cost),
          target_profit: editItem?.target_profit,
          stop_loss: editItem?.stop_loss,
          notify: editItem?.notify,
          notes: editItem?.notes ?? null,
        },
        editItem ? { id: editItem.id } : undefined,
        {
          name: user.name,
          email: user.email,
          locale: user.locale,
          timezone: user.timezone,
          plan: user.plan,
        },
      );
      applyOfflineState(queued, { useLocalSnapshot: queued.pending.length > 0 });
      closeForm();
      message.success(editItem
        ? `${symbol} 已保存到本機持倉草稿；點擊底部同步按鈕後才會提交。`
        : `${symbol} 已加入本機持倉草稿；點擊底部同步按鈕後才會提交。`);
    } catch (err: any) {
      message.error(err.message || t('portfolio.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string, symbol: string) => {
    if (!user) return;

    const queued = queuePortfolioDelete(
      user.id,
      id,
      {
        name: user.name,
        email: user.email,
        locale: user.locale,
        timezone: user.timezone,
        plan: user.plan,
      },
    );
    applyOfflineState(queued, { useLocalSnapshot: queued.pending.length > 0 });
    message.success(`已從本機持倉草稿移除 ${symbol}；點擊底部同步按鈕後才會提交。`);
  };

  const requestDelete = (id: string, symbol: string) => {
    Modal.confirm({
      title: t('portfolio.removeConfirm', { symbol }),
      content: '這會先把刪除操作保存到本機草稿；點擊底部同步按鈕後才會正式提交。',
      okText: t('common.remove'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: () => handleDelete(id, symbol),
    });
  };

  const currency = account?.currency ?? 'USD';
  const totalCapital = account?.totalCapital ?? 0;
  const deployedCapital = items.reduce((sum, item) => sum + item.total_capital, 0);
  const deployedPct = totalCapital > 0
    ? Math.max(0, Math.min(100, (deployedCapital / totalCapital) * 100))
    : 0;
  const needsCapitalSetup = totalCapital <= 0;
  const availableCapital = Math.max(0, totalCapital - deployedCapital);
  const sortedItems = [...items].sort((left, right) => right.total_capital - left.total_capital);
  const largestHolding = sortedItems[0] ?? null;
  const largestHoldingPct = totalCapital > 0 && largestHolding
    ? (largestHolding.total_capital / totalCapital) * 100
    : 0;
  const maxPortfolioCount = getMaxPortfolioCount(user?.plan);
  const isPortfolioAtLimit = items.length >= maxPortfolioCount;
  const trackedSymbols = new Set(items.map(item => item.symbol.toUpperCase()));
  const normalizedSymbolQuery = symbolQuery.trim().toUpperCase();
  const symbolAlreadyTracked = normalizedSymbolQuery ? trackedSymbols.has(normalizedSymbolQuery) : false;
  const overviewCards = [
    {
      label: '已投入資金',
      value: fmtMoney(deployedCapital, currency, 0),
      note: `占總資金 ${fmtPct(deployedPct)}%`,
      tone: deployedCapital > 0 ? 'success' : 'neutral',
    },
    {
      label: '保留現金',
      value: fmtMoney(availableCapital, currency, 0),
      note: `尚可配置 ${fmtPct(Math.max(0, 100 - deployedPct))}%`,
      tone: availableCapital > 0 ? 'info' : 'warning',
    },
    {
      label: '最大倉位',
      value: largestHolding ? largestHolding.symbol : '未建立',
      note: largestHolding ? `${fmtPct(largestHoldingPct)}% of capital` : '新增第一張資產卡後顯示',
      tone: largestHolding ? (largestHoldingPct >= 35 ? 'warning' : 'success') : 'neutral',
    },
    {
      label: '待同步草稿',
      value: pendingSyncCount > 0 ? `${pendingSyncCount} 筆` : '已清空',
      note: pendingSyncCount > 0 ? '整理後記得點底部同步' : '目前沒有待送出的持倉異動',
      tone: pendingSyncCount > 0 ? 'warning' : 'info',
    },
  ] as const;

  return (
    <div className="mobile-shell">
      <div className="mobile-shell__inner">
        <div className="mobile-premium-hero">
          <div className="mobile-premium-hero__top">
            <div className="mobile-premium-hero__copy">
              <div className="mobile-eyebrow">{t('portfolio.eyebrow')}</div>
              <Title level={2} className="mobile-page-title" style={{ fontSize: 32, margin: 0 }}>
                {t('portfolio.title')}
              </Title>
            </div>
            <div className="mobile-premium-hero__actions">
              <Button type="primary" icon={<PlusOutlined />} onClick={openAdd} disabled={isPortfolioAtLimit}>
                {t('portfolio.addPosition')}
              </Button>
              <Button className="mobile-ghost-action" icon={<SettingOutlined />} onClick={() => navigate(appRoute('settings'))}>
                {t('portfolio.capital')}
              </Button>
            </div>
          </div>
          <div className="mobile-inline-metrics">
            <span className="mobile-inline-metric">{t('portfolio.metric.holdings')} <strong>{items.length}</strong></span>
            <span className="mobile-inline-metric">{t('portfolio.metric.deployed')} <strong>{fmtPct(deployedPct)}%</strong></span>
            <span className="mobile-inline-metric">{t('portfolio.metric.cash')} <strong>{fmtPct(Math.max(0, 100 - deployedPct))}%</strong></span>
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
              ? `目前有 ${pendingSyncCount} 筆持倉本機變更待同步；點擊底部同步按鈕後才會送出。`
              : '目前顯示最近一次保存的本機持倉快照。'}
          </div>
        ) : null}

        {isPortfolioAtLimit ? (
          <div className="mobile-info-banner">
            {formatPortfolioLimitMessage(maxPortfolioCount)}
          </div>
        ) : null}

        <div className="subscriber-snapshot-grid">
          {overviewCards.map(card => (
            <article key={card.label} className={`subscriber-snapshot-card is-${card.tone}`}>
              <div className="subscriber-snapshot-card__eyebrow">{card.label}</div>
              <div className="subscriber-snapshot-card__value">{card.value}</div>
              <div className="subscriber-snapshot-card__note">{card.note}</div>
            </article>
          ))}
        </div>

        {largestHoldingPct >= 35 ? (
          <div className="mobile-info-banner">
            <BankOutlined style={{ marginRight: 8 }} />
            {largestHolding?.symbol} 目前占總資金 {fmtPct(largestHoldingPct)}%，若這是單一主倉，建議同步檢查止盈與止損設定。
          </div>
        ) : null}

        <div className="mobile-panel">
          <div className="mobile-section-header">
            <div>
              <div className="mobile-section-title">{t('portfolio.ledger.title')}</div>
            </div>
            <span className="mobile-soft-tag">{t('portfolio.ledger.records', { count: items.length })}</span>
          </div>
          {loading ? (
            <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
          ) : items.length === 0 ? (
            <div className="mobile-empty">
              <Text className="mobile-muted">{t('portfolio.ledger.empty')}</Text>
              <Button type="primary" style={{ marginTop: 12 }} onClick={openAdd}>{t('portfolio.ledger.createFirst')}</Button>
            </div>
          ) : (
            <div className="mobile-list">
              {sortedItems.map(item => {
                const itemPct = totalCapital > 0 ? (item.total_capital / totalCapital) * 100 : 0;
                return (
                  <article key={item.id} className="subscriber-portfolio-card subscriber-portfolio-card--interactive">
                    <div className="subscriber-portfolio-card__header">
                      <div>
                        <Text strong className="subscriber-portfolio-card__symbol">{item.symbol}</Text>
                        <div className="subscriber-portfolio-card__meta" style={{ marginTop: 6 }}>
                          <span>{fmtShares(item.shares)} {t('portfolio.form.shares')}</span>
                          <span>{t('portfolio.allocation.avg', { price: fmtMoney(item.avg_cost, currency, 2) })}</span>
                        </div>
                      </div>
                      <div className="subscriber-portfolio-card__value">
                        <strong>{fmtMoney(item.total_capital, currency, 0)}</strong>
                        <span>{t('portfolio.ledger.allocation', { pct: fmtPct(itemPct) })}</span>
                      </div>
                    </div>

                    <div className="mobile-allocation-bar" style={{ marginTop: 14 }}>
                      <span style={{ width: `${Math.min(100, Math.max(itemPct, 8))}%` }} />
                    </div>

                    <div className="subscriber-portfolio-card__rules">
                      <span className="subscriber-status-pill is-info">
                        <SyncOutlined /> 目標 +{fmtPct(item.target_profit * 100, 0)}%
                      </span>
                      <span className="subscriber-status-pill is-warning">
                        <BankOutlined /> 止損 -{fmtPct(item.stop_loss * 100, 0)}%
                      </span>
                      <span className="subscriber-status-pill is-neutral">
                        <ClockCircleOutlined /> {item.updated_at ? new Date(item.updated_at).toLocaleString() : '待同步'}
                      </span>
                      {item.pending ? (
                        <span className="subscriber-status-pill is-warning">待同步</span>
                      ) : null}
                    </div>

                    <div className="mobile-list-actions">
                      <Button
                        type="text"
                        icon={<EditOutlined />}
                        size="small"
                        style={{ color: '#5f7a6a' }}
                        onClick={() => openEdit(item)}
                      />
                      <Button
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        size="small"
                        onClick={() => requestDelete(item.id, item.symbol)}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <Modal
        open={modalOpen}
        title={editItem ? t('portfolio.modal.editTitle', { symbol: editItem.symbol }) : t('portfolio.modal.addTitle')}
        onOk={() => void handleSave()}
        onCancel={closeForm}
        confirmLoading={saving}
        okText={editItem ? t('portfolio.modal.editOk') : t('portfolio.modal.addOk')}
        cancelText={t('common.cancel')}
        rootClassName="mobile-modal"
        styles={{ content: { background: '#ffffff' }, header: { background: '#ffffff', color: '#183024' } }}
      >
        <Text className="mobile-page-subtitle" style={{ display: 'block', marginBottom: 16 }}>
          {t('portfolio.modal.subtitle')}
        </Text>
        <Form form={form} layout="vertical">
          <Form.Item name="symbol" label={<span style={{ color: '#5f7a6a' }}>{t('portfolio.form.symbol')}</span>} rules={[{ required: true, message: t('portfolio.form.symbolRequired') }]}>
            <Input
              prefix={<SearchOutlined />}
              placeholder={t('portfolio.form.symbolPlaceholder')}
              disabled={!!editItem}
              style={{ background: '#ffffff', borderColor: 'rgba(93, 187, 123, 0.18)', color: '#183024' }}
              onChange={event => {
                const normalizedValue = event.target.value.toUpperCase();
                form.setFieldValue('symbol', normalizedValue);
                setSymbolQuery(normalizedValue);
              }}
              onPressEnter={() => {
                const firstResult = symbolSearchResults.find(searchResult => !trackedSymbols.has(searchResult.symbol.toUpperCase()));
                if (firstResult) {
                  handleSelectSymbol(firstResult);
                }
              }}
            />
          </Form.Item>
          {!editItem && normalizedSymbolQuery ? (
            <div style={{ marginTop: -8, marginBottom: 12, color: '#648070', fontSize: 12 }}>
              {symbolAlreadyTracked
                ? `${normalizedSymbolQuery} 已在持倉中`
                : '可直接輸入標的代碼，或從下方搜尋結果快速補全'}
            </div>
          ) : null}

          {!editItem && symbolSearching ? (
            <div style={{ textAlign: 'center', padding: 12 }}><Spin size="small" /></div>
          ) : null}

          {!editItem && symbolQuery.trim() ? (
            <List
              style={{ marginBottom: 16, maxHeight: 240, overflowY: 'auto' }}
              dataSource={symbolSearchResults.slice(0, 30)}
              locale={{ emptyText: '找不到符合的標的，請調整關鍵字或直接輸入代碼' }}
              renderItem={searchResult => {
                const normalizedSymbol = searchResult.symbol.toUpperCase();
                const isTracked = trackedSymbols.has(normalizedSymbol);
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
                        disabled={isTracked}
                        onClick={() => handleSelectSymbol(searchResult)}
                      >
                        {isTracked ? '已在持倉中' : '套用'}
                      </Button>
                    </div>
                  </List.Item>
                );
              }}
            />
          ) : null}

          <Form.Item
            name="shares"
            label={<span style={{ color: '#5f7a6a' }}>{t('portfolio.form.shares')}</span>}
            rules={[
              { required: true, message: t('portfolio.form.sharesRequired') },
              {
                validator: (_, value) => Number.isInteger(value) && value > 0
                  ? Promise.resolve()
                  : Promise.reject(new Error(t('portfolio.form.sharesInvalid'))),
              },
            ]}
          >
            <InputNumber
              min={1}
              step={1}
              precision={0}
              style={{ width: '100%', background: '#ffffff', borderColor: 'rgba(93, 187, 123, 0.18)' }}
              placeholder={t('portfolio.form.sharesPlaceholder')}
            />
          </Form.Item>
          <Form.Item name="avg_cost" label={<span style={{ color: '#5f7a6a' }}>{t('portfolio.form.avgCost', { currency })}</span>} rules={[{ required: true, message: t('portfolio.form.avgCostRequired') }]}>
            <InputNumber
              min={0.000001}
              step={0.01}
              prefix="$"
              style={{ width: '100%', background: '#ffffff', borderColor: 'rgba(93, 187, 123, 0.18)' }}
              placeholder={t('portfolio.form.avgCostPlaceholder')}
            />
          </Form.Item>
        </Form>
      </Modal>

      <BottomNav />
    </div>
  );
};
