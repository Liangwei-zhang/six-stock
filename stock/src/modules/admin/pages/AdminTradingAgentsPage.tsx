import React, { useEffect, useMemo, useState } from 'react';
import { Button, Input, Select, Switch, Tag, message } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AdminEmptyState,
  AdminFilterBar,
  AdminLoadingState,
  AdminMetricGrid,
  AdminPanelSection,
} from '../components/AdminContent';
import type { AdminMetricItem } from '../components/AdminContent';
import { AdminPageFrame } from '../components/AdminPageFrame';
import { useApi, useAuth } from '../../../hooks/useAuth';
import { adminRoute, appRoute } from '../../../routes';

type TradingAgentsStatus = 'all' | 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';
type TradingAgentsTerminalStatus = Exclude<TradingAgentsStatus, 'all' | 'queued' | 'running'>;
type TradingAgentsVideoPrivacyStatus = 'public' | 'private' | 'unlisted';

interface TradingAgentsRuntime {
  enabled: boolean;
  submitReady: boolean;
  storageReady: boolean;
  baseUrl: string | null;
  authConfigured: boolean;
  webhookConfigured: boolean;
  llmProvider: string | null;
  deepModel: string | null;
  quickModel: string | null;
  selectedAnalysts: string[];
  pollBatchSize: number;
  pollIntervalMs: number;
  pollDrainIntervalMs: number;
  pollTimeoutMinutes: number;
}

interface TradingAgentsPermissions {
  canSubmit: boolean;
}

interface TradingAgentsSummary {
  total: number;
  delayed: number;
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
  canceled: number;
}

interface TradingAgentsFilters {
  status: TradingAgentsStatus;
  delayedOnly: boolean;
  ticker: string;
  limit: number;
}

interface TradingAgentsAnalysisItem {
  request_id: string;
  job_id: string;
  ticker: string;
  analysis_date: string;
  trigger_type: string;
  submitted_at: string;
  last_polled_at: string | null;
  last_webhook_received_at: string | null;
  tradingagents_status: Exclude<TradingAgentsStatus, 'all'>;
  final_action: string | null;
  decision_summary: string | null;
  error_code: string | null;
  error_message: string | null;
  report_uri: string | null;
  result_uri: string | null;
  youtube_video_id: string | null;
  youtube_url: string | null;
  attempt_count: number;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  is_delayed: boolean;
  delayed_at: string | null;
  updated_at: string;
}

interface TradingAgentsAnalysisDetail extends TradingAgentsAnalysisItem {
  trigger_context: Record<string, unknown> | null;
  result_payload: Record<string, unknown> | null;
  created_at: string;
}

interface TradingAgentsConsoleResponse {
  runtime: TradingAgentsRuntime;
  permissions: TradingAgentsPermissions;
  availableAnalysts: string[];
  summary: TradingAgentsSummary;
  filters: TradingAgentsFilters;
  total: number;
  hasMore: boolean;
  items: TradingAgentsAnalysisItem[];
}

interface TradingAgentsDetailResponse {
  item: TradingAgentsAnalysisDetail;
}

interface TradingAgentsSubmitResponse {
  outcome: {
    status: 'accepted' | 'duplicate' | 'disabled' | 'failed';
    requestId: string;
    jobId: string | null;
    reason: string | null;
  };
  record: TradingAgentsAnalysisDetail | null;
  submitted: {
    ticker: string;
    analysisDate: string;
    runId: string;
    selectedAnalysts: string[];
    publishVideo: boolean;
    videoPrivacyStatus: TradingAgentsVideoPrivacyStatus | null;
    debug: boolean;
    note: string | null;
  };
}

interface TradingAgentsManualDraft {
  ticker: string;
  analysisDate: string;
  runId: string;
  note: string;
  selectedAnalysts: string[];
  publishVideo: boolean;
  videoPrivacyStatus: TradingAgentsVideoPrivacyStatus;
  debug: boolean;
}

const defaultFilters: TradingAgentsFilters = {
  status: 'all',
  delayedOnly: false,
  ticker: '',
  limit: 50,
};

function currentAnalysisDate(): string {
  return new Date().toISOString().slice(0, 10);
}

const defaultManualDraft: TradingAgentsManualDraft = {
  ticker: 'NVDA',
  analysisDate: currentAnalysisDate(),
  runId: '',
  note: '',
  selectedAnalysts: [],
  publishVideo: true,
  videoPrivacyStatus: 'unlisted',
  debug: false,
};

function isTradingAgentsStatus(value: string | null): value is TradingAgentsStatus {
  return value === 'all'
    || value === 'queued'
    || value === 'running'
    || value === 'succeeded'
    || value === 'failed'
    || value === 'canceled';
}

function parseTradingAgentsLimit(value: string | null, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) return fallback;
  return parsed;
}

function parseTradingAgentsFilters(search: string): TradingAgentsFilters {
  const params = new URLSearchParams(search);
  const statusParam = params.get('status');

  return {
    status: isTradingAgentsStatus(statusParam) ? statusParam : defaultFilters.status,
    delayedOnly: params.get('delayedOnly') === 'true',
    ticker: params.get('ticker')?.trim().toUpperCase() ?? defaultFilters.ticker,
    limit: parseTradingAgentsLimit(params.get('limit'), defaultFilters.limit),
  };
}

function sameTradingAgentsFilters(left: TradingAgentsFilters, right: TradingAgentsFilters): boolean {
  return left.status === right.status
    && left.delayedOnly === right.delayedOnly
    && left.ticker === right.ticker
    && left.limit === right.limit;
}

function buildTradingAgentsSearch(filters: TradingAgentsFilters): string {
  const params = new URLSearchParams();
  if (filters.status !== defaultFilters.status) params.set('status', filters.status);
  if (filters.delayedOnly) params.set('delayedOnly', 'true');
  if (filters.ticker.trim()) params.set('ticker', filters.ticker.trim().toUpperCase());
  if (filters.limit !== defaultFilters.limit) params.set('limit', String(filters.limit));
  return params.toString();
}

function formatDateTime(value: string | null): string {
  if (!value) return '尚未更新';
  return new Date(value).toLocaleString('zh-TW');
}

function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return '尚未完成';
  if (durationMs < 1000) return `${durationMs} ms`;
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)} 秒`;
  return `${(durationMs / 60_000).toFixed(1)} 分鐘`;
}

function normalizeTicker(value: string): string {
  return value.trim().toUpperCase();
}

function formatTriggerType(triggerType: string): string {
  if (triggerType === 'manual') return '手動送單';
  if (triggerType === 'candidate') return '掃描候選';
  return triggerType;
}

function getTradingAgentsStatusMeta(status: Exclude<TradingAgentsStatus, 'all'>): { label: string; color: string } {
  if (status === 'queued') return { label: '排隊中', color: 'blue' };
  if (status === 'running') return { label: '執行中', color: 'processing' };
  if (status === 'succeeded') return { label: '已完成', color: 'green' };
  if (status === 'failed') return { label: '失敗', color: 'red' };
  return { label: '已取消', color: 'default' };
}

function getFinalActionMeta(action: string | null): { label: string; color: string } | null {
  if (!action) return null;
  const normalizedAction = action.trim().toUpperCase();
  if (normalizedAction === 'BUY') return { label: 'BUY', color: 'green' };
  if (normalizedAction === 'SELL') return { label: 'SELL', color: 'red' };
  if (normalizedAction === 'HOLD') return { label: 'HOLD', color: 'gold' };
  return { label: normalizedAction, color: 'default' };
}

function getRuntimeStatusMeta(runtime: TradingAgentsRuntime): { label: string; color: string; note: string } {
  if (!runtime.enabled) {
    return { label: '未啟用', color: 'default', note: '尚未開啟 TradingAgents 整合。' };
  }
  if (!runtime.storageReady) {
    return { label: '資料層未就緒', color: 'red', note: 'read model 或資料表尚未準備完成。' };
  }
  if (!runtime.submitReady) {
    return { label: '待補設定', color: 'orange', note: '已啟用，但 service base URL 尚未可用。' };
  }
  return { label: '可送單', color: 'green', note: '目前可由後台直接送出 TradingAgents 分析。' };
}

function stringifyPayload(value: unknown): string {
  if (value === null || value === undefined) return '無資料';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function extractSelectedAnalysts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
}

function isTradingAgentsVideoPrivacyStatus(value: unknown): value is TradingAgentsVideoPrivacyStatus {
  return value === 'public' || value === 'private' || value === 'unlisted';
}

function toBooleanOrUndefined(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  return undefined;
}

function extractManualDraftOverrides(
  triggerContext: Record<string, unknown> | null,
): Partial<Pick<TradingAgentsManualDraft, 'publishVideo' | 'videoPrivacyStatus' | 'note' | 'debug'>> {
  if (!triggerContext) return {};

  const publishVideo = toBooleanOrUndefined(triggerContext.publishVideo);
  const debug = toBooleanOrUndefined(triggerContext.debug);
  const videoPrivacyStatus = isTradingAgentsVideoPrivacyStatus(triggerContext.videoPrivacyStatus)
    ? triggerContext.videoPrivacyStatus
    : undefined;
  const note = typeof triggerContext.note === 'string' ? triggerContext.note : undefined;

  return {
    publishVideo,
    videoPrivacyStatus,
    note,
    debug,
  };
}

function buildUrlWithQueryParam(url: string, key: string, value: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set(key, value);
    return parsed.toString();
  } catch {
    const separator = url.includes('?') ? '&' : '?';
    return `${url}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  }
}

function buildReportMarkdownUrl(reportUri: string | null): string | null {
  if (!reportUri) return null;
  return buildUrlWithQueryParam(reportUri, 'format', 'markdown');
}

function hasMeaningfulRawPayload(
  payload: Record<string, unknown> | null,
  reportUri: string | null,
  resultUri: string | null,
): boolean {
  if (!payload) return false;
  return Object.entries(payload).some(([key, value]) => {
    if (key === 'report_uri') return value !== reportUri;
    if (key === 'result_uri') return value !== resultUri;
    return true;
  });
}

function buildPendingTradingAgentsDetail(result: TradingAgentsSubmitResponse): TradingAgentsAnalysisDetail | null {
  if (result.record) return result.record;
  if (result.outcome.status !== 'accepted') return null;

  const submittedAt = new Date().toISOString();
  return {
    request_id: result.outcome.requestId,
    job_id: result.outcome.jobId ?? '等待回填',
    ticker: result.submitted.ticker,
    analysis_date: result.submitted.analysisDate,
    trigger_type: 'manual',
    submitted_at: submittedAt,
    last_polled_at: null,
    last_webhook_received_at: null,
    tradingagents_status: 'queued',
    final_action: null,
    decision_summary: '請求已送出，等待 TradingAgents 回填結果。',
    error_code: null,
    error_message: null,
    report_uri: null,
    result_uri: null,
    youtube_video_id: null,
    youtube_url: null,
    attempt_count: 0,
    started_at: null,
    finished_at: null,
    duration_ms: null,
    is_delayed: false,
    delayed_at: null,
    updated_at: submittedAt,
    created_at: submittedAt,
    trigger_context: {
      submittedFrom: 'admin-console',
      note: result.submitted.note,
      publishVideo: result.submitted.publishVideo,
      videoPrivacyStatus: result.submitted.videoPrivacyStatus,
      debug: result.submitted.debug,
      selectedAnalysts: result.submitted.selectedAnalysts,
    },
    result_payload: null,
  };
}

export default function AdminTradingAgentsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [consoleData, setConsoleData] = useState<TradingAgentsConsoleResponse | null>(null);
  const [detail, setDetail] = useState<TradingAgentsAnalysisDetail | null>(null);
  const [filters, setFilters] = useState<TradingAgentsFilters>(defaultFilters);
  const [manualDraft, setManualDraft] = useState<TradingAgentsManualDraft>(defaultManualDraft);
  const [manualDraftSeeded, setManualDraftSeeded] = useState(false);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const tradingAgentsState = useMemo(() => parseTradingAgentsFilters(location.search), [location.search]);
  const selectedListItem = useMemo(
    () => consoleData?.items.find(item => item.request_id === selectedRequestId) ?? null,
    [consoleData, selectedRequestId],
  );

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }
    if (!sameTradingAgentsFilters(filters, tradingAgentsState)) {
      setFilters(tradingAgentsState);
    }
    void load(tradingAgentsState);
  }, [navigate, tradingAgentsState, user]);

  useEffect(() => {
    if (!consoleData?.items.length) {
      setSelectedRequestId(null);
      setDetail(null);
      return;
    }
    if (!selectedRequestId || !consoleData.items.some(item => item.request_id === selectedRequestId)) {
      setSelectedRequestId(consoleData.items[0].request_id);
    }
  }, [consoleData, selectedRequestId]);

  useEffect(() => {
    if (!consoleData || manualDraftSeeded) return;
    setManualDraft(prev => (
      prev.selectedAnalysts.length > 0
        ? prev
        : {
            ...prev,
            selectedAnalysts: consoleData.runtime.selectedAnalysts,
          }
    ));
    setManualDraftSeeded(true);
  }, [consoleData, manualDraftSeeded]);

  useEffect(() => {
    if (!selectedRequestId || !selectedListItem) return;
    if (detail?.request_id === selectedRequestId) return;
    void loadDetail(selectedRequestId);
  }, [detail?.request_id, selectedListItem, selectedRequestId]);

  const openTradingAgentsView = (next: TradingAgentsFilters) => {
    const search = buildTradingAgentsSearch(next);
    navigate(search ? `${adminRoute('tradingagents')}?${search}` : adminRoute('tradingagents'), { replace: true });
  };

  const load = async (nextFilters = filters) => {
    setLoading(true);
    try {
      const search = buildTradingAgentsSearch(nextFilters);
      const next = await apiFetch<TradingAgentsConsoleResponse>(
        search ? `/admin-api/tradingagents/analyses?${search}` : '/admin-api/tradingagents/analyses',
      );
      setConsoleData(next);
    } catch (err: any) {
      if (err.message === 'SESSION_EXPIRED') {
        navigate(appRoute('login'));
        return;
      }
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '載入 TradingAgents 控台失敗');
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (requestId: string) => {
    setDetailLoading(true);
    try {
      const next = await apiFetch<TradingAgentsDetailResponse>(`/admin-api/tradingagents/analyses/${encodeURIComponent(requestId)}`);
      setDetail(next.item ?? null);
    } catch (err: any) {
      if (err.message === 'HTTP 404' || err.message === 'Not found') {
        setDetail(null);
        return;
      }
      message.error(err.message || '載入 TradingAgents 詳情失敗');
    } finally {
      setDetailLoading(false);
    }
  };

  const resetManualDraft = () => {
    setManualDraft({
      ...defaultManualDraft,
      selectedAnalysts: consoleData?.runtime.selectedAnalysts ?? [],
    });
  };

  const prefillManualDraft = (
    item: Pick<TradingAgentsAnalysisItem, 'ticker' | 'analysis_date'>,
    analysts?: string[],
    overrides?: Partial<Pick<TradingAgentsManualDraft, 'publishVideo' | 'videoPrivacyStatus' | 'note' | 'debug'>>,
  ) => {
    setManualDraft(prev => ({
      ...prev,
      ticker: item.ticker,
      analysisDate: item.analysis_date,
      runId: '',
      note: overrides?.note ?? '',
      selectedAnalysts: analysts && analysts.length > 0
        ? analysts
        : (consoleData?.runtime.selectedAnalysts ?? prev.selectedAnalysts),
      publishVideo: overrides?.publishVideo ?? prev.publishVideo,
      videoPrivacyStatus: overrides?.videoPrivacyStatus ?? prev.videoPrivacyStatus,
      debug: overrides?.debug ?? false,
    }));
    navigate(`${adminRoute('tradingagents')}#tradingagents-submit`, { replace: true });
  };

  const handleSubmit = async () => {
    const ticker = normalizeTicker(manualDraft.ticker);
    const analysisDate = manualDraft.analysisDate.trim();
    const submitBlockedReason = !consoleData
      ? '正在載入接線資訊'
      : !consoleData.permissions.canSubmit
        ? '目前角色沒有手動送單權限'
        : !consoleData.runtime.storageReady
          ? 'TradingAgents 資料層尚未就緒'
          : !consoleData.runtime.submitReady
            ? 'TradingAgents 服務尚未完成啟用'
            : '';

    if (submitBlockedReason) {
      message.warning(submitBlockedReason);
      return;
    }

    if (!ticker) {
      message.warning('請先輸入股票代碼');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(analysisDate)) {
      message.warning('分析日期請使用 YYYY-MM-DD');
      return;
    }

    setSubmitting(true);
    try {
      const result = await apiFetch<TradingAgentsSubmitResponse>('/admin-api/tradingagents/submit', {
        method: 'POST',
        body: JSON.stringify({
          ticker,
          analysisDate,
          runId: manualDraft.runId.trim() || undefined,
          note: manualDraft.note.trim() || undefined,
          selectedAnalysts: manualDraft.selectedAnalysts,
          publishVideo: manualDraft.publishVideo,
          videoPrivacyStatus: manualDraft.publishVideo ? manualDraft.videoPrivacyStatus : undefined,
          debug: manualDraft.debug,
        }),
      });

      setDetail(buildPendingTradingAgentsDetail(result));
      setSelectedRequestId(result.outcome.requestId);
      setManualDraft(prev => ({
        ...prev,
        ticker,
        runId: '',
      }));

      if (result.outcome.status === 'accepted') {
        message.success(`已送出 ${ticker} 分析請求`);
      } else if (result.outcome.status === 'duplicate') {
        message.info(`已有相同請求，已帶出既有任務 ${result.outcome.requestId}`);
      } else if (result.outcome.status === 'disabled') {
        message.warning(result.outcome.reason || 'TradingAgents 目前未啟用');
      } else {
        message.error(result.outcome.reason || 'TradingAgents 送單失敗');
      }

      await load(filters);
      navigate(`${adminRoute('tradingagents')}#tradingagents-detail`, { replace: true });
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '送出 TradingAgents 分析失敗');
    } finally {
      setSubmitting(false);
    }
  };

  const hasActiveFilters = !sameTradingAgentsFilters(filters, defaultFilters);
  const runtimeStatus = consoleData ? getRuntimeStatusMeta(consoleData.runtime) : null;
  const pendingCount = (consoleData?.summary.queued ?? 0) + (consoleData?.summary.running ?? 0);
  const manualSubmitBlockedReason = !consoleData
    ? '正在載入接線資訊'
    : !consoleData.permissions.canSubmit
      ? '目前角色沒有手動送單權限'
      : !consoleData.runtime.storageReady
        ? 'TradingAgents 資料層尚未就緒'
        : !consoleData.runtime.submitReady
          ? 'TradingAgents 服務尚未完成啟用'
          : '';
  const manualSubmitSummary = manualSubmitBlockedReason || '送單採非同步模式，結果會由 webhook 或 polling 回填到本頁。';

  const metricItems: AdminMetricItem[] = consoleData ? [
    {
      key: 'runtime',
      label: '服務狀態',
      value: runtimeStatus?.label ?? '尚未載入',
      note: runtimeStatus?.note,
      tone: runtimeStatus?.color === 'green' ? 'success' : runtimeStatus?.color === 'red' ? 'danger' : 'warning',
    },
    {
      key: 'provider',
      label: '模型供應商',
      value: consoleData.runtime.llmProvider ?? '未指定',
      note: consoleData.runtime.deepModel
        ? `Deep ${consoleData.runtime.deepModel}`
        : '尚未指定 Deep 模型',
      tone: consoleData.runtime.llmProvider ? 'info' : 'default',
    },
    {
      key: 'pending',
      label: '進行中',
      value: pendingCount,
      note: `排隊 ${consoleData.summary.queued} · 執行 ${consoleData.summary.running}`,
      tone: pendingCount > 0 ? 'warning' : 'default',
    },
    {
      key: 'succeeded',
      label: '成功完成',
      value: consoleData.summary.succeeded,
      note: `失敗 ${consoleData.summary.failed} · 取消 ${consoleData.summary.canceled}`,
      tone: consoleData.summary.succeeded > 0 ? 'success' : 'default',
    },
    {
      key: 'delayed',
      label: '延遲任務',
      value: consoleData.summary.delayed,
      note: consoleData.summary.delayed > 0 ? '建議優先確認 webhook 與 polling' : '目前沒有延遲項目',
      tone: consoleData.summary.delayed > 0 ? 'warning' : 'default',
    },
  ] : [];

  const historySummary = useMemo(
    () => {
      if (!consoleData) return '正在載入任務歷史';
      return [
        `總計 ${consoleData.summary.total} 筆`,
        `本頁 ${consoleData.items.length} 筆`,
        consoleData.hasMore ? '尚有更多結果未載入' : null,
        filters.ticker ? `Ticker：${filters.ticker}` : null,
        filters.delayedOnly ? '僅看延遲項目' : null,
      ].filter(Boolean).join(' · ');
    },
    [consoleData, filters.delayedOnly, filters.ticker],
  );

  const selectedDetailAnalysts = extractSelectedAnalysts(detail?.trigger_context?.selectedAnalysts);
  const detailActionMeta = getFinalActionMeta(detail?.final_action ?? null);
  const detailMarkdownUrl = buildReportMarkdownUrl(detail?.report_uri ?? null);
  const hasRawResultPayload = hasMeaningfulRawPayload(
    detail?.result_payload ?? null,
    detail?.report_uri ?? null,
    detail?.result_uri ?? null,
  );
  const detailEmptyDescription = !selectedListItem && selectedRequestId
    ? '請求已送出，正在等待任務歷史與詳情同步。'
    : '目前查不到這筆請求的詳情。';

  return (
    <AdminPageFrame
      eyebrow="AI 深度研判"
      title="TradingAgents 控台"
      subtitle="把手動送單、接線狀態與結果追蹤集中到同一頁，避免再來回切容器、環境變數與 API。"
      secondaryNav={[
        { key: 'tradingagents-runtime', label: '接線概況', description: '服務、模型與輪詢設定', targetId: 'tradingagents-runtime' },
        { key: 'tradingagents-submit', label: '手動送單', description: '直接送出單一標的分析', targetId: 'tradingagents-submit' },
        { key: 'tradingagents-history', label: '任務歷史', description: '篩選近期請求與狀態', targetId: 'tradingagents-history' },
        { key: 'tradingagents-detail', label: '結果詳情', description: '查看研報入口與回填摘要', targetId: 'tradingagents-detail' },
      ]}
      actions={(
        <Button type="primary" icon={<ReloadOutlined />} onClick={() => void load(filters)}>
          重新整理
        </Button>
      )}
      metrics={loading ? (
        <AdminLoadingState compact tip="正在同步 TradingAgents 狀態與任務紀錄" />
      ) : (
        <AdminMetricGrid compact className="admin-kpi-row--hero" items={metricItems} />
      )}
    >
      <div className="admin-section-stack">
        <AdminPanelSection
          sectionId="tradingagents-runtime"
          title="接線概況"
          note="先確認 service、模型與資料層是否到位，再決定要不要從後台送單。"
          chips={runtimeStatus ? (
            <>
              <Tag color={runtimeStatus.color}>{runtimeStatus.label}</Tag>
              <Tag>{consoleData?.runtime.selectedAnalysts.length ?? 0} 個預設分析代理</Tag>
            </>
          ) : undefined}
        >
          {loading || !consoleData ? (
            <AdminLoadingState tip="正在讀取 TradingAgents 接線資訊" />
          ) : (
            <div className="admin-grid-2">
              <div className="admin-list-block">
                <div className="admin-list-item">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">服務入口</div>
                    <div className="admin-list-item__subtitle">{consoleData.runtime.baseUrl ?? '未設定'}</div>
                    <div className="admin-list-item__note">Auth {consoleData.runtime.authConfigured ? '已設定' : '未設定'} · Webhook Token {consoleData.runtime.webhookConfigured ? '已設定' : '未設定'}</div>
                  </div>
                  <div className="admin-list-item__aside">
                    <Tag color={runtimeStatus?.color}>{runtimeStatus?.label}</Tag>
                  </div>
                </div>

                <div className="admin-list-item">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">模型設定</div>
                    <div className="admin-list-item__subtitle">供應商 {consoleData.runtime.llmProvider ?? '未指定'}</div>
                    <div className="admin-list-item__note">Deep {consoleData.runtime.deepModel ?? '未指定'} · Quick {consoleData.runtime.quickModel ?? '未指定'}</div>
                  </div>
                </div>

                <div className="admin-list-item">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">資料層狀態</div>
                    <div className="admin-list-item__subtitle">{consoleData.runtime.storageReady ? '已就緒' : '未就緒'}</div>
                    <div className="admin-list-item__note">延遲 {consoleData.summary.delayed} 筆 · 總計 {consoleData.summary.total} 筆記錄</div>
                  </div>
                </div>
              </div>

              <div className="admin-list-block">
                <div className="admin-list-item">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">預設分析代理</div>
                    <div className="admin-list-item__chips admin-list-item__chips--offset">
                      {consoleData.runtime.selectedAnalysts.map(analyst => (
                        <span key={analyst} className="mobile-soft-tag mobile-soft-tag--list">{analyst}</span>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="admin-list-item">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">輪詢節奏</div>
                    <div className="admin-list-item__subtitle">每 {Math.round(consoleData.runtime.pollIntervalMs / 1000)} 秒輪詢一次</div>
                    <div className="admin-list-item__note">批次 {consoleData.runtime.pollBatchSize} · drain {Math.round(consoleData.runtime.pollDrainIntervalMs / 1000)} 秒 · 逾時 {consoleData.runtime.pollTimeoutMinutes} 分鐘</div>
                  </div>
                </div>

                <div className="admin-list-item">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">操作權限</div>
                    <div className="admin-list-item__subtitle">{consoleData.permissions.canSubmit ? '可手動送單' : '僅可查看結果'}</div>
                    <div className="admin-list-item__note">如需開放手動送單，請使用具備 backtests:run 能力的後台角色。</div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </AdminPanelSection>

        <AdminPanelSection
          sectionId="tradingagents-submit"
          title="手動送出分析"
          note="預設會沿用目前環境設定的模型與分析代理；若要做單次實驗，可在這裡覆蓋代理組合與 debug。"
          chips={consoleData?.runtime.selectedAnalysts.length ? (
            <Tag color="blue">預設代理 {consoleData.runtime.selectedAnalysts.join(', ')}</Tag>
          ) : undefined}
        >
          {!consoleData ? (
            <AdminLoadingState tip="正在準備送單表單" />
          ) : (
            <AdminFilterBar
              summary={manualSubmitSummary}
              actions={(
                <>
                  <Button onClick={resetManualDraft}>重設表單</Button>
                  <Button type="primary" loading={submitting} disabled={Boolean(manualSubmitBlockedReason)} onClick={() => void handleSubmit()}>
                    送出分析
                  </Button>
                </>
              )}
            >
              <Input
                className="admin-tradingagents-field"
                value={manualDraft.ticker}
                placeholder="股票代碼，例如 NVDA"
                onChange={event => setManualDraft(prev => ({ ...prev, ticker: event.target.value }))}
              />
              <Input
                className="admin-tradingagents-field"
                value={manualDraft.analysisDate}
                placeholder="分析日期 YYYY-MM-DD"
                onChange={event => setManualDraft(prev => ({ ...prev, analysisDate: event.target.value }))}
              />
              <Input
                className="admin-tradingagents-field"
                value={manualDraft.runId}
                placeholder="執行識別，留空自動產生"
                onChange={event => setManualDraft(prev => ({ ...prev, runId: event.target.value }))}
              />
              <Select
                mode="multiple"
                className="admin-tradingagents-field admin-tradingagents-field--wide"
                value={manualDraft.selectedAnalysts}
                options={consoleData.availableAnalysts.map(analyst => ({ label: analyst, value: analyst }))}
                maxTagCount="responsive"
                placeholder="分析代理組合，留空採用預設"
                onChange={value => setManualDraft(prev => ({ ...prev, selectedAnalysts: value }))}
              />
              <Input
                className="admin-tradingagents-field admin-tradingagents-field--wide"
                value={manualDraft.note}
                placeholder="用途說明，例如：盤前人工檢查"
                onChange={event => setManualDraft(prev => ({ ...prev, note: event.target.value }))}
              />
              <Select
                className="admin-tradingagents-field"
                value={manualDraft.videoPrivacyStatus}
                disabled={!manualDraft.publishVideo}
                options={[
                  { label: '公開（Public）', value: 'public' },
                  { label: '不公開連結（Unlisted）', value: 'unlisted' },
                  { label: '私人（Private）', value: 'private' },
                ]}
                onChange={value => setManualDraft(prev => ({
                  ...prev,
                  videoPrivacyStatus: value,
                }))}
              />
              <div className="admin-tradingagents-toggle">
                <span>發布影片</span>
                <Switch
                  checked={manualDraft.publishVideo}
                  onChange={checked => setManualDraft(prev => ({
                    ...prev,
                    publishVideo: checked,
                  }))}
                />
              </div>
              <div className="admin-tradingagents-toggle">
                <span>Debug</span>
                <Switch checked={manualDraft.debug} onChange={checked => setManualDraft(prev => ({ ...prev, debug: checked }))} />
              </div>
            </AdminFilterBar>
          )}
        </AdminPanelSection>

        <AdminPanelSection
          sectionId="tradingagents-history"
          title="任務歷史"
          note="可先用 ticker、狀態或延遲條件縮小範圍，再挑單筆結果往下看 payload。"
          chips={consoleData ? (
            <>
              <Tag color="green">成功 {consoleData.summary.succeeded}</Tag>
              <Tag color="processing">執行中 {consoleData.summary.running}</Tag>
              <Tag color="blue">排隊 {consoleData.summary.queued}</Tag>
              <Tag color="orange">延遲 {consoleData.summary.delayed}</Tag>
            </>
          ) : undefined}
        >
          {!consoleData ? (
            <AdminLoadingState tip="正在載入 TradingAgents 任務歷史" />
          ) : (
            <>
              <AdminFilterBar
                summary={historySummary}
                actions={(
                  <>
                    <Button onClick={() => {
                      setFilters(defaultFilters);
                      openTradingAgentsView(defaultFilters);
                    }}>
                      重設條件
                    </Button>
                    <Button type="primary" onClick={() => openTradingAgentsView(filters)}>
                      套用篩選
                    </Button>
                  </>
                )}
              >
                <Select
                  className="admin-tradingagents-field"
                  value={filters.status}
                  options={[
                    { label: '全部狀態', value: 'all' },
                    { label: '排隊中', value: 'queued' },
                    { label: '執行中', value: 'running' },
                    { label: '已完成', value: 'succeeded' },
                    { label: '失敗', value: 'failed' },
                    { label: '已取消', value: 'canceled' },
                  ]}
                  onChange={value => setFilters(prev => ({ ...prev, status: value }))}
                />
                <Input
                  className="admin-tradingagents-field"
                  value={filters.ticker}
                  placeholder="Ticker，例如 NVDA"
                  onChange={event => setFilters(prev => ({ ...prev, ticker: event.target.value.toUpperCase() }))}
                />
                <Select
                  className="admin-tradingagents-field"
                  value={filters.limit}
                  options={[
                    { label: '20 筆', value: 20 },
                    { label: '50 筆', value: 50 },
                    { label: '100 筆', value: 100 },
                  ]}
                  onChange={value => setFilters(prev => ({ ...prev, limit: Number(value) }))}
                />
                <div className="admin-tradingagents-toggle">
                  <span>僅看延遲</span>
                  <Switch checked={filters.delayedOnly} onChange={checked => setFilters(prev => ({ ...prev, delayedOnly: checked }))} />
                </div>
              </AdminFilterBar>

              {consoleData.items.length === 0 ? (
                <AdminEmptyState
                  description={hasActiveFilters ? '目前篩選條件下沒有符合的 TradingAgents 任務。' : '目前還沒有 TradingAgents 任務紀錄。'}
                />
              ) : (
                <div className="admin-list-block">
                  {consoleData.items.map(item => {
                    const statusMeta = getTradingAgentsStatusMeta(item.tradingagents_status);
                    const actionMeta = getFinalActionMeta(item.final_action);
                    const isSelected = item.request_id === selectedRequestId;

                    return (
                      <div key={item.request_id} className={isSelected ? 'admin-list-item admin-list-item--spotlight' : 'admin-list-item'}>
                        <div className="admin-list-item__copy">
                          <div className="admin-list-item__header">
                            <div className="admin-list-item__copy">
                              <div className="admin-list-item__title">{item.ticker} · {formatTriggerType(item.trigger_type)}</div>
                              <div className="admin-list-item__subtitle">{item.request_id}</div>
                              <div className="admin-list-item__meta">送出 {formatDateTime(item.submitted_at)} · 嘗試 {item.attempt_count} 次 · {formatDuration(item.duration_ms)}</div>
                              {item.decision_summary ? <div className="admin-list-item__note">{item.decision_summary}</div> : null}
                              {!item.decision_summary && item.error_message ? <div className="admin-list-item__note">{item.error_message}</div> : null}
                            </div>

                            <div className="admin-list-item__aside">
                              <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
                              {actionMeta ? <Tag color={actionMeta.color}>{actionMeta.label}</Tag> : null}
                              {item.is_delayed ? <Tag color="orange">延遲</Tag> : null}
                            </div>
                          </div>

                          <div className="admin-list-item__row">
                            <div className="admin-list-item__actions">
                              {item.report_uri ? (
                                <Button size="small" onClick={() => window.open(item.report_uri!, '_blank', 'noopener,noreferrer')}>
                                  英文研報
                                </Button>
                              ) : null}
                              {item.result_uri ? (
                                <Button size="small" onClick={() => window.open(item.result_uri!, '_blank', 'noopener,noreferrer')}>
                                  結果 JSON
                                </Button>
                              ) : null}
                              {item.youtube_url ? (
                                <Button size="small" onClick={() => window.open(item.youtube_url!, '_blank', 'noopener,noreferrer')}>
                                  YouTube
                                </Button>
                              ) : null}
                              <Button size="small" type={isSelected ? 'primary' : 'default'} onClick={() => setSelectedRequestId(item.request_id)}>
                                查看詳情
                              </Button>
                              <Button size="small" onClick={() => prefillManualDraft(item)}>
                                帶回表單
                              </Button>
                            </div>
                            <div className="admin-list-item__note">
                              {item.last_webhook_received_at
                                ? `Webhook ${formatDateTime(item.last_webhook_received_at)}`
                                : item.last_polled_at
                                  ? `最近輪詢 ${formatDateTime(item.last_polled_at)}`
                                  : '尚未收到回填紀錄'}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </AdminPanelSection>

        <AdminPanelSection
          sectionId="tradingagents-detail"
          title="結果詳情"
          note="選一筆任務後，可直接打開英文研報頁，必要時再展開 stock 保留的原始回填資料。"
          actions={selectedRequestId ? (
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadDetail(selectedRequestId)}>
              重新讀取詳情
            </Button>
          ) : undefined}
          chips={detail ? (
            <>
              <Tag color={getTradingAgentsStatusMeta(detail.tradingagents_status).color}>{getTradingAgentsStatusMeta(detail.tradingagents_status).label}</Tag>
              {detailActionMeta ? <Tag color={detailActionMeta.color}>{detailActionMeta.label}</Tag> : null}
            </>
          ) : undefined}
        >
          {!selectedRequestId ? (
            <AdminEmptyState description="請先在上方任務歷史選擇一筆請求。" />
          ) : detailLoading ? (
            <AdminLoadingState tip="正在同步 TradingAgents 詳情" />
          ) : !detail ? (
            <AdminEmptyState description={detailEmptyDescription} />
          ) : (
            <div className="admin-layout admin-layout--stacked">
              <div className="admin-list-block">
                <div className="admin-list-item">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">{detail.ticker} · {detail.request_id}</div>
                    <div className="admin-list-item__subtitle">Job {detail.job_id} · {formatTriggerType(detail.trigger_type)}</div>
                    <div className="admin-list-item__meta">建立 {formatDateTime(detail.created_at)} · 更新 {formatDateTime(detail.updated_at)} · 執行時間 {formatDuration(detail.duration_ms)}</div>
                    {detail.decision_summary ? <div className="admin-list-item__note">{detail.decision_summary}</div> : null}
                    {!detail.decision_summary && detail.error_message ? <div className="admin-list-item__note">{detail.error_message}</div> : null}
                  </div>

                  <div className="admin-list-item__aside">
                    {detail.is_delayed ? <Tag color="orange">延遲</Tag> : null}
                    <Tag>{detail.analysis_date}</Tag>
                  </div>
                </div>

                <div className="admin-list-item">
                  <div className="admin-list-item__row">
                    <div className="admin-list-item__actions">
                        <Button
                          size="small"
                          onClick={() => prefillManualDraft(
                            detail,
                            selectedDetailAnalysts,
                            extractManualDraftOverrides(detail.trigger_context),
                          )}
                        >
                        依此條件重跑
                      </Button>
                    </div>
                    <div className="admin-list-item__note">
                      Started {formatDateTime(detail.started_at)} · Finished {formatDateTime(detail.finished_at)} · Webhook {formatDateTime(detail.last_webhook_received_at)} · Polling {formatDateTime(detail.last_polled_at)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="admin-grid-2 admin-grid-2--balanced">
                <div className="admin-list-block">
                  <div className="admin-list-item">
                    <div className="admin-list-item__copy">
                      <div className="admin-list-item__title">送單上下文</div>
                      <div className="admin-list-item__subtitle">這些資料會在 stock 端建構 request 並送往 TradingAgents 前寫入。</div>
                    </div>
                  </div>
                  <div className="admin-list-item">
                    <pre className="admin-tradingagents-json">{stringifyPayload(detail.trigger_context)}</pre>
                  </div>
                </div>

                <div className="admin-list-block">
                  <div className="admin-list-item">
                    <div className="admin-list-item__copy">
                      <div className="admin-list-item__title">研報與結果入口</div>
                      <div className="admin-list-item__subtitle">營運先看瀏覽器友好的英文研報；只有程序端需要原始 markdown 時，再走 markdown 入口。</div>
                    </div>
                  </div>
                  <div className="admin-list-item">
                    <div className="admin-tradingagents-link-grid">
                      <div className="admin-list-item__actions">
                        {detail.report_uri ? (
                          <Button type="primary" size="small" onClick={() => window.open(detail.report_uri!, '_blank', 'noopener,noreferrer')}>
                            打開英文研報
                          </Button>
                        ) : null}
                        {detail.result_uri ? (
                          <Button size="small" onClick={() => window.open(detail.result_uri!, '_blank', 'noopener,noreferrer')}>
                            查看結構化結果
                          </Button>
                        ) : null}
                        {detail.youtube_url ? (
                          <Button size="small" onClick={() => window.open(detail.youtube_url!, '_blank', 'noopener,noreferrer')}>
                            打開 YouTube 影片
                          </Button>
                        ) : null}
                      </div>
                      <div className="admin-tradingagents-link-note">
                        <div><strong>Report URI</strong>：{detail.report_uri ?? '尚未提供'}</div>
                        <div><strong>Result URI</strong>：{detail.result_uri ?? '尚未提供'}</div>
                        <div><strong>YouTube Video ID</strong>：{detail.youtube_video_id ?? '尚未提供'}</div>
                        <div><strong>YouTube URL</strong>：{detail.youtube_url ?? '尚未提供'}</div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {(detailMarkdownUrl || hasRawResultPayload || detail.result_payload) ? (
                <details className="admin-tradingagents-collapsible">
                  <summary className="admin-tradingagents-collapsible__summary">原始資料與 Markdown 入口</summary>
                  <div className="admin-tradingagents-collapsible__body">
                    {detailMarkdownUrl ? (
                      <div className="admin-list-item__actions admin-tradingagents-link-actions">
                        <Button size="small" onClick={() => window.open(detailMarkdownUrl, '_blank', 'noopener,noreferrer')}>
                          打開 Markdown 原文
                        </Button>
                      </div>
                    ) : null}
                    {hasRawResultPayload ? (
                      <pre className="admin-tradingagents-json">{stringifyPayload(detail.result_payload)}</pre>
                    ) : (
                      <div className="admin-tradingagents-link-note">目前 stock 側未保留大段原始 payload，請優先使用上方英文研報頁或結構化結果入口。</div>
                    )}
                  </div>
                </details>
              ) : null}
            </div>
          )}
        </AdminPanelSection>
      </div>
    </AdminPageFrame>
  );
}