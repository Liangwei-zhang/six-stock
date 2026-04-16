import React, { useEffect, useMemo, useState } from 'react';
import {
  App as AntApp,
  Button,
  ConfigProvider,
  Empty,
  Layout,
  Spin,
  Tag,
  Typography,
} from 'antd';
import {
  BellOutlined,
  CloseOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { alertService } from './services/alertService';
import { indicatorService } from './services/indicatorService';
import { stockService } from './services/stockService';
import {
  getAlertsFromServer,
  getFactorSnapshotFromServer,
  getIntegrationStatusFromServer,
  getPaperAccountFromServer,
  getPaperFillsFromServer,
  getStrategyPromotionsFromServer,
  openAlertStream,
} from './services/serverBridge';
import { assetTypeColor } from './services/searchService';
import { useSimplifiedChinese } from './hooks/useSimplifiedChinese';
import { useStockData } from './hooks/useStockData';
import { useChart } from './hooks/useChart';
import { AlertPanel } from './components/AlertPanel';
import { SearchModal } from './components/SearchModal';
import {
  Alert,
  FactorSnapshotSummary,
  IntegrationStatusSnapshotSummary,
  PaperAccountSummary,
  PaperFillSummary,
  StrategyPromotionSummary,
} from './types';
import { getDesktopAssetTypeLabel } from './utils/desktopLabels';
import { fmtPrice } from './utils/format';
import { SOURCE_CONFIG } from './utils/constants';
import { useI18n } from './i18n';
import { getSurfaceAntdTheme } from './core/uiproTheme';
import { useSurfaceTheme } from './hooks/useSurfaceTheme';
import './App.css';
import './desktop-atlas.css';
import './surface-reboot.css';

const { Paragraph } = Typography;

function formatClock(value: Date): string {
  return value.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDateTime(value?: string | null): string {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  return date.toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getStatusTone(status: string): string {
  switch (status) {
    case 'healthy':
      return 'green';
    case 'degraded':
      return 'volcano';
    case 'idle':
      return 'gold';
    case 'disabled':
      return 'default';
    case 'paper':
      return 'blue';
    default:
      return 'processing';
  }
}

const App: React.FC = () => {
  const { antdLocale } = useI18n();
  useSimplifiedChinese();
  useSurfaceTheme('desktop');

  const [selectedStock, setSelectedStock] = useState('');
  const [alertVisible, setAlertVisible] = useState(false);
  const [searchVisible, setSearchVisible] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [factorSnapshot, setFactorSnapshot] = useState<FactorSnapshotSummary | null>(null);
  const [paperAccount, setPaperAccount] = useState<PaperAccountSummary | null>(null);
  const [paperFills, setPaperFills] = useState<PaperFillSummary[]>([]);
  const [promotions, setPromotions] = useState<StrategyPromotionSummary[]>([]);
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatusSnapshotSummary | null>(null);
  const [opsLoading, setOpsLoading] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const sync = () => {
      setAlerts([...alertService.getAlerts()]);
      setUnreadCount(alertService.getUnreadCount());
    };

    alertService.setOnChange(sync);
    sync();

    return () => alertService.setOnChange(() => {});
  }, []);

  useEffect(() => {
    let disposed = false;
    let closeStream: (() => void) | null = null;

    const applyPayload = (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return;
      const frame = payload as Record<string, unknown>;
      if (frame.type === 'snapshot' && Array.isArray(frame.alerts)) {
        alertService.syncBridgeAlerts(frame.alerts);
        return;
      }
      if (frame.type === 'alert') {
        alertService.ingestBridgeAlert(frame.payload);
      }
    };

    void (async () => {
      const initialAlerts = await getAlertsFromServer();
      if (disposed) return;
      alertService.syncBridgeAlerts(initialAlerts);
      closeStream = await openAlertStream(applyPayload);
    })();

    return () => {
      disposed = true;
      closeStream?.();
    };
  }, []);

  const {
    initialized,
    stocks,
    watchlistItems,
    refreshKey,
    subscriberUniverseActive,
    handleAdd,
    handleRemove,
    updateUI,
  } = useStockData();
  const allowWatchlistEditing = !subscriberUniverseActive;

  useEffect(() => {
    let active = true;

    const loadResearchOps = async () => {
      setOpsLoading(true);
      const [account, fills, promotionRows, snapshot, statusSnapshot] = await Promise.all([
        getPaperAccountFromServer(),
        getPaperFillsFromServer(8),
        getStrategyPromotionsFromServer('1d', 8),
        selectedStock ? getFactorSnapshotFromServer(selectedStock) : Promise.resolve(null),
        getIntegrationStatusFromServer(),
      ]);
      if (!active) return;
      setPaperAccount(account);
      setPaperFills(fills);
      setPromotions(promotionRows);
      setFactorSnapshot(snapshot);
      setIntegrationStatus(statusSnapshot);
      setOpsLoading(false);
    };

    void loadResearchOps();

    return () => {
      active = false;
    };
  }, [refreshKey, selectedStock]);

  useEffect(() => {
    if (!initialized) return;
    if (watchlistItems.length === 0) {
      if (selectedStock) setSelectedStock('');
      return;
    }
    if (!selectedStock || !watchlistItems.some(item => item.symbol === selectedStock)) {
      setSelectedStock(watchlistItems[0].symbol);
    }
  }, [initialized, selectedStock, watchlistItems]);

  const { setChartContainer } = useChart({ selectedStock, refreshKey });

  const analysis = useMemo(
    () => (selectedStock ? indicatorService.analyzeStock(selectedStock) : null),
    [refreshKey, selectedStock],
  );
  const selectedMeta = useMemo(
    () => (selectedStock ? stockService.getSymbolMeta(selectedStock) : null),
    [refreshKey, selectedStock],
  );
  const selectedItem = useMemo(
    () => watchlistItems.find(item => item.symbol === selectedStock) ?? null,
    [selectedStock, watchlistItems],
  );
  const activeStockRow = useMemo(
    () => stocks.find(row => row.stock.symbol === selectedStock) ?? null,
    [selectedStock, stocks],
  );
  const latestPromotion = promotions[0] ?? null;
  const latestFill = paperFills[0] ?? null;
  const selectedAlerts = useMemo(
    () => alerts
      .filter(item => item.symbol === selectedStock)
      .sort((left, right) => right.timestamp - left.timestamp),
    [alerts, selectedStock],
  );
  const latestAlert = selectedAlerts[0] ?? null;
  const selectedDecision = latestAlert?.analysis?.alert_decision ?? latestAlert?.analysis?.expert_signals?.alert_decision;
  const topFactorFeatures = useMemo(
    () => Object.entries(factorSnapshot?.features ?? {})
      .sort((left, right) => Math.abs(Number(right[1] ?? 0)) - Math.abs(Number(left[1] ?? 0)))
      .slice(0, 4),
    [factorSnapshot],
  );
  const integrationProjects = integrationStatus?.projects ?? [];
  const integrationHealthyCount = integrationProjects.filter(project => project.status === 'healthy').length;

  const heroNarrative = useMemo(() => {
    if (!analysis) return '先从观察清单选择一个标的，指挥台会同步拉起图表、信号和执行侧信息。';
    if (analysis.buySignal.signal) {
      return '多头证据更集中，当前应该优先确认是否具备直接发布条件，再决定 paper execution 与后续复核。';
    }
    if (analysis.sellSignal.signal) {
      return '空头压力更强，当前应先看风险控制、减仓节奏和是否需要 TradingAgents 追加研判。';
    }
    return '当前处于等待窗口，适合先看趋势、预测和离线因子，不急于进入强动作链路。';
  }, [analysis]);

  const handleRemoveWithSelect = async (symbol: string, event: React.MouseEvent) => {
    event.stopPropagation();
    await handleRemove(symbol);
    const nextWatchlist = stockService.getWatchlist();
    if (selectedStock === symbol) {
      setSelectedStock(nextWatchlist[0]?.symbol ?? '');
    }
  };

  if (!initialized) {
    return (
      <ConfigProvider locale={antdLocale} theme={getSurfaceAntdTheme('desktop')}>
        <AntApp>
          <div className="signal-atlas-loading">
            <Spin size="large" />
            <div className="signal-atlas-loading__copy">正在载入新的平台指挥台…</div>
          </div>
        </AntApp>
      </ConfigProvider>
    );
  }

  return (
    <ConfigProvider locale={antdLocale} theme={getSurfaceAntdTheme('desktop')}>
      <AntApp>
        <Layout className="signal-atlas-app">
          <header className="signal-atlas-topbar">
            <div className="signal-atlas-topbar__brand">
              <div className="signal-atlas-topbar__mark">SS</div>
              <div>
                <div className="signal-atlas-topbar__eyebrow">Six Stock Command Center</div>
                <h1 className="signal-atlas-topbar__title">统一信号指挥台</h1>
              </div>
            </div>

            <div className="signal-atlas-topbar__summary">
              <div className="signal-atlas-chipstat">
                <span className="signal-atlas-chipstat__label">当前时间</span>
                <strong>{formatClock(currentTime)}</strong>
              </div>
              <div className="signal-atlas-chipstat">
                <span className="signal-atlas-chipstat__label">未读预警</span>
                <strong>{unreadCount}</strong>
              </div>
              <div className="signal-atlas-chipstat">
                <span className="signal-atlas-chipstat__label">项目联动</span>
                <strong>{integrationStatus ? `${integrationHealthyCount}/${integrationProjects.length}` : '--'}</strong>
              </div>
            </div>

            <div className="signal-atlas-topbar__actions">
              <Button icon={<ReloadOutlined />} onClick={() => updateUI()}>
                刷新
              </Button>
              <Button icon={<BellOutlined />} onClick={() => setAlertVisible(true)}>
                预警
              </Button>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                disabled={!allowWatchlistEditing}
                onClick={() => {
                  if (allowWatchlistEditing) setSearchVisible(true);
                }}
              >
                新增标的
              </Button>
            </div>
          </header>

          <div className="signal-atlas-workbench">
            <aside className="signal-atlas-sidebar">
              <section className="signal-atlas-card signal-atlas-card--sidebar">
                <div className="signal-atlas-sectionhead">
                  <div>
                    <div className="signal-atlas-sectionhead__eyebrow">观察池</div>
                    <h2 className="signal-atlas-sectionhead__title">标的切换</h2>
                  </div>
                  <Tag color="processing" style={{ margin: 0 }}>
                    {watchlistItems.length} 个
                  </Tag>
                </div>
                <Paragraph className="signal-atlas-copy">
                  {subscriberUniverseActive
                    ? '当前桌面使用订阅端同步的股票池；请在订阅端维护 watchlist 与持仓。'
                    : '这里保持最常用的观察清单，点击即可切换主视图。'}
                </Paragraph>
                <div className="signal-atlas-watchlist">
                  {watchlistItems.length === 0 ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂时还没有观察标的" />
                  ) : (
                    watchlistItems.map(item => {
                      const stockRow = stocks.find(row => row.stock.symbol === item.symbol);
                      const changePercent = stockRow?.stock.changePercent ?? 0;
                      const isActive = item.symbol === selectedStock;
                      return (
                        <div
                          key={item.symbol}
                          className={`signal-atlas-watchlist__row${isActive ? ' is-active' : ''}`}
                        >
                          <button
                            type="button"
                            className="signal-atlas-watchlist__select"
                            onClick={() => setSelectedStock(item.symbol)}
                          >
                            <div className="signal-atlas-watchlist__main">
                              <strong>{item.symbol}</strong>
                              <span>{item.name || getDesktopAssetTypeLabel(item.assetType)}</span>
                            </div>
                            <div className={`signal-atlas-watchlist__change ${changePercent >= 0 ? 'is-up' : 'is-down'}`}>
                              {changePercent >= 0 ? '+' : ''}
                              {changePercent.toFixed(2)}%
                            </div>
                          </button>
                          {allowWatchlistEditing ? (
                            <button
                              type="button"
                              className="signal-atlas-watchlist__remove"
                              aria-label={`移除 ${item.symbol}`}
                              onClick={(event) => void handleRemoveWithSelect(item.symbol, event)}
                            >
                              <CloseOutlined />
                            </button>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            </aside>

            <main className="signal-atlas-main">
              {!selectedStock || !analysis ? (
                <section className="signal-atlas-card signal-atlas-card--empty">
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="先选择一个标的，再查看新的平台主画布。" />
                  {allowWatchlistEditing ? (
                    <Button type="primary" icon={<PlusOutlined />} onClick={() => setSearchVisible(true)}>
                      新增第一个标的
                    </Button>
                  ) : null}
                </section>
              ) : (
                <>
                  <section className="signal-atlas-card signal-atlas-card--hero">
                    <div className="signal-atlas-hero__main">
                      <div className="signal-atlas-sectionhead__eyebrow">主信号画布</div>
                      <div className="signal-atlas-hero__headline">
                        <div>
                          <h2 className="signal-atlas-hero__symbol">{selectedStock}</h2>
                          <Paragraph className="signal-atlas-copy signal-atlas-copy--hero">{heroNarrative}</Paragraph>
                        </div>
                        <div className="signal-atlas-hero__price">
                          <strong>${fmtPrice(analysis.price)}</strong>
                          <span className={activeStockRow && activeStockRow.stock.changePercent >= 0 ? 'is-up' : 'is-down'}>
                            {(activeStockRow?.stock.changePercent ?? 0) >= 0 ? '+' : ''}
                            {(activeStockRow?.stock.changePercent ?? 0).toFixed(2)}%
                          </span>
                        </div>
                      </div>

                      <div className="signal-atlas-tagrow">
                        {selectedItem ? (
                          <Tag color={assetTypeColor(selectedItem.assetType)} style={{ margin: 0 }}>
                            {getDesktopAssetTypeLabel(selectedItem.assetType)}
                          </Tag>
                        ) : null}
                        {selectedMeta ? (
                          <Tag
                            color={selectedMeta.source === 'real'
                              ? 'success'
                              : selectedMeta.source === 'database'
                                ? 'warning'
                                : 'default'}
                            style={{ margin: 0 }}
                          >
                            {SOURCE_CONFIG[selectedMeta.source].dot} {SOURCE_CONFIG[selectedMeta.source].label}
                          </Tag>
                        ) : null}
                        {selectedDecision?.decision_level ? (
                          <Tag color="processing" style={{ margin: 0 }}>
                            {selectedDecision.decision_level}
                          </Tag>
                        ) : null}
                        <Tag color={analysis.buySignal.signal ? 'green' : analysis.sellSignal.signal ? 'volcano' : 'blue'} style={{ margin: 0 }}>
                          {analysis.buySignal.signal ? '偏多' : analysis.sellSignal.signal ? '偏空' : '观察中'}
                        </Tag>
                      </div>
                    </div>

                    <div className="signal-atlas-hero__metrics">
                      <article className="signal-atlas-metric">
                        <span>Buy Score</span>
                        <strong>{analysis.buySignal.score}</strong>
                        <small>{analysis.buySignal.reasons[0] ?? '暂无强多头触发'}</small>
                      </article>
                      <article className="signal-atlas-metric">
                        <span>Sell Score</span>
                        <strong>{analysis.sellSignal.score}</strong>
                        <small>{analysis.sellSignal.reasons[0] ?? '暂无强空头触发'}</small>
                      </article>
                      <article className="signal-atlas-metric">
                        <span>预测概率</span>
                        <strong>{Math.round(analysis.prediction.probability * 100)}%</strong>
                        <small>{analysis.prediction.recommendation}</small>
                      </article>
                      <article className="signal-atlas-metric">
                        <span>Meta Gate</span>
                        <strong>{selectedDecision?.decision_level ?? '--'}</strong>
                        <small>
                          {selectedDecision?.publish_allowed
                            ? '满足发布条件'
                            : selectedDecision?.persist_allowed
                              ? '仅记录，不直接发布'
                              : '等待更多证据'}
                        </small>
                      </article>
                    </div>
                  </section>

                  <div className="signal-atlas-grid">
                    <section className="signal-atlas-card signal-atlas-card--chart">
                      <div className="signal-atlas-sectionhead">
                        <div>
                          <div className="signal-atlas-sectionhead__eyebrow">价格与结构</div>
                          <h3 className="signal-atlas-sectionhead__title">主图表</h3>
                        </div>
                        <div className="signal-atlas-tagrow">
                          <Tag style={{ margin: 0 }}>RSI {analysis.indicators.rsi14.toFixed(1)}</Tag>
                          <Tag style={{ margin: 0 }}>ADX {analysis.indicators.adx.toFixed(1)}</Tag>
                          <Tag style={{ margin: 0 }}>
                            EMA9 {analysis.indicators.ema9 >= analysis.indicators.ema21 ? '>' : '<'} EMA21
                          </Tag>
                        </div>
                      </div>
                      <div className="signal-atlas-chart" ref={setChartContainer} />
                    </section>

                    <section className="signal-atlas-card">
                      <div className="signal-atlas-sectionhead">
                        <div>
                          <div className="signal-atlas-sectionhead__eyebrow">信号解释</div>
                          <h3 className="signal-atlas-sectionhead__title">当前证据层</h3>
                        </div>
                      </div>
                      <div className="signal-atlas-evidence">
                        <article className="signal-atlas-evidence__column">
                          <h4>多头</h4>
                          <div className="signal-atlas-evidence__score is-up">{analysis.buySignal.score}</div>
                          <ul className="signal-atlas-list">
                            {(analysis.buySignal.reasons.length > 0 ? analysis.buySignal.reasons : ['当前没有强多头原因']).slice(0, 4).map(reason => (
                              <li key={`buy-${reason}`}>{reason}</li>
                            ))}
                          </ul>
                        </article>
                        <article className="signal-atlas-evidence__column">
                          <h4>空头</h4>
                          <div className="signal-atlas-evidence__score is-down">{analysis.sellSignal.score}</div>
                          <ul className="signal-atlas-list">
                            {(analysis.sellSignal.reasons.length > 0 ? analysis.sellSignal.reasons : ['当前没有强空头原因']).slice(0, 4).map(reason => (
                              <li key={`sell-${reason}`}>{reason}</li>
                            ))}
                          </ul>
                        </article>
                        <article className="signal-atlas-evidence__column">
                          <h4>预测</h4>
                          <div className="signal-atlas-evidence__score">
                            {analysis.prediction.type === 'neutral' ? '中性' : analysis.prediction.type}
                          </div>
                          <ul className="signal-atlas-list">
                            {(analysis.prediction.signals.length > 0 ? analysis.prediction.signals : [analysis.prediction.recommendation]).slice(0, 4).map(reason => (
                              <li key={`pred-${reason}`}>{reason}</li>
                            ))}
                          </ul>
                        </article>
                      </div>
                    </section>

                    <section className="signal-atlas-card">
                      <div className="signal-atlas-sectionhead">
                        <div>
                          <div className="signal-atlas-sectionhead__eyebrow">离线与执行</div>
                          <h3 className="signal-atlas-sectionhead__title">研究侧快照</h3>
                        </div>
                        {opsLoading ? <Spin size="small" /> : null}
                      </div>

                      <div className="signal-atlas-stack">
                        <article className="signal-atlas-subcard">
                          <div className="signal-atlas-subcard__label">Factor Snapshot</div>
                          <strong>{typeof factorSnapshot?.score === 'number' ? factorSnapshot.score.toFixed(2) : '--'}</strong>
                          <div className="signal-atlas-subcard__note">
                            {factorSnapshot ? `${factorSnapshot.source} · ${factorSnapshot.as_of_date ?? 'latest'}` : '当前标的没有离线因子快照'}
                          </div>
                          {topFactorFeatures.length > 0 ? (
                            <div className="signal-atlas-minirows">
                              {topFactorFeatures.map(([key, value]) => (
                                <span key={key}>
                                  {key}: {Number(value).toFixed(2)}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </article>

                        <article className="signal-atlas-subcard">
                          <div className="signal-atlas-subcard__label">Paper Execution</div>
                          <strong>{paperAccount ? paperAccount.mode.toUpperCase() : 'IDLE'}</strong>
                          <div className="signal-atlas-subcard__note">
                            {paperAccount
                              ? `资金 ${paperAccount.cash.toFixed(2)} / 权益 ${paperAccount.equity.toFixed(2)}`
                              : '还没有 paper account 数据'}
                          </div>
                          {latestFill ? (
                            <div className="signal-atlas-minirows">
                              <span>{latestFill.symbol}</span>
                              <span>{latestFill.side.toUpperCase()} @ {latestFill.price.toFixed(2)}</span>
                              <span>{formatDateTime(latestFill.occurred_at)}</span>
                            </div>
                          ) : null}
                        </article>

                        <article className="signal-atlas-subcard">
                          <div className="signal-atlas-subcard__label">Promotion Gate</div>
                          <strong>{latestPromotion?.strategy_name ?? 'WAIT'}</strong>
                          <div className="signal-atlas-subcard__note">
                            {latestPromotion
                              ? `${latestPromotion.timeframe} · Rank #${latestPromotion.rank ?? '--'}`
                              : '当前没有已晋升策略'}
                          </div>
                          {latestPromotion?.evidence?.thesis ? (
                            <div className="signal-atlas-subcard__note">{latestPromotion.evidence.thesis}</div>
                          ) : null}
                        </article>
                      </div>
                    </section>

                    <section className="signal-atlas-card">
                      <div className="signal-atlas-sectionhead">
                        <div>
                          <div className="signal-atlas-sectionhead__eyebrow">预警轨道</div>
                          <h3 className="signal-atlas-sectionhead__title">当前标的最近记录</h3>
                        </div>
                        <Button size="small" onClick={() => setAlertVisible(true)}>
                          查看全部
                        </Button>
                      </div>
                      {selectedAlerts.length === 0 ? (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前标的还没有预警记录" />
                      ) : (
                        <div className="signal-atlas-stack">
                          {selectedAlerts.slice(0, 4).map(item => (
                            <article key={item.id} className="signal-atlas-timeline">
                              <div className="signal-atlas-timeline__head">
                                <strong>{item.type.toUpperCase()}</strong>
                                <Tag color={item.level === 'L1' || item.level === 'L2' ? 'green' : item.level === 'L4' ? 'gold' : 'default'} style={{ margin: 0 }}>
                                  {item.level}
                                </Tag>
                              </div>
                              <div className="signal-atlas-timeline__note">{item.message}</div>
                              <div className="signal-atlas-timeline__meta">
                                <span>{formatDateTime(new Date(item.timestamp).toISOString())}</span>
                                <span>Score {item.score}</span>
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                </>
              )}
            </main>

            <aside className="signal-atlas-rail">
              <section className="signal-atlas-card">
                <div className="signal-atlas-sectionhead">
                  <div>
                    <div className="signal-atlas-sectionhead__eyebrow">项目健康度</div>
                    <h3 className="signal-atlas-sectionhead__title">七项目联动</h3>
                  </div>
                </div>
                {integrationProjects.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂时拿不到联动状态" />
                ) : (
                  <div className="signal-atlas-stack">
                    {integrationProjects.map(project => (
                      <article key={project.key} className="signal-atlas-statusrow">
                        <div>
                          <strong>{project.label}</strong>
                          <div className="signal-atlas-statusrow__note">{project.detail}</div>
                        </div>
                        <Tag color={getStatusTone(project.status)} style={{ margin: 0 }}>
                          {project.status}
                        </Tag>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <section className="signal-atlas-card">
                <div className="signal-atlas-sectionhead">
                  <div>
                    <div className="signal-atlas-sectionhead__eyebrow">持仓与成交</div>
                    <h3 className="signal-atlas-sectionhead__title">执行侧摘要</h3>
                  </div>
                </div>
                {paperAccount ? (
                  <div className="signal-atlas-stack">
                    <article className="signal-atlas-subcard">
                      <div className="signal-atlas-subcard__label">仓位</div>
                      <strong>{paperAccount.positions.length} 个</strong>
                      <div className="signal-atlas-subcard__note">
                        权益 {paperAccount.equity.toFixed(2)} · 成交 {paperAccount.fills_count}
                      </div>
                    </article>
                    {paperAccount.positions.slice(0, 4).map(position => (
                      <article key={position.symbol} className="signal-atlas-statusrow">
                        <div>
                          <strong>{position.symbol}</strong>
                          <div className="signal-atlas-statusrow__note">
                            {position.quantity} 股 · 市值 {position.market_value.toFixed(2)}
                          </div>
                        </div>
                        <span className="signal-atlas-statusrow__value">{position.last_price.toFixed(2)}</span>
                      </article>
                    ))}
                  </div>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前没有 paper execution 账户" />
                )}
              </section>
            </aside>
          </div>

          {alertVisible ? (
            <AlertPanel alerts={alerts} unreadCount={unreadCount} onClose={() => setAlertVisible(false)} />
          ) : null}

          <SearchModal
            visible={searchVisible}
            watchlist={watchlistItems.map(item => item.symbol)}
            onClose={() => setSearchVisible(false)}
            onAdd={async (item) => {
              await handleAdd(item);
              setSelectedStock(item.symbol);
              setSearchVisible(false);
            }}
          />
        </Layout>
      </AntApp>
    </ConfigProvider>
  );
};

export default App;
