import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, Input, Select, Switch, Table, Tag, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ArrowLeftOutlined,
  MailOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  AdminEmptyState,
  AdminFilterBar,
  AdminInspectorDrawer,
  AdminLoadingState,
  AdminMetricGrid,
  AdminPanelSection,
} from '../components/AdminContent';
import type { AdminMetricItem } from '../components/AdminContent';
import { AdminPageFrame } from '../components/AdminPageFrame';
import { useApi, useAuth } from '../../../hooks/useAuth';
import { appRoute } from '../../../routes';

// 這個頁面的版面演進可回溯到 scripts/frontend-fix-history/fix-page.cjs 與 fix-page2.cjs。

const ADMIN_API_BASE = '/admin-api';

interface AdminUserRow {
  id: string;
  email: string;
  name: string | null;
  plan: 'free' | 'pro' | 'max';
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
  watchlist_count: string;
  portfolio_count: string;
  sent_email_count: string;
  pending_email_count: string;
  last_email_sent_at: string | null;
}

interface AdminUserDetail {
  user: {
    id: string;
    email: string;
    name: string | null;
    plan: 'free' | 'pro' | 'max';
    is_active: boolean;
    locale: string;
    timezone: string;
    created_at: string;
    last_login_at: string | null;
  };
  account: {
    total_capital: string;
    currency: string;
  };
  watchlist: Array<{
    id: string;
    symbol: string;
    notify: boolean;
    min_score: number;
    created_at: string;
  }>;
  portfolio: Array<{
    id: string;
    symbol: string;
    shares: string;
    avg_cost: string;
    total_capital: string;
    target_profit: string;
    stop_loss: string;
    notify: boolean;
    updated_at: string;
  }>;
  emails: Array<{
    id: string;
    subject: string;
    email: string;
    status: string;
    priority: number;
    created_at: string;
    sent_at: string | null;
  }>;
}

interface SignalStatsOverview {
  signal_count: number;
  success_count: number;
  success_rate: number;
  avg_return: number;
  avg_score: number;
}

interface SignalBreakdownRow {
  strategy_id?: string;
  symbol?: string;
  market_regime?: string;
  confidence_bucket?: string;
  signal_count: number;
  success_rate: number;
  avg_return: number;
}

interface SignalStatsSummaryResponse {
  overview: SignalStatsOverview;
  strategyBreakdown: SignalBreakdownRow[];
  symbolBreakdown: SignalBreakdownRow[];
  regimeBreakdown: SignalBreakdownRow[];
  confidenceBreakdown: SignalBreakdownRow[];
  signalTypeBreakdown: SignalBreakdownRow[];
}

interface SignalStatsRow {
  id: string;
  strategy_id: string;
  signal_type: 'buy' | 'sell' | 'top' | 'bottom';
  symbol: string;
  trigger_ts: string;
  trigger_price: number;
  signal_score: number | null;
  confidence_bucket: 'high' | 'medium' | 'low';
  horizon_days: number;
  future_return_pct: number | null;
  max_upside_pct: number | null;
  max_downside_pct: number | null;
  is_success: boolean | null;
  market_regime: string | null;
  extra: Record<string, unknown> | null;
}

interface SignalStatsListResponse {
  total: number;
  page: number;
  pageSize: number;
  items: SignalStatsRow[];
}

interface StrategyHealthWindow {
  strategy_id: string;
  signal_count: number;
  success_rate: number;
  avg_return: number;
  avg_score: number;
}

interface StrategyHealthDegradationRow {
  strategy_id: string;
  symbol: string;
  recent_count: number;
  base_count: number;
  recent_success_rate: number;
  base_success_rate: number;
  recent_avg_return: number;
  base_avg_return: number;
  success_rate_delta: number;
  avg_return_delta: number;
  status: 'degraded' | 'improving' | 'stable';
}

interface StrategyHealthSymbolTrend {
  symbol: string;
  windows: Partial<Record<30 | 90 | 180 | 365, StrategyHealthWindow>>;
}

interface StrategyHealthRollingRow {
  strategy_id: string;
  window_days: number;
  signal_count: number;
  success_rate: number;
  avg_return: number;
  avg_score: number;
}

interface StrategyHealthResponse {
  windows: number[];
  degradation: StrategyHealthDegradationRow[];
  symbolTrends: StrategyHealthSymbolTrend[];
  rollingComparisons: StrategyHealthRollingRow[];
}

interface LiveDecisionCandidate {
  strategyId: string;
  strategyName: string;
  rank: number | null;
  rankingScore: number;
  combinedScore: number;
  regimeBias: number;
  confidenceBucket: 'high' | 'medium' | 'low';
  degradationPenalty: number;
  evidence: {
    confidenceBucket: 'high' | 'medium' | 'low';
    recentSymbolCount: number;
    recentSymbolSuccessRate: number;
    recentSymbolAvgReturn: number;
    baseSymbolCount: number;
    baseSymbolSuccessRate: number;
    recentGlobalCount: number;
    recentGlobalSuccessRate: number;
    recentGlobalAvgReturn: number;
  };
}

interface LiveDecisionResponse {
  symbol: string;
  latestPrice: number | null;
  marketRegime: {
    regime: string;
    reasons: string[];
  };
  selection: {
    strategyId: string;
    strategyName: string;
    source: 'ranking' | 'fallback';
    rank: number | null;
    score: number | null;
    winRate: number | null;
    totalReturnPct: number | null;
    tradeCount: number | null;
    computedAt: string | null;
    combinedScore: number;
    regime: string;
    confidenceBucket: 'high' | 'medium' | 'low';
    degradationPenalty: number;
  };
  alertDecision: {
    buyAllowed: boolean;
    suppressedReasons: string[];
    combinedScore: number;
    rankingScore: number;
    signalEvidenceScore: number;
    degradationPenalty: number;
    regimeBias: number;
    currentSignalScore: number;
  };
  candidates: LiveDecisionCandidate[];
  result: {
    pluginId: string;
    buySignal: { signal: boolean; score: number; reasons: string[] };
    sellSignal: { signal: boolean; score: number; reasons: string[] };
    prediction: { type: string; probability: number; recommendation: string };
  };
}

type MemberWorkspaceSection = 'profile' | 'watchlist' | 'portfolio' | 'emails';
type AdminConsoleView = 'overview' | 'members' | 'signals' | 'health';

const PLAN_LIMITS: Record<'free' | 'pro' | 'max', { watchlist: number; portfolio: number }> = {
  free: { watchlist: 5, portfolio: 3 },
  pro: { watchlist: 10, portfolio: 6 },
  max: { watchlist: 20, portfolio: 12 },
};

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '暂无记录';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '暂无记录';
  return date.toLocaleString('zh-CN');
}

function resolveConsoleView(hash: string): AdminConsoleView {
  switch (hash) {
    case '#user-detail':
      return 'members';
    case '#signal-filters':
    case '#signal-analysis':
      return 'signals';
    case '#strategy-health':
      return 'health';
    case '#users-overview':
    default:
      return 'overview';
  }
}

const CONSOLE_VIEW_HASH: Record<AdminConsoleView, string> = {
  overview: '#users-overview',
  members: '#user-detail',
  signals: '#signal-filters',
  health: '#strategy-health',
};

function formatCount(value: number | string | null | undefined): string {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return '0';
  return new Intl.NumberFormat('zh-CN').format(number);
}

function formatAmount(value: number | string | null | undefined): string {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return '0';
  return new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(number);
}

function formatPercent(value: number | null | undefined, digits = 1): string {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return '-';
  return `${(number * 100).toFixed(digits)}%`;
}

function formatSignedPercent(value: number | null | undefined, digits = 1): string {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return '-';
  const sign = number > 0 ? '+' : '';
  return `${sign}${(number * 100).toFixed(digits)}%`;
}

function numericTrendClassName(value: number | null | undefined): string {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number === 0) return 'admin-table-value';
  return number > 0
    ? 'admin-table-value admin-table-value--positive'
    : 'admin-table-value admin-table-value--negative';
}

function percentageCellClassName(value: number | null | undefined): string {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number === 0) return 'admin-table-value';
  return number > 0
    ? 'admin-table-value admin-table-value--positive'
    : 'admin-table-value admin-table-value--negative';
}

export default function AdminPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const apiFetch = useApi();

  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [memberWorkspaceSection, setMemberWorkspaceSection] = useState<MemberWorkspaceSection>('profile');
  const [memberInspectorOpen, setMemberInspectorOpen] = useState(false);
  const [activeConsoleView, setActiveConsoleView] = useState<AdminConsoleView>(() => resolveConsoleView(location.hash));

  const [signalLoading, setSignalLoading] = useState(true);
  const [signalSummary, setSignalSummary] = useState<SignalStatsSummaryResponse | null>(null);
  const [signalRows, setSignalRows] = useState<SignalStatsRow[]>([]);
  const [signalTotal, setSignalTotal] = useState(0);
  const [signalPage, setSignalPage] = useState(1);
  const [signalPageSize, setSignalPageSize] = useState(20);
  const [healthLoading, setHealthLoading] = useState(true);
  const [strategyHealth, setStrategyHealth] = useState<StrategyHealthResponse | null>(null);
  const [decisionLoading, setDecisionLoading] = useState(false);
  const [liveDecision, setLiveDecision] = useState<LiveDecisionResponse | null>(null);
  const [decisionSymbol, setDecisionSymbol] = useState('');
  const [signalFilters, setSignalFilters] = useState({
    symbol: '',
    strategyId: '',
    signalType: '',
    regime: '',
    confidenceBucket: '',
    days: 365,
  });

  const selectedUser = useMemo(
    () => users.find(item => item.id === selectedId) ?? null,
    [users, selectedId],
  );

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }
    void loadUsers();
    void loadSignals(1, signalPageSize, signalFilters);
    void loadStrategyHealth(signalFilters);
  }, [user, navigate]);

  useEffect(() => {
    setMemberWorkspaceSection('profile');
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId);
  }, [selectedId]);

  useEffect(() => {
    setActiveConsoleView(resolveConsoleView(location.hash));
  }, [location.hash]);

  const buildSignalQuery = (
    page: number,
    pageSize: number,
    filters = signalFilters,
  ) => {
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      days: String(filters.days),
    });
    if (filters.symbol.trim()) params.set('symbol', filters.symbol.trim().toUpperCase());
    if (filters.strategyId.trim()) params.set('strategyId', filters.strategyId.trim());
    if (filters.signalType) params.set('signalType', filters.signalType);
    if (filters.regime) params.set('regime', filters.regime);
    if (filters.confidenceBucket) params.set('confidenceBucket', filters.confidenceBucket);
    return params.toString();
  };

  const loadUsers = async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ users: AdminUserRow[] }>(`${ADMIN_API_BASE}/users`);
      setUsers(data.users);
      if (!selectedId && data.users.length > 0) {
        setSelectedId(data.users[0].id);
      }
    } catch (err: any) {
      message.error(err.message || '加载会员失败');
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (id: string) => {
    setDetailLoading(true);
    try {
      const data = await apiFetch<AdminUserDetail>(`${ADMIN_API_BASE}/users/${id}`);
      setDetail(data);
    } catch (err: any) {
      message.error(err.message || '加载会员详情失败');
    } finally {
      setDetailLoading(false);
    }
  };

  const focusMember = (id: string, options?: { openInspector?: boolean }) => {
    setSelectedId(id);
    if (options?.openInspector) {
      setMemberInspectorOpen(true);
    }
  };

  const closeMemberInspector = () => {
    setMemberInspectorOpen(false);
  };

  const loadSignals = async (
    page = signalPage,
    pageSize = signalPageSize,
    filters = signalFilters,
  ) => {
    setSignalLoading(true);
    try {
      const query = buildSignalQuery(page, pageSize, filters);
      const [summary, list] = await Promise.all([
        apiFetch<SignalStatsSummaryResponse>(`${ADMIN_API_BASE}/signal-stats/summary?${query}`),
        apiFetch<SignalStatsListResponse>(`${ADMIN_API_BASE}/signal-stats?${query}`),
      ]);
      setSignalSummary(summary);
      setSignalRows(list.items);
      setSignalTotal(list.total);
      setSignalPage(list.page);
      setSignalPageSize(list.pageSize);
    } catch (err: any) {
      message.error(err.message || '加载信号效果失败');
      setSignalSummary(null);
      setSignalRows([]);
      setSignalTotal(0);
    } finally {
      setSignalLoading(false);
    }
  };

  const loadStrategyHealth = async (filters = signalFilters) => {
    setHealthLoading(true);
    try {
      const query = buildSignalQuery(1, signalPageSize, filters);
      const data = await apiFetch<StrategyHealthResponse>(`${ADMIN_API_BASE}/strategy-health?${query}`);
      setStrategyHealth(data);
    } catch (err: any) {
      message.error(err.message || '加载策略健康度失败');
      setStrategyHealth(null);
    } finally {
      setHealthLoading(false);
    }
  };

  const loadLiveDecision = async (rawSymbol?: string) => {
    const symbol = (rawSymbol ?? decisionSymbol ?? signalFilters.symbol).trim().toUpperCase();
    if (!symbol) {
      message.warning('请输入要审查的股票代码');
      return;
    }
    setDecisionLoading(true);
    try {
      const data = await apiFetch<LiveDecisionResponse>(`${ADMIN_API_BASE}/live-decision?symbol=${encodeURIComponent(symbol)}`);
      setDecisionSymbol(symbol);
      setLiveDecision(data);
    } catch (err: any) {
      message.error(err.message || '加载即时决策失败');
      setLiveDecision(null);
    } finally {
      setDecisionLoading(false);
    }
  };

  const updateUser = async (id: string, payload: { plan?: 'free' | 'pro' | 'max'; is_active?: boolean }) => {
    setUpdatingId(id);
    try {
      const data = await apiFetch<{ user: Pick<AdminUserRow, 'id' | 'plan' | 'is_active'> }>(
        `${ADMIN_API_BASE}/users/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        },
      );
      setUsers(prev => prev.map(item => (item.id === id ? { ...item, ...data.user } : item)));
      if (selectedId === id) {
        await loadDetail(id);
      }
      message.success('会员已更新');
    } catch (err: any) {
      message.error(err.message || '更新失败');
    } finally {
      setUpdatingId(null);
    }
  };

  const userColumns: ColumnsType<AdminUserRow> = [
    {
      title: '会员',
      dataIndex: 'email',
      key: 'email',
      render: (_, row) => (
        <div className="admin-table-cell-stack">
          <div className="admin-table-cell-title">{row.name || row.email}</div>
          <div className="admin-table-cell-subtitle">{row.email}</div>
        </div>
      ),
    },
    {
      title: '方案',
      dataIndex: 'plan',
      key: 'plan',
      render: plan => <Tag color={plan === 'free' ? 'default' : plan === 'pro' ? 'green' : 'gold'}>{plan.toUpperCase()}</Tag>,
    },
    {
      title: '关注 / 持仓',
      key: 'limits',
      render: (_, row) => `${row.watchlist_count}/${row.portfolio_count}`,
    },
    {
      title: '邮件',
      key: 'emails',
      render: (_, row) => `${row.sent_email_count} 已发 / ${row.pending_email_count} 待发`,
    },
  ];

  const signalColumns: ColumnsType<SignalStatsRow> = [
    {
      title: '时间 / 标的',
      key: 'symbol',
      render: (_, row) => (
        <div className="admin-table-cell-stack">
          <div className="admin-table-cell-title">{row.symbol}</div>
          <div className="admin-table-cell-subtitle">{formatDateTime(row.trigger_ts)}</div>
        </div>
      ),
    },
    {
      title: '策略',
      dataIndex: 'strategy_id',
      key: 'strategy_id',
      render: value => <Tag>{value}</Tag>,
    },
    {
      title: '信号',
      dataIndex: 'signal_type',
      key: 'signal_type',
      render: value => {
        const color = value === 'buy' ? 'green' : value === 'sell' ? 'red' : 'gold';
        return <Tag color={color}>{String(value).toUpperCase()}</Tag>;
      },
    },
    {
      title: '分数',
      key: 'score',
      render: (_, row) => (
        <div className="admin-table-cell-stack">
          <div>{row.signal_score ?? '-'}</div>
          <div className="admin-table-cell-subtitle">{row.confidence_bucket.toUpperCase()}</div>
        </div>
      ),
    },
    {
      title: '未来回报',
      key: 'future_return_pct',
      render: (_, row) => {
        if (row.future_return_pct === null) return '-';
        const pct = row.future_return_pct * 100;
        return <span className={percentageCellClassName(pct)}>{pct.toFixed(2)}%</span>;
      },
    },
    {
      title: '结果',
      key: 'is_success',
      render: (_, row) => {
        if (row.is_success === null) return <Tag>未知</Tag>;
        return <Tag color={row.is_success ? 'green' : 'red'}>{row.is_success ? '成功' : '失败'}</Tag>;
      },
    },
  ];

  const strategyColumns: ColumnsType<SignalBreakdownRow> = [
    {
      title: '策略',
      key: 'strategy_id',
      render: (_, row) => <strong>{row.strategy_id}</strong>,
    },
    {
      title: '信号数',
      dataIndex: 'signal_count',
      key: 'signal_count',
    },
    {
      title: '成功率',
      key: 'success_rate',
      render: (_, row) => formatPercent(row.success_rate, 1),
    },
    {
      title: '平均回报',
      key: 'avg_return',
      render: (_, row) => formatPercent(row.avg_return, 2),
    },
  ];

  const symbolColumns: ColumnsType<SignalBreakdownRow> = [
    {
      title: '标的',
      key: 'symbol',
      render: (_, row) => <strong>{row.symbol}</strong>,
    },
    {
      title: '信号数',
      dataIndex: 'signal_count',
      key: 'signal_count',
    },
    {
      title: '成功率',
      key: 'success_rate',
      render: (_, row) => formatPercent(row.success_rate, 1),
    },
    {
      title: '平均回报',
      key: 'avg_return',
      render: (_, row) => formatPercent(row.avg_return, 2),
    },
  ];

  const regimeColumns: ColumnsType<SignalBreakdownRow> = [
    {
      title: '市场状态',
      key: 'market_regime',
      render: (_, row) => <strong>{row.market_regime}</strong>,
    },
    {
      title: '信号数',
      dataIndex: 'signal_count',
      key: 'signal_count',
    },
    {
      title: '成功率',
      key: 'success_rate',
      render: (_, row) => formatPercent(row.success_rate, 1),
    },
    {
      title: '平均回报',
      key: 'avg_return',
      render: (_, row) => formatPercent(row.avg_return, 2),
    },
  ];

  const confidenceColumns: ColumnsType<SignalBreakdownRow> = [
    {
      title: '置信度',
      key: 'confidence_bucket',
      render: (_, row) => <Tag color={row.confidence_bucket === 'high' ? 'green' : row.confidence_bucket === 'medium' ? 'gold' : 'default'}>{String(row.confidence_bucket).toUpperCase()}</Tag>,
    },
    {
      title: '信号数',
      dataIndex: 'signal_count',
      key: 'signal_count',
    },
    {
      title: '成功率',
      key: 'success_rate',
      render: (_, row) => formatPercent(row.success_rate, 1),
    },
    {
      title: '平均回报',
      key: 'avg_return',
      render: (_, row) => formatPercent(row.avg_return, 2),
    },
  ];

  const signalTypeColumns: ColumnsType<SignalBreakdownRow> = [
    {
      title: '信号类型',
      key: 'signal_type',
      render: (_, row) => {
        const signalType = (row as { signal_type?: string }).signal_type ?? 'unknown';
        const color = signalType === 'buy' ? 'green' : signalType === 'sell' ? 'red' : 'gold';
        return <Tag color={color}>{signalType.toUpperCase()}</Tag>;
      },
    },
    {
      title: '信号数',
      dataIndex: 'signal_count',
      key: 'signal_count',
    },
    {
      title: '成功率',
      key: 'success_rate',
      render: (_, row) => formatPercent(row.success_rate, 1),
    },
    {
      title: '平均回报',
      key: 'avg_return',
      render: (_, row) => formatPercent(row.avg_return, 2),
    },
  ];

  const degradationColumns: ColumnsType<StrategyHealthDegradationRow> = [
    {
      title: '策略 / 标的',
      key: 'scope',
      render: (_, row) => (
        <div className="admin-table-cell-stack">
          <div className="admin-table-cell-title">{row.strategy_id}</div>
          <div className="admin-table-cell-subtitle">{row.symbol}</div>
        </div>
      ),
    },
    {
      title: '90 天 vs 365 天',
      key: 'success',
      render: (_, row) => (
        <div className="admin-table-cell-stack">
          <div className="admin-table-cell-title">{formatPercent(row.recent_success_rate, 1)} / {formatPercent(row.base_success_rate, 1)}</div>
          <div className={numericTrendClassName(row.success_rate_delta)}>
            {formatSignedPercent(row.success_rate_delta, 1)}
          </div>
        </div>
      ),
    },
    {
      title: '平均回报',
      key: 'avg_return',
      render: (_, row) => (
        <div className="admin-table-cell-stack">
          <div className="admin-table-cell-title">{formatPercent(row.recent_avg_return, 2)} / {formatPercent(row.base_avg_return, 2)}</div>
          <div className={numericTrendClassName(row.avg_return_delta)}>
            {formatSignedPercent(row.avg_return_delta, 2)}
          </div>
        </div>
      ),
    },
    {
      title: '样本',
      key: 'counts',
      render: (_, row) => `${row.recent_count}/${row.base_count}`,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: status => {
        const color = status === 'degraded' ? 'red' : status === 'improving' ? 'green' : 'default';
        const label = status === 'degraded' ? '退化' : status === 'improving' ? '改善' : '稳定';
        return <Tag color={color}>{label}</Tag>;
      },
    },
  ];

  const trendColumns: ColumnsType<StrategyHealthSymbolTrend> = [
    {
      title: '标的',
      dataIndex: 'symbol',
      key: 'symbol',
      render: value => <strong>{value}</strong>,
      fixed: 'left',
    },
    ...([30, 90, 180, 365] as const).map(windowDays => ({
      title: `${windowDays} 天最佳`,
      key: `window-${windowDays}`,
      render: (_: unknown, row: StrategyHealthSymbolTrend) => {
        const window = row.windows[windowDays];
        if (!window) return <span className="admin-table-placeholder">-</span>;
        return (
          <div className="admin-table-cell-stack">
            <div className="admin-table-cell-title">{window.strategy_id}</div>
            <div className="admin-table-cell-subtitle">
              {formatPercent(window.success_rate, 1)} · {formatPercent(window.avg_return, 2)} · {window.signal_count}
            </div>
          </div>
        );
      },
    })),
  ];

  const rollingColumns: ColumnsType<StrategyHealthRollingRow> = [
    {
      title: '策略',
      dataIndex: 'strategy_id',
      key: 'strategy_id',
      render: value => <Tag>{value}</Tag>,
    },
    {
      title: '窗口',
      dataIndex: 'window_days',
      key: 'window_days',
      render: value => `${value} 天`,
    },
    {
      title: '样本',
      dataIndex: 'signal_count',
      key: 'signal_count',
    },
    {
      title: '成功率',
      key: 'success_rate',
      render: (_, row) => formatPercent(row.success_rate, 1),
    },
    {
      title: '平均回报',
      key: 'avg_return',
      render: (_, row) => formatPercent(row.avg_return, 2),
    },
    {
      title: '平均分数',
      key: 'avg_score',
      render: (_, row) => row.avg_score.toFixed(1),
    },
  ];

  const activeUserCount = users.filter(item => item.is_active).length;
  const totalWatchlistCount = users.reduce((sum, item) => sum + Number(item.watchlist_count || 0), 0);
  const totalPortfolioCount = users.reduce((sum, item) => sum + Number(item.portfolio_count || 0), 0);
  const totalPendingEmailCount = users.reduce((sum, item) => sum + Number(item.pending_email_count || 0), 0);
  const totalSentEmailCount = users.reduce((sum, item) => sum + Number(item.sent_email_count || 0), 0);
  const degradedCount = strategyHealth?.degradation.filter(item => item.status === 'degraded').length ?? 0;
  const improvingCount = strategyHealth?.degradation.filter(item => item.status === 'improving').length ?? 0;

  const topStrategies = useMemo(
    () => [...(signalSummary?.strategyBreakdown ?? [])].sort((left, right) => right.signal_count - left.signal_count).slice(0, 4),
    [signalSummary],
  );

  const topSymbols = useMemo(
    () => [...(signalSummary?.symbolBreakdown ?? [])].sort((left, right) => right.signal_count - left.signal_count).slice(0, 4),
    [signalSummary],
  );

  const leadingDegradation = useMemo(() => {
    const degradation = [...(strategyHealth?.degradation ?? [])];
    if (degradation.length === 0) return null;

    const statusWeight: Record<StrategyHealthDegradationRow['status'], number> = {
      degraded: 0,
      improving: 1,
      stable: 2,
    };

    return degradation.sort((left, right) => {
      const statusDelta = statusWeight[left.status] - statusWeight[right.status];
      if (statusDelta !== 0) return statusDelta;
      return right.recent_count - left.recent_count;
    })[0] ?? null;
  }, [strategyHealth]);

  const maxStrategySignals = Math.max(...topStrategies.map(item => item.signal_count), 1);
  const maxSymbolSignals = Math.max(...topSymbols.map(item => item.signal_count), 1);
  const selectedMemberName = detail?.user.name || selectedUser?.name || selectedUser?.email || '尚未选取会员';
  const selectedMemberEmail = detail?.user.email || selectedUser?.email || '从下方表格选择会员以查看详情';
  const selectedMemberInitial = selectedMemberName.trim().charAt(0).toUpperCase() || 'U';
  const attentionMembers = useMemo(
    () => [...users]
      .sort((left, right) => {
        const pendingDelta = Number(right.pending_email_count) - Number(left.pending_email_count);
        if (pendingDelta !== 0) return pendingDelta;

        const pressureDelta =
          Number(right.watchlist_count) + Number(right.portfolio_count) -
          (Number(left.watchlist_count) + Number(left.portfolio_count));

        if (pressureDelta !== 0) return pressureDelta;
        return new Date(right.created_at).getTime() - new Date(left.created_at).getTime();
      })
      .slice(0, 5),
    [users],
  );

  const healthAlerts = useMemo(
    () => (strategyHealth?.degradation ?? []).slice(0, 4),
    [strategyHealth],
  );

  const selectedPlanLimits = selectedUser ? PLAN_LIMITS[selectedUser.plan] : null;
  const selectedWatchlistUsageCount = detail?.watchlist.length ?? Number(selectedUser?.watchlist_count ?? 0);
  const selectedPortfolioUsageCount = detail?.portfolio.length ?? Number(selectedUser?.portfolio_count ?? 0);
  const selectedPendingEmailCount = Number(selectedUser?.pending_email_count ?? 0);
  const selectedSentEmailCount = Number(selectedUser?.sent_email_count ?? 0);
  const selectedWatchlistUsage = selectedPlanLimits
    ? Math.min((selectedWatchlistUsageCount / selectedPlanLimits.watchlist) * 100, 100)
    : 0;
  const selectedPortfolioUsage = selectedPlanLimits
    ? Math.min((selectedPortfolioUsageCount / selectedPlanLimits.portfolio) * 100, 100)
    : 0;
  const currentFocusSummary = liveDecision
    ? `${liveDecision.selection.strategyId} · ${liveDecision.alertDecision.buyAllowed ? '买入放行' : '买入抑制'}`
    : leadingDegradation
      ? `${leadingDegradation.strategy_id} / ${leadingDegradation.symbol} · ${formatSignedPercent(leadingDegradation.success_rate_delta, 1)}`
      : '目前没有待关注的即时决策或健康警示';
  const leadAttentionMember = attentionMembers[0] ?? null;
  const leadHealthAlert = healthAlerts[0] ?? null;
  const leadStrategy = topStrategies[0] ?? null;
  const overviewFactItems = [
    {
      label: '方案',
      value: selectedUser ? selectedUser.plan.toUpperCase() : '未选取',
    },
    {
      label: '最近登入',
      value: formatDateTime(detail?.user.last_login_at ?? selectedUser?.last_login_at ?? null),
    },
    {
      label: '待发邮件',
      value: `${formatCount(selectedPendingEmailCount)} 封`,
    },
    {
      label: '账户资金',
      value: detail ? `${detail.account.currency} ${formatAmount(detail.account.total_capital)}` : '等待详情',
    },
    {
      label: '当前焦点',
      value: currentFocusSummary,
    },
    {
      label: '健康状态',
      value: healthLoading ? '健康度更新中' : degradedCount > 0 ? `${formatCount(degradedCount)} 组待查看` : '目前稳定',
    },
  ];
  const overviewActionItems = [
    {
      label: '下一位待办',
      value: leadAttentionMember ? leadAttentionMember.name || leadAttentionMember.email : '目前无待办会员',
      meta: leadAttentionMember ? `待发 ${formatCount(Number(leadAttentionMember.pending_email_count))} 封` : '队列已清空',
    },
    {
      label: '首要警示',
      value: leadHealthAlert ? `${leadHealthAlert.strategy_id} / ${leadHealthAlert.symbol}` : '目前无健康警示',
      meta: leadHealthAlert ? `落差 ${formatSignedPercent(leadHealthAlert.success_rate_delta, 1)}` : '状态稳定',
    },
    {
      label: '热门策略',
      value: leadStrategy?.strategy_id ?? '暂无策略热度',
      meta: leadStrategy ? `${formatCount(leadStrategy.signal_count)} 笔信号` : `近 ${signalFilters.days} 天无数据`,
    },
  ];
  const memberWorkspaceSections: Array<{
    key: MemberWorkspaceSection;
    label: string;
    note: string;
    badge: string;
  }> = [
    {
      key: 'profile',
      label: '会员档案',
      note: '账号、方案与额度设置',
      badge: selectedUser ? selectedUser.plan.toUpperCase() : '未选取',
    },
    {
      key: 'watchlist',
      label: '关注名单',
      note: '只处理追踪条件与提醒开关',
      badge: `${formatCount(selectedWatchlistUsageCount)} 笔`,
    },
    {
      key: 'portfolio',
      label: '持仓名单',
      note: '只看持股、成本与停利停损',
      badge: `${formatCount(selectedPortfolioUsageCount)} 笔`,
    },
    {
      key: 'emails',
      label: '邮件记录',
      note: '待发、已发与时间线独立查看',
      badge: `待发 ${formatCount(selectedPendingEmailCount)}`,
    },
  ];
  const activeMemberWorkspaceSection = memberWorkspaceSections.find(item => item.key === memberWorkspaceSection) ?? memberWorkspaceSections[0];
  const memberRailSummary = [
    {
      label: '资金',
      value: `${detail?.account.currency ?? '-'} ${formatAmount(detail?.account.total_capital ?? 0)}`,
    },
    {
      label: '最近登入',
      value: detail?.user.last_login_at ? formatDateTime(detail.user.last_login_at) : '尚未登入',
    },
    {
      label: '语系 / 时区',
      value: `${detail?.user.locale ?? '未设置'} / ${detail?.user.timezone ?? '未设置'}`,
    },
    {
      label: '最近发信',
      value: selectedUser?.last_email_sent_at ? formatDateTime(selectedUser.last_email_sent_at) : '暂无记录',
    },
  ];
  const memberProfileFacts = [
    {
      label: '账号状态',
      value: selectedUser?.is_active ? '启用中' : '已停用',
    },
    {
      label: '最近登入',
      value: detail?.user.last_login_at ? formatDateTime(detail.user.last_login_at) : '尚未登入',
    },
    {
      label: '建立时间',
      value: formatDateTime(detail?.user.created_at ?? null),
    },
    {
      label: '语系',
      value: detail?.user.locale || '未设置',
    },
    {
      label: '时区',
      value: detail?.user.timezone || '未设置',
    },
    {
      label: '最近发信',
      value: selectedUser?.last_email_sent_at ? formatDateTime(selectedUser.last_email_sent_at) : '暂无记录',
    },
  ];
  const memberLaunchpadFacts = [
    {
      label: '方案',
      value: selectedUser ? selectedUser.plan.toUpperCase() : '未选取',
    },
    {
      label: '账号状态',
      value: selectedUser ? (selectedUser.is_active ? '启用中' : '已停用') : '等待选择',
    },
    {
      label: '名单负载',
      value: `关注 ${formatCount(selectedWatchlistUsageCount)} · 持仓 ${formatCount(selectedPortfolioUsageCount)}`,
    },
    {
      label: '资金',
      value: detail ? `${detail.account.currency} ${formatAmount(detail.account.total_capital)}` : '同步详情中',
    },
  ];
  const memberLaunchpadActions = [
    {
      label: '默认工作线',
      action: 'profile' as MemberWorkspaceSection,
      tone: 'primary' as const,
      note: '账号与方案',
    },
    {
      label: '讯息工作线',
      action: 'emails' as MemberWorkspaceSection,
      tone: 'default' as const,
      note: `待发 ${formatCount(selectedPendingEmailCount)}`,
    },
  ];

  const frameMetricItems: AdminMetricItem[] = [
    {
      key: 'user-count',
      label: '会员总数',
      value: formatCount(users.length),
      note: `启用 ${formatCount(activeUserCount)} 位`,
      tone: 'info',
    },
    {
      key: 'queue-pressure',
      label: '待办压力',
      value: `${formatCount(totalPendingEmailCount)} 封`,
      note: `已发 ${formatCount(totalSentEmailCount)} 封`,
      tone: totalPendingEmailCount > 0 ? 'warning' : 'success',
    },
    {
      key: 'asset-lines',
      label: '名单负载',
      value: `关注 ${formatCount(totalWatchlistCount)} / 持仓 ${formatCount(totalPortfolioCount)}`,
      note: selectedUser ? `目前查看 ${selectedUser.plan.toUpperCase()} 方案` : '尚未选取会员',
      tone: 'default',
    },
    {
      key: 'health-alerts',
      label: '健康警示',
      value: formatCount(degradedCount),
      note: improvingCount > 0 ? `改善 ${formatCount(improvingCount)} 组` : '目前没有改善样本',
      tone: degradedCount > 0 ? 'danger' : 'success',
    },
  ];

  const healthMetricItems: AdminMetricItem[] = [
    {
      key: 'degraded-total',
      label: '退化组合',
      value: formatCount(degradedCount),
      note: leadingDegradation ? `${leadingDegradation.strategy_id} / ${leadingDegradation.symbol}` : '目前无明显退化',
      tone: degradedCount > 0 ? 'danger' : 'success',
    },
    {
      key: 'improving-total',
      label: '改善组合',
      value: formatCount(improvingCount),
      note: strategyHealth ? `窗口 ${strategyHealth.windows.join(' / ')} 天` : '等待健康度数据',
      tone: improvingCount > 0 ? 'info' : 'default',
    },
    {
      key: 'current-focus',
      label: '目前焦点',
      value: liveDecision ? liveDecision.symbol : leadingDegradation?.symbol ?? '尚未审查',
      note: currentFocusSummary,
      tone: liveDecision ? 'info' : 'default',
    },
    {
      key: 'buy-gate',
      label: '买入判定',
      value: liveDecision ? (liveDecision.alertDecision.buyAllowed ? '放行' : '抑制') : '未审查',
      note: liveDecision ? `候选 ${formatCount(liveDecision.candidates.length)} 个策略` : '输入股票代码后审查',
      tone: liveDecision ? (liveDecision.alertDecision.buyAllowed ? 'success' : 'warning') : 'default',
    },
  ];

  const signalOverviewItems: AdminMetricItem[] = [
    {
      key: 'signal-total',
      label: '信号总数',
      value: formatCount(signalSummary?.overview.signal_count ?? 0),
      note: `成功 ${formatCount(signalSummary?.overview.success_count ?? 0)} 笔`,
      tone: 'info',
    },
    {
      key: 'signal-success-rate',
      label: '成功率',
      value: formatPercent(signalSummary?.overview.success_rate ?? 0, 1),
      note: `近 ${signalFilters.days} 天统计`,
      tone: (signalSummary?.overview.success_rate ?? 0) >= 0.5 ? 'success' : 'warning',
    },
    {
      key: 'signal-return',
      label: '平均回报',
      value: formatPercent(signalSummary?.overview.avg_return ?? 0, 2),
      note: topSymbols[0] ? `热门 ${topSymbols[0].symbol ?? '标的'} ${formatCount(topSymbols[0].signal_count)} 笔` : '暂无热门标的',
      tone: (signalSummary?.overview.avg_return ?? 0) >= 0 ? 'success' : 'warning',
    },
    {
      key: 'signal-score',
      label: '平均分数',
      value: Number(signalSummary?.overview.avg_score ?? 0).toFixed(1),
      note: leadStrategy ? `焦点 ${leadStrategy.strategy_id}` : '暂无策略数据',
      tone: 'info',
    },
  ];
  const consoleViews: Array<{ key: AdminConsoleView; label: string; note: string }> = [
    { key: 'overview', label: '总览', note: '今日焦点与优先事项' },
    { key: 'members', label: '会员', note: '会员名单与右侧工作台' },
    { key: 'signals', label: '信号', note: '筛选、分布与逐笔样本' },
    { key: 'health', label: '健康', note: '退化、滚动比较与即时决策' },
  ];

  return (
    <>
      <AdminPageFrame
        eyebrow="会员与策略"
        title="运营控制台"
        subtitle="先把总览、会员工作线、策略健康与信号拆解收进同一套节奏，再沿着单一焦点往下处理。"
        secondaryNav={[
          { key: 'users-overview', label: '总览台', description: '焦点会员与策略温度', targetId: 'users-overview' },
          { key: 'user-detail', label: '会员工作台', description: '单一会员的四条工作线', targetId: 'user-detail' },
          { key: 'signal-filters', label: '查询条件', description: '统一条件刷新统计与健康度', targetId: 'signal-filters' },
          { key: 'strategy-health', label: '观测中心', description: '退化、决策与滚动比较', targetId: 'strategy-health' },
          { key: 'signal-analysis', label: '数据拆解', description: '分布与逐笔样本', targetId: 'signal-analysis' },
        ]}
        actions={(
          <>
            <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(appRoute('settings'))}>
              返回订阅端
            </Button>
            <Button
              type="primary"
              icon={<ReloadOutlined />}
              onClick={() => {
                void loadUsers();
                void loadSignals(1, signalPageSize, signalFilters);
                void loadStrategyHealth(signalFilters);
              }}
            >
              刷新
            </Button>
          </>
        )}
        metrics={(
          <AdminMetricGrid compact className="admin-kpi-row--hero" items={frameMetricItems} />
        )}
      >
      <div className="admin-section-stack">
        <div className="admin-console-switch" role="tablist" aria-label="管理控制台视图切换">
          {consoleViews.map(view => (
            <button
              key={view.key}
              type="button"
              role="tab"
              aria-selected={activeConsoleView === view.key}
              className={activeConsoleView === view.key ? 'admin-console-switch__button is-active' : 'admin-console-switch__button'}
              onClick={() => {
                setActiveConsoleView(view.key);
                navigate({ hash: CONSOLE_VIEW_HASH[view.key] }, { replace: true });
              }}
            >
              <span className="admin-console-switch__label">{view.label}</span>
              <span className="admin-console-switch__note">{view.note}</span>
            </button>
          ))}
        </div>

        {activeConsoleView === 'overview' ? (
          <div className="admin-layout admin-layout--stacked">
            <AdminPanelSection
              sectionId="users-overview"
              className="admin-panel-section--overview"
              bodyClassName="admin-panel-section__body--overview"
              title="总览台"
              note="先把需要动作的会员、策略温度与健康警示拆开，再决定接下来往哪一条工作线深入。"
            >
              {loading ? (
                <AdminLoadingState tip="加载用户清单中" />
              ) : (
                <div className="admin-workbench">
                  <div className="admin-overview-shell">
                  <section className="admin-overview-stage">
                    <div className="admin-overview-stage__header">
                      <div className="admin-overview-stage__copy">
                        <div className="admin-overview-stage__eyebrow">运营焦点</div>
                        <div className="admin-overview-stage__title">今日焦点</div>
                        <div className="admin-overview-stage__note">
                          先锁定一位会员与一条观测线，再往下切到会员工作台或观测中心，总览只保留一个主要视觉焦点。
                        </div>
                      </div>
                      <div className="admin-overview-stage__chips">
                        <span className="mobile-soft-tag">会员 {formatCount(users.length)}</span>
                        <span className="mobile-soft-tag">启用 {formatCount(activeUserCount)}</span>
                        <span className="mobile-soft-tag">信号 {formatCount(signalTotal)}</span>
                        <span className="mobile-soft-tag">警示 {formatCount(degradedCount)}</span>
                      </div>
                    </div>

                    <div className="admin-overview-stage__body">
                      <div className="admin-overview-primary">
                        <div className="admin-member-focus__identity">
                          <span className="admin-member-focus__avatar">{selectedMemberInitial}</span>
                          <div className="admin-member-focus__copy">
                            <div className="admin-member-focus__eyebrow">当前会员</div>
                            <div className="admin-member-focus__name">{selectedMemberName}</div>
                            <div className="admin-member-focus__meta">{selectedMemberEmail}</div>
                          </div>
                        </div>

                        <div className="admin-overview-facts">
                          {overviewFactItems.map(item => (
                            <div key={item.label} className="admin-overview-facts__item">
                              <span className="admin-overview-facts__label">{item.label}</span>
                              <strong className="admin-overview-facts__value">{item.value}</strong>
                            </div>
                          ))}
                        </div>

                        <div className="admin-overview-actions-wrap">
                          <div className="admin-overview-actions-wrap__title">下一步</div>
                          <div className="admin-overview-actions">
                            {overviewActionItems.map(item => (
                              <div key={item.label} className="admin-overview-actions__item">
                                <span className="admin-overview-actions__label">{item.label}</span>
                                <strong className="admin-overview-actions__value">{item.value}</strong>
                                <span className="admin-overview-actions__meta">{item.meta}</span>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="admin-capacity-list">
                          <div className="admin-capacity">
                            <div className="admin-capacity__meta">
                              <span className="admin-capacity__label">关注名单额度</span>
                              <span className="admin-capacity__value">
                                {formatCount(selectedWatchlistUsageCount)} / {selectedPlanLimits?.watchlist ?? '-'}
                              </span>
                            </div>
                            <div className="admin-capacity__track">
                              <span className="admin-capacity__fill" style={{ width: `${selectedWatchlistUsage}%` }} />
                            </div>
                          </div>

                          <div className="admin-capacity">
                            <div className="admin-capacity__meta">
                              <span className="admin-capacity__label">持仓名单额度</span>
                              <span className="admin-capacity__value">
                                {formatCount(selectedPortfolioUsageCount)} / {selectedPlanLimits?.portfolio ?? '-'}
                              </span>
                            </div>
                            <div className="admin-capacity__track">
                              <span className="admin-capacity__fill admin-capacity__fill--warning" style={{ width: `${selectedPortfolioUsage}%` }} />
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="admin-overview-pulse">
                        <div className="admin-overview-pulse__header">
                          <div>
                            <div className="admin-overview-pulse__title">观测摘要</div>
                            <div className="admin-overview-pulse__note">把策略热度与热门标的收进同一条观测带，不再拆成平行卡片。</div>
                          </div>
                          <span className="mobile-soft-tag">近 {signalFilters.days} 天</span>
                        </div>

                        <div className="admin-overview-pulse__sections">
                          <section className="admin-overview-pulse__section">
                            <div className="admin-overview-pulse__section-head">
                              <div className="admin-overview-pulse__section-title">策略温度</div>
                              <span className="mobile-soft-tag">{leadStrategy ? `焦点 ${leadStrategy.strategy_id}` : '等待数据'}</span>
                            </div>

                            {topStrategies.length === 0 ? (
                              <AdminEmptyState compact title="暂无策略热度" description="查询信号数据后，这里会显示最活跃策略。" />
                            ) : (
                              <div className="admin-stream-list">
                                {topStrategies.map(row => (
                                  <div key={row.strategy_id ?? 'unknown'} className="admin-stream-list__item">
                                    <div className="admin-stream-list__meta">
                                      <span className="admin-stream-list__label">{row.strategy_id ?? '未命名策略'}</span>
                                      <span className="admin-stream-list__value">{formatCount(row.signal_count)} · {formatPercent(row.success_rate, 1)}</span>
                                    </div>
                                    <div className="admin-stream-list__track">
                                      <span className="admin-stream-list__fill" style={{ width: `${(row.signal_count / maxStrategySignals) * 100}%` }} />
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </section>

                          <section className="admin-overview-pulse__section">
                            <div className="admin-overview-pulse__section-head">
                              <div className="admin-overview-pulse__section-title">热门标的</div>
                              <span className="mobile-soft-tag">成功率 {formatPercent(signalSummary?.overview.success_rate ?? 0, 1)}</span>
                            </div>

                            {topSymbols.length === 0 ? (
                              <AdminEmptyState compact title="暂无热门标的" description="设置筛选条件后，这里会显示近期最活跃的股票。" />
                            ) : (
                              <div className="admin-stream-list">
                                {topSymbols.map(row => (
                                  <div key={row.symbol ?? 'unknown'} className="admin-stream-list__item">
                                    <div className="admin-stream-list__meta">
                                      <span className="admin-stream-list__label">{row.symbol ?? '未知标的'}</span>
                                      <span className="admin-stream-list__value">{formatPercent(row.avg_return, 2)} · {formatCount(row.signal_count)}</span>
                                    </div>
                                    <div className="admin-stream-list__track">
                                      <span className="admin-stream-list__fill admin-stream-list__fill--accent" style={{ width: `${(row.signal_count / maxSymbolSignals) * 100}%` }} />
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </section>
                        </div>
                      </div>
                    </div>
                  </section>

                  <aside className="admin-overview-sidebar">
                    <section className="admin-overview-sidebar__section">
                      <div className="admin-overview-sidebar__header">
                        <div>
                          <div className="admin-overview-sidebar__title">待处理会员</div>
                          <div className="admin-overview-sidebar__note">优先看待发邮件多、关注压力高的会员。</div>
                        </div>
                        <span className="mobile-soft-tag">{formatCount(attentionMembers.length)} 人</span>
                      </div>

                      {attentionMembers.length === 0 ? (
                        <AdminEmptyState compact title="暂无待处理会员" description="会员建立后，这里会依待办压力排序。" />
                      ) : (
                        <div className="admin-activity-list">
                          {attentionMembers.map(item => (
                            <button
                              key={item.id}
                              type="button"
                              className={item.id === selectedId ? 'admin-activity-list__item is-selected' : 'admin-activity-list__item'}
                              onClick={() => focusMember(item.id, { openInspector: true })}
                            >
                              <span className="admin-activity-list__badge">{(item.name || item.email).trim().charAt(0).toUpperCase()}</span>
                              <span className="admin-activity-list__copy">
                                <span className="admin-activity-list__title">{item.name || item.email}</span>
                                <span className="admin-activity-list__meta">
                                  待发 {formatCount(Number(item.pending_email_count))} 封 · 关注 {formatCount(Number(item.watchlist_count))} · 持仓 {formatCount(Number(item.portfolio_count))}
                                </span>
                              </span>
                              <span className="admin-activity-list__aside">
                                <span className="admin-activity-list__value">{item.plan.toUpperCase()}</span>
                                <span className="admin-activity-list__meta">{formatDateTime(item.last_login_at)}</span>
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>

                    <section className="admin-overview-sidebar__section">
                      <div className="admin-overview-sidebar__header">
                        <div>
                          <div className="admin-overview-sidebar__title">健康警示</div>
                          <div className="admin-overview-sidebar__note">用最少资讯看出应该先追哪个策略 / 标的组合。</div>
                        </div>
                        <span className="mobile-soft-tag">焦点 {currentFocusSummary}</span>
                      </div>

                      {healthAlerts.length === 0 ? (
                        <AdminEmptyState compact title="暂无健康警示" description="策略健康度正常时，这里会保持空白。" />
                      ) : (
                        <div className="admin-activity-list">
                          {healthAlerts.map(row => (
                            <div key={`${row.strategy_id}:${row.symbol}`} className="admin-activity-list__item admin-activity-list__item--static">
                              <span className="admin-activity-list__badge admin-activity-list__badge--warning">!</span>
                              <span className="admin-activity-list__copy">
                                <span className="admin-activity-list__title">{row.strategy_id} / {row.symbol}</span>
                                <span className="admin-activity-list__meta">
                                  近期 {formatPercent(row.recent_success_rate, 1)} · 基准 {formatPercent(row.base_success_rate, 1)}
                                </span>
                              </span>
                              <span className="admin-activity-list__aside">
                                <span className={row.success_rate_delta >= 0 ? 'admin-activity-list__delta admin-activity-list__delta--positive' : 'admin-activity-list__delta admin-activity-list__delta--negative'}>
                                  {formatSignedPercent(row.success_rate_delta, 1)}
                                </span>
                                <span className="admin-activity-list__meta">样本 {formatCount(row.recent_count)} / {formatCount(row.base_count)}</span>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </aside>
                  </div>
                </div>
              )}
            </AdminPanelSection>
          </div>
        ) : null}

        {activeConsoleView === 'members' ? (
          <AdminPanelSection
            sectionId="user-detail"
            title="会员工作台"
            note={selectedUser ? `目前焦点 ${selectedUser.email}。主頁只保留名單與焦點摘要，細節治理改在右側工作台完成。` : '從上方會員名單選一位會員後，再打開右側工作台處理細節。'}
            actions={selectedUser ? (
              <Button type="primary" onClick={() => setMemberInspectorOpen(true)}>
                打开右侧工作台
              </Button>
            ) : undefined}
          >
            <div className="admin-member-launchpad">
              <section className="admin-overview-roster admin-member-launchpad__table">
                <div className="admin-overview-roster__header admin-member-launchpad__header">
                  <div>
                    <div className="admin-overview-roster__title">会员名单</div>
                    <div className="admin-overview-roster__note">点选一位会员后，详细治理会固定在右侧工作台中处理，不再把账号、名单、邮件全部堆在主画面。</div>
                  </div>
                  <span className="mobile-soft-tag">启用 {formatCount(activeUserCount)}</span>
                </div>

                <Table
                  rowKey="id"
                  columns={userColumns}
                  dataSource={users}
                  pagination={false}
                  size="small"
                  locale={{ emptyText: '目前没有可显示的会员数据' }}
                  rowClassName={record => (record.id === selectedId ? 'admin-table-row--selected' : '')}
                  onRow={record => ({
                    onClick: () => focusMember(record.id, { openInspector: true }),
                    style: { cursor: 'pointer' },
                  })}
                />
              </section>

              <aside className="admin-member-launchpad__focus">
                {!selectedUser ? (
                  <AdminEmptyState compact title="尚未選取會員" description="先從左側名單點選一位會員，再從右側工作台處理詳細資料。" />
                ) : (
                  <div className="admin-member-launchpad__summary">
                    <div className="admin-member-card__identity">
                      <span className="admin-member-card__avatar">{selectedMemberInitial}</span>
                      <div className="admin-member-card__copy">
                        <div className="admin-member-card__eyebrow">当前焦点</div>
                        <div className="admin-member-card__title">{selectedMemberName}</div>
                        <div className="admin-member-card__subtitle">{selectedMemberEmail}</div>
                      </div>
                    </div>

                    <div className="admin-member-launchpad__facts">
                      {memberLaunchpadFacts.map(item => (
                        <div key={item.label} className="admin-member-launchpad__fact">
                          <span className="admin-member-launchpad__fact-label">{item.label}</span>
                          <strong className="admin-member-launchpad__fact-value">{item.value}</strong>
                        </div>
                      ))}
                    </div>

                    <div className="admin-member-launchpad__stats admin-stat-grid">
                      <div className="admin-stat-box">
                        <span className="admin-stat-box__label">关注名单</span>
                        <strong className="admin-stat-box__value">{formatCount(selectedWatchlistUsageCount)}</strong>
                      </div>
                      <div className="admin-stat-box">
                        <span className="admin-stat-box__label">持仓名单</span>
                        <strong className="admin-stat-box__value">{formatCount(selectedPortfolioUsageCount)}</strong>
                      </div>
                      <div className="admin-stat-box">
                        <span className="admin-stat-box__label">待发邮件</span>
                        <strong className="admin-stat-box__value">{formatCount(selectedPendingEmailCount)}</strong>
                      </div>
                      <div className="admin-stat-box">
                        <span className="admin-stat-box__label">已发邮件</span>
                        <strong className="admin-stat-box__value">{formatCount(selectedSentEmailCount)}</strong>
                      </div>
                    </div>

                    <div className="admin-member-launchpad__actions">
                      {memberLaunchpadActions.map(item => (
                        <Button
                          key={item.label}
                          type={item.tone}
                          onClick={() => {
                            setMemberWorkspaceSection(item.action);
                            setMemberInspectorOpen(true);
                          }}
                        >
                          {item.label}
                        </Button>
                      ))}
                    </div>

                    <div className="admin-member-launchpad__note">
                      {detailLoading
                        ? '會員詳情正在同步，右側工作台打開後會自動帶入最新資料。'
                        : detail
                          ? '右側工作台已拆成單一治理面，切換分頁時不會再把整個會員頁面撐長。'
                          : '目前只有焦點摘要，打開右側工作台後會補齊詳細資料。'}
                    </div>
                  </div>
                )}
              </aside>
            </div>
          </AdminPanelSection>
        ) : null}

        {activeConsoleView === 'signals' ? (
          <AdminPanelSection
              sectionId="signal-filters"
              title="信号筛选"
              note="依标的、策略、置信度与市场状态缩小范围，再重算统计和策略健康。"
            >
              <AdminFilterBar
                summary="信号统计与策略健康共用同一组筛选条件，查询后两边会一起刷新。"
                actions={(
                  <Button
                    icon={<SearchOutlined />}
                    type="primary"
                    onClick={() => {
                      void loadSignals(1, signalPageSize, signalFilters);
                      void loadStrategyHealth(signalFilters);
                    }}
                  >
                    查询
                  </Button>
                )}
              >
                <Input
                  placeholder="股票代码，如 AAPL"
                  value={signalFilters.symbol}
                  onChange={e => setSignalFilters(prev => ({ ...prev, symbol: e.target.value }))}
                />
                <Input
                  placeholder="策略 ID，如 smc-pro"
                  value={signalFilters.strategyId}
                  onChange={e => setSignalFilters(prev => ({ ...prev, strategyId: e.target.value }))}
                />
                <Select
                  value={signalFilters.signalType || undefined}
                  allowClear
                  placeholder="信号类型"
                  options={[
                    { label: 'BUY', value: 'buy' },
                    { label: 'SELL', value: 'sell' },
                    { label: 'TOP', value: 'top' },
                    { label: 'BOTTOM', value: 'bottom' },
                  ]}
                  onChange={value => setSignalFilters(prev => ({ ...prev, signalType: value ?? '' }))}
                />
                <Select
                  value={signalFilters.regime || undefined}
                  allowClear
                  placeholder="市场状态"
                  options={[
                    { label: '趋势上涨', value: 'trend_up' },
                    { label: '趋势下跌', value: 'trend_down' },
                    { label: '震荡', value: 'range' },
                    { label: '高波动', value: 'high_volatility' },
                    { label: '反转', value: 'reversal' },
                    { label: '三重确认', value: 'triple_confirmed' },
                  ]}
                  onChange={value => setSignalFilters(prev => ({ ...prev, regime: value ?? '' }))}
                />
                <Select
                  value={signalFilters.confidenceBucket || undefined}
                  allowClear
                  placeholder="置信度桶"
                  options={[
                    { label: 'HIGH', value: 'high' },
                    { label: 'MEDIUM', value: 'medium' },
                    { label: 'LOW', value: 'low' },
                  ]}
                  onChange={value => setSignalFilters(prev => ({ ...prev, confidenceBucket: value ?? '' }))}
                />
                <Select
                  value={signalFilters.days}
                  options={[
                    { label: '30 天', value: 30 },
                    { label: '90 天', value: 90 },
                    { label: '180 天', value: 180 },
                    { label: '1 年', value: 365 },
                    { label: '3 年', value: 1095 },
                  ]}
                  onChange={value => setSignalFilters(prev => ({ ...prev, days: value }))}
                />
              </AdminFilterBar>
          </AdminPanelSection>
        ) : null}

        {activeConsoleView === 'health' ? (
        <AdminPanelSection
          sectionId="strategy-health"
          title="策略健康与即时决策"
          note="先看长短周期落差，再审查单一股票在目前时刻的策略选择与抑制原因。"
        >
          {healthLoading ? (
            <AdminLoadingState tip="加载策略健康中" />
          ) : (
            <div className="admin-section-stack">
              <AdminMetricGrid items={healthMetricItems} />

              <div className="admin-list-item admin-list-item--spotlight admin-list-item--stacked">
                <div className="admin-list-item__header">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">即时策略决策审查</div>
                    <div className="admin-list-item__subtitle">输入股票代码后，可查看当前选中的策略、候选排名与被抑制的原因。</div>
                  </div>
                </div>

                <AdminFilterBar
                  summary="如果没有输入代码，会优先沿用上方筛选栏中的股票代码。"
                  actions={<Button type="primary" onClick={() => void loadLiveDecision()}>审查即时决策</Button>}
                >
                  <Input
                    placeholder="输入股票代码，如 AAPL"
                    value={decisionSymbol}
                    onChange={e => setDecisionSymbol(e.target.value)}
                  />
                </AdminFilterBar>

                {decisionLoading ? (
                  <AdminLoadingState compact tip="加载即时决策中" />
                ) : !liveDecision ? (
                  <AdminEmptyState compact title="尚未审查" description="输入股票代码后，可查看当前策略选择、候选策略和抑制原因。" />
                ) : (
                  <div className="admin-section-stack">
                    <AdminMetricGrid
                      compact
                      items={[
                        {
                          key: 'decision-symbol',
                          label: '股票代码',
                          value: liveDecision.symbol,
                          note: `价格 ${liveDecision.latestPrice?.toFixed(2) ?? '-'}`,
                        },
                        {
                          key: 'decision-regime',
                          label: '市场状态',
                          value: liveDecision.marketRegime.regime,
                          note: `策略 ${liveDecision.selection.strategyId}`,
                        },
                        {
                          key: 'decision-score',
                          label: '联合分数',
                          value: liveDecision.selection.combinedScore.toFixed(2),
                          note: `置信度 ${liveDecision.selection.confidenceBucket.toUpperCase()}`,
                          tone: 'info',
                        },
                        {
                          key: 'decision-action',
                          label: '买入决策',
                          value: liveDecision.alertDecision.buyAllowed ? '放行' : '抑制',
                          note: `当前信号分 ${liveDecision.alertDecision.currentSignalScore.toFixed(2)}`,
                          tone: liveDecision.alertDecision.buyAllowed ? 'success' : 'warning',
                        },
                      ]}
                    />

                    <div className="admin-decision-grid">
                      <div className="admin-list-item">
                        <div className="admin-list-item__section-title">目前决策</div>
                        <div className="admin-list-item__subtitle">
                          当前信号分 {liveDecision.alertDecision.currentSignalScore.toFixed(2)} · 排名分 {liveDecision.alertDecision.rankingScore.toFixed(2)} ·
                          证据分 {liveDecision.alertDecision.signalEvidenceScore.toFixed(2)} · 退化惩罚 {liveDecision.alertDecision.degradationPenalty.toFixed(2)}
                        </div>
                        <div className="admin-list-item__chips admin-list-item__chips--offset">
                          {(liveDecision.alertDecision.suppressedReasons.length > 0 ? liveDecision.alertDecision.suppressedReasons : ['no-suppression']).map(reason => (
                            <span key={reason} className="mobile-soft-tag mobile-soft-tag--list">{reason}</span>
                          ))}
                        </div>
                      </div>

                      <div className="admin-list-item">
                        <div className="admin-list-item__section-title">市场状态理由</div>
                        <div className="admin-list-item__subtitle">{liveDecision.marketRegime.reasons.join(' · ') || '无'}</div>
                        <div className="admin-list-item__note admin-list-item__note--offset">
                          买入信号 {liveDecision.result.buySignal.signal ? '是' : '否'} · 分数 {liveDecision.result.buySignal.score}
                        </div>
                        <div className="admin-list-item__note">
                          预测 {liveDecision.result.prediction.type} · 机率 {(liveDecision.result.prediction.probability * 100).toFixed(1)}%
                        </div>
                      </div>
                    </div>

                    <Table
                      rowKey={row => row.strategyId}
                      size="small"
                      pagination={false}
                      dataSource={liveDecision.candidates}
                      columns={[
                        {
                          title: '候选策略',
                          key: 'strategy',
                          render: (_, row) => (
                            <div className="admin-table-cell-stack">
                              <div className="admin-table-cell-title">{row.strategyId}</div>
                              <div className="admin-table-cell-subtitle">{row.strategyName}</div>
                            </div>
                          ),
                        },
                        {
                          title: '联合分',
                          key: 'combinedScore',
                          render: (_, row) => row.combinedScore.toFixed(2),
                        },
                        {
                          title: '排名 / Bias / 惩罚',
                          key: 'scores',
                          render: (_, row) => `${row.rankingScore.toFixed(2)} / ${row.regimeBias.toFixed(2)} / ${row.degradationPenalty.toFixed(2)}`,
                        },
                        {
                          title: '置信度',
                          key: 'confidenceBucket',
                          render: (_, row) => <Tag color={row.confidenceBucket === 'high' ? 'green' : row.confidenceBucket === 'medium' ? 'gold' : 'default'}>{row.confidenceBucket.toUpperCase()}</Tag>,
                        },
                        {
                          title: '证据',
                          key: 'evidence',
                          render: (_, row) => (
                            <div className="admin-table-cell-stack admin-table-cell-subtitle">
                              <div>symbol: {row.evidence.recentSymbolCount}/{(row.evidence.recentSymbolSuccessRate * 100).toFixed(1)}%</div>
                              <div>global: {row.evidence.recentGlobalCount}/{(row.evidence.recentGlobalSuccessRate * 100).toFixed(1)}%</div>
                            </div>
                          ),
                        },
                      ]}
                    />
                  </div>
                )}
              </div>

              <div className="admin-table-grid admin-table-grid--wide">
                <div className="admin-list-item">
                  <div className="admin-list-item__section-title">退化列表</div>
                  <Table
                    rowKey={row => `${row.strategy_id}:${row.symbol}`}
                    columns={degradationColumns}
                    dataSource={strategyHealth?.degradation ?? []}
                    pagination={false}
                    size="small"
                    locale={{ emptyText: '暂无明显退化记录' }}
                  />
                </div>

                <div className="admin-list-item">
                  <div className="admin-list-item__section-title">标的趋势</div>
                  <Table
                    rowKey="symbol"
                    columns={trendColumns}
                    dataSource={strategyHealth?.symbolTrends ?? []}
                    pagination={false}
                    size="small"
                    scroll={{ x: 960 }}
                    locale={{ emptyText: '暂无策略趋势数据' }}
                  />
                </div>
              </div>

              <div className="admin-list-item">
                <div className="admin-list-item__section-title">滚动比较</div>
                <Table
                  rowKey={row => `${row.strategy_id}:${row.window_days}`}
                  columns={rollingColumns}
                  dataSource={strategyHealth?.rollingComparisons ?? []}
                  pagination={false}
                  size="small"
                  locale={{ emptyText: '暂无滚动窗口比较结果' }}
                />
              </div>
            </div>
          )}
        </AdminPanelSection>

        ) : null}

        {activeConsoleView === 'signals' ? (
            <AdminPanelSection
              sectionId="signal-analysis"
              title="信号明细与分布"
              note="以汇总指标搭配拆解表与逐笔明细，确认近期模型输出是否维持稳定。"
            >
              {signalLoading ? (
                <AdminLoadingState tip="加载信号统计中" />
              ) : (
                <div className="admin-section-stack">
                  <AdminMetricGrid items={signalOverviewItems} />

                  <div className="admin-table-grid">
                    <div className="admin-list-item">
                      <div className="admin-list-item__section-title">策略分布</div>
                      <Table
                        rowKey={row => row.strategy_id ?? ''}
                        columns={strategyColumns}
                        dataSource={signalSummary?.strategyBreakdown ?? []}
                        pagination={false}
                        size="small"
                        locale={{ emptyText: '暂无策略分布数据' }}
                      />
                    </div>
                    <div className="admin-list-item">
                      <div className="admin-list-item__section-title">标的分布</div>
                      <Table
                        rowKey={row => row.symbol ?? ''}
                        columns={symbolColumns}
                        dataSource={signalSummary?.symbolBreakdown ?? []}
                        pagination={false}
                        size="small"
                        locale={{ emptyText: '暂无标的分布数据' }}
                      />
                    </div>
                  </div>

                  <div className="admin-table-grid">
                    <div className="admin-list-item">
                      <div className="admin-list-item__section-title">市场状态分布</div>
                      <Table
                        rowKey={row => row.market_regime ?? ''}
                        columns={regimeColumns}
                        dataSource={signalSummary?.regimeBreakdown ?? []}
                        pagination={false}
                        size="small"
                        locale={{ emptyText: '暂无市场状态数据' }}
                      />
                    </div>
                    <div className="admin-list-item">
                      <div className="admin-list-item__section-title">置信度分布</div>
                      <Table
                        rowKey={row => row.confidence_bucket ?? ''}
                        columns={confidenceColumns}
                        dataSource={signalSummary?.confidenceBreakdown ?? []}
                        pagination={false}
                        size="small"
                        locale={{ emptyText: '暂无置信度数据' }}
                      />
                    </div>
                  </div>

                  <div className="admin-list-item">
                    <div className="admin-list-item__section-title">信号类型</div>
                    <Table
                      rowKey={row => (row as { signal_type?: string }).signal_type ?? ''}
                      columns={signalTypeColumns}
                      dataSource={signalSummary?.signalTypeBreakdown ?? []}
                      pagination={false}
                      size="small"
                      locale={{ emptyText: '暂无信号类型数据' }}
                    />
                  </div>

                  <div className="admin-list-item">
                    <div className="admin-list-item__header">
                      <div className="admin-list-item__copy">
                        <div className="admin-list-item__title">逐笔信号明细</div>
                        <div className="admin-list-item__subtitle">保留分页与 page size 控制，方便往下钻单笔样本。</div>
                      </div>
                    </div>
                    <Table
                      rowKey="id"
                      columns={signalColumns}
                      dataSource={signalRows}
                      size="small"
                      locale={{ emptyText: '暂无信号明细' }}
                      pagination={{
                        current: signalPage,
                        pageSize: signalPageSize,
                        total: signalTotal,
                        showSizeChanger: true,
                        onChange: (page, pageSize) => void loadSignals(page, pageSize, signalFilters),
                      }}
                    />
                  </div>
                </div>
              )}
            </AdminPanelSection>
        ) : null}
      </div>
      </AdminPageFrame>

      <AdminInspectorDrawer
        open={memberInspectorOpen && Boolean(selectedUser)}
        onClose={closeMemberInspector}
        eyebrow="会员工作台"
        title={selectedMemberName}
        subtitle={selectedMemberEmail}
        actions={selectedUser ? (
          <Button icon={<ReloadOutlined />} onClick={() => void loadDetail(selectedUser.id)}>
            更新资料
          </Button>
        ) : undefined}
      >
        {detailLoading ? (
          <AdminLoadingState tip="同步会员工作台中" />
        ) : !detail || !selectedUser ? (
          <AdminEmptyState description="目前查不到这位会员的完整详情，请重新选择或刷新资料。" />
        ) : (
          <div className="admin-member-drawer">
            <section className="admin-member-drawer__hero-surface">
              <div className="admin-member-drawer__hero">
                <div className="admin-member-focus__identity">
                  <span className="admin-member-focus__avatar">{selectedMemberInitial}</span>
                  <div className="admin-member-focus__copy">
                    <div className="admin-member-focus__eyebrow">当前会员</div>
                    <div className="admin-member-focus__name">{detail.user.name || detail.user.email}</div>
                    <div className="admin-member-focus__meta">{detail.user.email}</div>
                  </div>
                </div>

                <div className="admin-member-drawer__controls">
                  <div className="admin-member-drawer__control-group">
                    <span className="admin-member-drawer__control-label">方案</span>
                    <Select
                      value={selectedUser.plan}
                      loading={updatingId === selectedUser.id}
                      options={[
                        { label: 'FREE', value: 'free' },
                        { label: 'PRO', value: 'pro' },
                        { label: 'MAX', value: 'max' },
                      ]}
                      onChange={value => void updateUser(selectedUser.id, { plan: value })}
                    />
                  </div>

                  <div className="admin-member-drawer__control-group">
                    <span className="admin-member-drawer__control-label">账号状态</span>
                    <Switch
                      checkedChildren="启用"
                      unCheckedChildren="停用"
                      checked={selectedUser.is_active}
                      loading={updatingId === selectedUser.id}
                      onChange={checked => void updateUser(selectedUser.id, { is_active: checked })}
                    />
                  </div>
                </div>
              </div>

              <div className="admin-member-drawer__summary">
                {memberRailSummary.map(item => (
                  <div key={item.label} className="admin-member-drawer__summary-row">
                    <span className="admin-member-drawer__summary-label">{item.label}</span>
                    <strong className="admin-member-drawer__summary-value">{item.value}</strong>
                  </div>
                ))}
              </div>

              <div className="admin-member-drawer__stats admin-stat-grid">
                <div className="admin-stat-box">
                  <span className="admin-stat-box__label">关注名单</span>
                  <strong className="admin-stat-box__value">{formatCount(detail.watchlist.length)}</strong>
                </div>
                <div className="admin-stat-box">
                  <span className="admin-stat-box__label">持仓名单</span>
                  <strong className="admin-stat-box__value">{formatCount(detail.portfolio.length)}</strong>
                </div>
                <div className="admin-stat-box">
                  <span className="admin-stat-box__label">待发邮件</span>
                  <strong className="admin-stat-box__value">{formatCount(selectedPendingEmailCount)}</strong>
                </div>
                <div className="admin-stat-box">
                  <span className="admin-stat-box__label">已发邮件</span>
                  <strong className="admin-stat-box__value">{formatCount(selectedSentEmailCount)}</strong>
                </div>
              </div>
            </section>

            <div className="admin-member-nav" role="tablist" aria-label="会员工作台分区">
              {memberWorkspaceSections.map(item => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={memberWorkspaceSection === item.key}
                  className={memberWorkspaceSection === item.key ? 'admin-member-nav__button is-active' : 'admin-member-nav__button'}
                  onClick={() => setMemberWorkspaceSection(item.key)}
                >
                  <span className="admin-member-nav__label">{item.label}</span>
                  <span className="admin-member-nav__note">{item.note}</span>
                  <span className="admin-member-nav__badge">{item.badge}</span>
                </button>
              ))}
            </div>

            <section className="admin-member-drawer__surface">
              <div className="admin-member-stage__header">
                <div>
                  <div className="admin-member-stage__eyebrow">目前工作线</div>
                  <div className="admin-member-stage__title">{activeMemberWorkspaceSection.label}</div>
                  <div className="admin-member-stage__note">{activeMemberWorkspaceSection.note}</div>
                </div>
              </div>

              <div className="admin-member-stage__panel">
                {memberWorkspaceSection === 'profile' ? (
                  <div className="admin-member-topic-grid admin-member-topic-grid--profile">
                    <section className="admin-member-topic">
                      <div className="admin-member-topic__header">
                        <div>
                          <div className="admin-member-topic__title">会员资讯</div>
                          <div className="admin-member-topic__note">先确认账号状态与基础设置，再决定是否调整方案或停用。</div>
                        </div>
                      </div>

                      <div className="admin-member-info-list">
                        {memberProfileFacts.map(item => (
                          <div key={item.label} className="admin-member-info-list__row">
                            <span className="admin-member-info-list__label">{item.label}</span>
                            <strong className="admin-member-info-list__value">{item.value}</strong>
                          </div>
                        ))}
                      </div>
                    </section>

                    <section className="admin-member-topic">
                      <div className="admin-member-topic__header">
                        <div>
                          <div className="admin-member-topic__title">方案与额度</div>
                          <div className="admin-member-topic__note">只处理方案上限与使用率，不再和其他名单或邮件资讯混在一起。</div>
                        </div>
                      </div>

                      <div className="admin-stat-grid">
                        <div className="admin-stat-box">
                          <span className="admin-stat-box__label">关注名单</span>
                          <strong className="admin-stat-box__value">{formatCount(detail.watchlist.length)}</strong>
                        </div>
                        <div className="admin-stat-box">
                          <span className="admin-stat-box__label">持仓名单</span>
                          <strong className="admin-stat-box__value">{formatCount(detail.portfolio.length)}</strong>
                        </div>
                      </div>

                      <div className="admin-capacity-list">
                        <div className="admin-capacity">
                          <div className="admin-capacity__meta">
                            <span className="admin-capacity__label">关注名单使用率</span>
                            <span className="admin-capacity__value">{selectedWatchlistUsage.toFixed(0)}%</span>
                          </div>
                          <div className="admin-capacity__track">
                            <span className="admin-capacity__fill" style={{ width: `${selectedWatchlistUsage}%` }} />
                          </div>
                        </div>

                        <div className="admin-capacity">
                          <div className="admin-capacity__meta">
                            <span className="admin-capacity__label">持仓名单使用率</span>
                            <span className="admin-capacity__value">{selectedPortfolioUsage.toFixed(0)}%</span>
                          </div>
                          <div className="admin-capacity__track">
                            <span className="admin-capacity__fill admin-capacity__fill--warning" style={{ width: `${selectedPortfolioUsage}%` }} />
                          </div>
                        </div>
                      </div>

                      <div className="admin-member-topic__footnote">
                        目前方案额度：关注 {PLAN_LIMITS[selectedUser.plan].watchlist} 只，持仓 {PLAN_LIMITS[selectedUser.plan].portfolio} 只。
                      </div>
                    </section>
                  </div>
                ) : memberWorkspaceSection === 'watchlist' ? (
                  <div className="admin-member-topic-grid">
                    <section className="admin-member-topic">
                      <div className="admin-member-topic__header">
                        <div>
                          <div className="admin-member-topic__title">关注名单</div>
                          <div className="admin-member-topic__note">这里只看追踪条件与提醒状态，不再混入其他工作线。</div>
                        </div>
                        <span className="mobile-soft-tag">{formatCount(detail.watchlist.length)} 笔</span>
                      </div>

                      {detail.watchlist.length === 0 ? (
                        <AdminEmptyState compact description="目前没有关注股票。" />
                      ) : (
                        <div className="admin-record-list">
                          {detail.watchlist.map(item => (
                            <div key={item.id} className="admin-record-list__item">
                              <div className="admin-record-list__copy">
                                <div className="admin-record-list__title">{item.symbol}</div>
                                <div className="admin-record-list__meta">最小分数 {item.min_score} · 建立 {formatDateTime(item.created_at)}</div>
                              </div>
                              <div className="admin-record-list__aside">
                                <Tag color={item.notify ? 'green' : 'default'}>{item.notify ? '提醒开启' : '提醒关闭'}</Tag>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                ) : memberWorkspaceSection === 'portfolio' ? (
                  <div className="admin-member-topic-grid">
                    <section className="admin-member-topic">
                      <div className="admin-member-topic__header">
                        <div>
                          <div className="admin-member-topic__title">持仓名单</div>
                          <div className="admin-member-topic__note">这里只处理部位资讯、成本与停利停损，不再夹杂关注条件。</div>
                        </div>
                        <span className="mobile-soft-tag">{formatCount(detail.portfolio.length)} 笔</span>
                      </div>

                      {detail.portfolio.length === 0 ? (
                        <AdminEmptyState compact description="目前没有持仓股票。" />
                      ) : (
                        <div className="admin-record-list">
                          {detail.portfolio.map(item => (
                            <div key={item.id} className="admin-record-list__item">
                              <div className="admin-record-list__copy">
                                <div className="admin-record-list__title">{item.symbol}</div>
                                <div className="admin-record-list__meta">
                                  {item.shares} 股 · 成本 ${item.avg_cost} · TP {(Number(item.target_profit) * 100).toFixed(0)}% · SL {(Number(item.stop_loss) * 100).toFixed(0)}%
                                </div>
                                <div className="admin-record-list__meta">更新 {formatDateTime(item.updated_at)}</div>
                              </div>
                              <div className="admin-record-list__aside">
                                <Tag color="blue">${formatAmount(item.total_capital)}</Tag>
                                <Tag color={item.notify ? 'green' : 'default'}>{item.notify ? '提醒开启' : '提醒关闭'}</Tag>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                ) : (
                  <div className="admin-member-topic-grid">
                    <section className="admin-member-topic">
                      <div className="admin-member-topic__header">
                        <div>
                          <div className="admin-member-topic__title"><MailOutlined /> 邮件记录</div>
                          <div className="admin-member-topic__note">讯息工作线只保留邮件量与时间线，让处理状态一眼看完。</div>
                        </div>
                        <span className="mobile-soft-tag">共 {formatCount(detail.emails.length)} 封</span>
                      </div>

                      <div className="admin-stat-grid">
                        <div className="admin-stat-box">
                          <span className="admin-stat-box__label">待发邮件</span>
                          <strong className="admin-stat-box__value">{formatCount(selectedPendingEmailCount)}</strong>
                        </div>
                        <div className="admin-stat-box">
                          <span className="admin-stat-box__label">已发邮件</span>
                          <strong className="admin-stat-box__value">{formatCount(selectedSentEmailCount)}</strong>
                        </div>
                        <div className="admin-stat-box">
                          <span className="admin-stat-box__label">最近发送</span>
                          <strong className="admin-stat-box__value">{selectedUser.last_email_sent_at ? formatDateTime(selectedUser.last_email_sent_at) : '暂无记录'}</strong>
                        </div>
                        <div className="admin-stat-box">
                          <span className="admin-stat-box__label">最高优先级</span>
                          <strong className="admin-stat-box__value">{detail.emails.length > 0 ? Math.max(...detail.emails.map(item => item.priority)) : '无'}</strong>
                        </div>
                      </div>

                      {detail.emails.length === 0 ? (
                        <AdminEmptyState compact description="目前没有邮件记录。" />
                      ) : (
                        <div className="admin-timeline">
                          {detail.emails.map(item => (
                            <div key={item.id} className="admin-timeline__item">
                              <div className="admin-timeline__title">{item.subject}</div>
                              <div className="admin-timeline__meta">
                                建立 {formatDateTime(item.created_at)}
                                {item.sent_at ? ` · 发送 ${formatDateTime(item.sent_at)}` : ''}
                              </div>
                              <div className="admin-timeline__meta">状态 {item.status.toUpperCase()} · 优先级 {item.priority}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </AdminInspectorDrawer>
    </>
  );
}
