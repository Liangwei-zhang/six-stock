import React, { useEffect, useMemo, useState } from 'react';
import { Button, Input, Select, Switch, Tag, message } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { AdminEmptyState, AdminFilterBar, AdminLoadingState, AdminMetricGrid, AdminPanelSection } from '../components/AdminContent';
import type { AdminMetricItem } from '../components/AdminContent';
import { AdminPageFrame } from '../components/AdminPageFrame';
import { useApi, useAuth } from '../../../hooks/useAuth';
import { adminRoute, appRoute } from '../../../routes';

// 分發頁的分段導航修補歷程保留於 scripts/frontend-fix-history/fix-dist.cjs。

type DistributionProvider = 'all' | 'webpush' | 'fcm' | 'apns';
type DistributionDeviceState = 'all' | 'active' | 'dormant';
type ReceiptFollowUpStatus = 'pending' | 'claimed';
type RuntimeWorkerKey = 'scanner' | 'message_worker' | 'receipt_escalation_worker';
type RuntimeWorkerHealth = 'healthy' | 'stale' | 'missing';

interface ManualMessageDraft {
  targetUserQuery: string;
  targetDeviceId: string;
  symbol: string;
  score: string;
  price: string;
  title: string;
  body: string;
  url: string;
  storeInApp: boolean;
  deliverPush: boolean;
}

function normalizeManualStockSymbol(value: string): string {
  return value.trim().toUpperCase() || 'NVDA';
}

function formatManualStockScore(value: string): string {
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed)) return value.trim() || '92';
  return String(Math.round(parsed));
}

function formatManualStockPrice(value: string): string {
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed)) return value.trim() || '950.25';
  return parsed.toFixed(2);
}

function buildManualStockCopy(symbolInput: string, scoreInput: string, priceInput: string) {
  const symbol = normalizeManualStockSymbol(symbolInput);
  const score = formatManualStockScore(scoreInput);
  const price = formatManualStockPrice(priceInput);

  return {
    title: `买入讯号：${symbol}`,
    body: `${symbol} 目前评分 ${score}/100，价格 $${price}。这是一则由管理后台送出的手动测试讯息。`,
  };
}

const defaultManualMessageDraft: ManualMessageDraft = {
  targetUserQuery: '',
  targetDeviceId: '',
  symbol: 'NVDA',
  score: '92',
  price: '950.25',
  ...buildManualStockCopy('NVDA', '92', '950.25'),
  url: '/app/notifications',
  storeInApp: true,
  deliverPush: true,
};

const receiptFollowUpStatusMeta: Record<ReceiptFollowUpStatus, { label: string; color: string }> = {
  pending: { label: '待人工跟进', color: 'orange' },
  claimed: { label: '已认领跟进', color: 'blue' },
};

const providerColorMap: Record<Exclude<DistributionProvider, 'all'>, string> = {
  webpush: 'blue',
  fcm: 'green',
  apns: 'purple',
};

const runtimeWorkerMeta: Record<RuntimeWorkerKey, { label: string; shortLabel: string }> = {
  scanner: { label: '市场扫描器', shortLabel: '扫描器' },
  message_worker: { label: '讯息分发 Worker', shortLabel: '分发' },
  receipt_escalation_worker: { label: '回执升级 Worker', shortLabel: '升级' },
};

const runtimeHealthMeta: Record<RuntimeWorkerHealth, { label: string; color: string }> = {
  healthy: { label: '正常', color: 'green' },
  stale: { label: '延迟', color: 'orange' },
  missing: { label: '缺失', color: 'red' },
};

const runtimeStateMeta: Record<'starting' | 'idle' | 'processing' | 'error' | 'stopping', string> = {
  starting: '启动中',
  idle: '待命',
  processing: '执行中',
  error: '错误',
  stopping: '停止中',
};

function formatRuntimeAge(ageMs: number | null): string {
  if (ageMs === null) return '无数据';
  if (ageMs < 1000) return `${ageMs} ms`;
  if (ageMs < 60_000) return `${(ageMs / 1000).toFixed(1)} 秒前`;
  return `${(ageMs / 60_000).toFixed(1)} 分钟前`;
}

const defaultFilters = {
  provider: 'all' as DistributionProvider,
  state: 'all' as DistributionDeviceState,
  query: '',
  limit: 60,
};

type DistributionFilters = typeof defaultFilters;

function parseDistributionLimit(value: string | null, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) return fallback;
  return parsed;
}

function isDistributionProvider(value: string | null): value is DistributionProvider {
  return value === 'all' || value === 'webpush' || value === 'fcm' || value === 'apns';
}

function isDistributionState(value: string | null): value is DistributionDeviceState {
  return value === 'all' || value === 'active' || value === 'dormant';
}

function parseDistributionFilters(search: string): DistributionFilters {
  const params = new URLSearchParams(search);
  const providerParam = params.get('provider');
  const stateParam = params.get('state');

  const provider: DistributionProvider = isDistributionProvider(providerParam)
    ? providerParam
    : defaultFilters.provider;
  const state: DistributionDeviceState = isDistributionState(stateParam)
    ? stateParam
    : defaultFilters.state;

  return {
    provider,
    state,
    query: params.get('query')?.trim() ?? defaultFilters.query,
    limit: parseDistributionLimit(params.get('limit'), defaultFilters.limit),
  };
}

function sameDistributionFilters(
  left: DistributionFilters,
  right: DistributionFilters,
): boolean {
  return left.provider === right.provider
    && left.state === right.state
    && left.query === right.query
    && left.limit === right.limit;
}

function buildDistributionSearch(filters: DistributionFilters): string {
  const params = new URLSearchParams();
  if (filters.provider !== defaultFilters.provider) params.set('provider', filters.provider);
  if (filters.state !== defaultFilters.state) params.set('state', filters.state);
  if (filters.query.trim()) params.set('query', filters.query.trim());
  if (filters.limit !== defaultFilters.limit) params.set('limit', String(filters.limit));
  return params.toString();
}

interface AdminDistributionResponse {
  runtime: {
    appUrl: string;
    messageOutboxMode: 'off' | 'shadow' | 'active';
    webPushConfigured: boolean;
    webPushSubject: string;
    emailProvider: 'none' | 'ses' | 'resend';
    workers: Record<RuntimeWorkerKey, {
      worker: RuntimeWorkerKey;
      health: RuntimeWorkerHealth;
      state: 'starting' | 'idle' | 'processing' | 'error' | 'stopping' | null;
      workerId: string | null;
      lastSeenAt: string | null;
      lastStartedAt: string | null;
      lastFinishedAt: string | null;
      lastDurationMs: number | null;
      pollIntervalMs: number | null;
      consecutiveErrors: number;
      lastError: string | null;
      ageMs: number | null;
      staleAfterMs: number;
      details: Record<string, unknown> | null;
    }>;
  };
  summary: {
    outboxPending: number;
    outboxProcessing: number;
    outboxFailed: number;
    outboxProcessed24h: number;
    outboxStaleLocks: number;
    receiptPendingAck: number;
    receiptOverdueAck: number;
    receiptAcknowledged24h: number;
    receiptManualFollowUpPending: number;
    receiptManualFollowUpClaimed: number;
    pushActiveDevices: number;
    pushActiveUsers: number;
    pushDormantDevices: number;
    pushWebpushDevices: number;
    pushFcmDevices: number;
    pushApnsDevices: number;
    pendingEmails: number;
    failedEmails: number;
  };
  filters: typeof defaultFilters;
  devices: {
    total: number;
    hasMore?: boolean;
    items: Array<{
      id: string;
      userId: string;
      userEmail: string | null;
      userName: string | null;
      deviceId: string;
      provider: Exclude<DistributionProvider, 'all'>;
      userAgent: string | null;
      locale: string | null;
      timezone: string | null;
      lastSeenAt: string;
      createdAt: string;
      isDormant: boolean;
    }>;
  };
  recentOutboxFailures: Array<{
    id: string;
    sourceSystem: string;
    userEmail: string | null;
    channels: string[];
    attempts: number;
    lastError: string | null;
    createdAt: string;
  }>;
  recentReceiptFollowUps: Array<{
    id: string;
    userId: string;
    userEmail: string | null;
    userName: string | null;
    sourceSystem: string;
    messageType: string;
    ackDeadlineAt: string | null;
    createdAt: string;
    tradeId: string | null;
    escalationLevel: number;
    lastDeliveryStatus: string;
    lastDeliveryChannel: string | null;
    followUpStatus: ReceiptFollowUpStatus;
    followUpAssignee: string | null;
    followUpClaimedAt: string | null;
    followUpNote: string | null;
  }>;
  generatedAt: string;
}

function formatLoadedDeviceLabel(count: number, hasMore: boolean): string {
  return hasMore ? `已加载 ${count} 台，尚有更多` : `已加载 ${count} 台`;
}

interface AdminManualMessageResponse {
  targetUser: {
    id: string;
    email: string;
    name: string | null;
  };
  targetDeviceId: string | null;
  receiptId: string | null;
  channels: string[];
  linkUrl: string;
  inApp: {
    stored: boolean;
    notificationId: string | null;
  };
  push: {
    requested: boolean;
    status: 'disabled' | 'skipped' | 'sent' | 'failed';
    subscriptionCount: number;
    deliveredCount: number;
    invalidatedCount: number;
    errors: string[];
  };
}

export default function AdminDistributionPage() {
  const location = useLocation();
  const { hash } = location;
  const currentTab = hash ? hash.slice(1) : 'distribution-runtime';
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<AdminDistributionResponse | null>(null);
  const [filters, setFilters] = useState(defaultFilters);
  const [manualMessageDraft, setManualMessageDraft] = useState<ManualMessageDraft>(defaultManualMessageDraft);
  const [manualSending, setManualSending] = useState(false);
  const distributionState = useMemo(() => parseDistributionFilters(location.search), [location.search]);

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }
    if (!sameDistributionFilters(filters, distributionState)) {
      setFilters(distributionState);
    }
    void load(distributionState);
  }, [user, navigate, distributionState]);

  const openDistributionView = (next: DistributionFilters) => {
    const search = buildDistributionSearch(next);
    navigate(search ? `${adminRoute('distribution')}?${search}` : adminRoute('distribution'), { replace: true });
  };

  const openTaskCenter = (paramsInput: Record<string, string | number | boolean | undefined>) => {
    const params = new URLSearchParams();
    Object.entries(paramsInput).forEach(([key, value]) => {
      if (value === undefined || value === '') return;
      params.set(key, String(value));
    });
    const query = params.toString();
    navigate(query ? `${adminRoute('tasks')}?${query}` : adminRoute('tasks'));
  };

  const openAuditLog = (paramsInput: Record<string, string | number | boolean | undefined>) => {
    const params = new URLSearchParams();
    Object.entries(paramsInput).forEach(([key, value]) => {
      if (value === undefined || value === '') return;
      params.set(key, String(value));
    });
    const query = params.toString();
    navigate(query ? `${adminRoute('audit')}?${query}` : adminRoute('audit'));
  };

  const load = async (nextFilters = filters) => {
    setLoading(true);
    try {
      const search = buildDistributionSearch(nextFilters);
      const next = await apiFetch<AdminDistributionResponse>(search ? `/admin-api/distribution?${search}` : '/admin-api/distribution');
      setData(next);
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '加载分发平台失败');
    } finally {
      setLoading(false);
    }
  };

  const handlePrefillManualRecipient = (item: AdminDistributionResponse['devices']['items'][number]) => {
    setManualMessageDraft(prev => ({
      ...prev,
      targetUserQuery: item.userEmail?.trim() || item.userId,
      targetDeviceId: item.deviceId,
    }));
  };

  const handleManualStockFieldChange = (
    field: 'symbol' | 'score' | 'price',
    value: string,
  ) => {
    setManualMessageDraft(prev => {
      const next = { ...prev, [field]: value };
      return {
        ...next,
        ...buildManualStockCopy(next.symbol, next.score, next.price),
      };
    });
  };

  const handleSendManualMessage = async () => {
    const targetUserQuery = manualMessageDraft.targetUserQuery.trim();
    const targetDeviceId = manualMessageDraft.targetDeviceId.trim();
    const title = manualMessageDraft.title.trim();
    const body = manualMessageDraft.body.trim();
    const url = manualMessageDraft.url.trim();

    if (!targetUserQuery) {
      message.warning('请先输入目标用户的 Email 或 UUID');
      return;
    }

    if (!title || !body) {
      message.warning('请补齐通知标题与内容');
      return;
    }
    if (!manualMessageDraft.storeInApp && !manualMessageDraft.deliverPush) {
      message.warning('至少需要启用站内通知或 Push 其中一个通道');
      return;
    }

    setManualSending(true);
    try {
      const result = await apiFetch<AdminManualMessageResponse>('/admin-api/distribution/manual-message', {
        method: 'POST',
        body: JSON.stringify({
          targetUserQuery,
          targetDeviceId: targetDeviceId || undefined,
          title,
          body,
          url,
          storeInApp: manualMessageDraft.storeInApp,
          deliverPush: manualMessageDraft.deliverPush,
        }),
      });

      setManualMessageDraft(prev => ({
        ...prev,
        targetUserQuery: result.targetUser.email || result.targetUser.id,
        targetDeviceId: result.targetDeviceId || prev.targetDeviceId,
      }));

      if (result.push.requested) {
        const firstPushError = result.push.errors[0] ?? '';
        const pushSubscriptionExpired = result.push.invalidatedCount > 0
          || /unsubscribed or expired/i.test(firstPushError);

        if (result.push.deliveredCount > 0) {
          if (result.push.errors.length > 0) {
            message.warning(
              `已送出给 ${result.targetUser.email}，Push 成功送达 ${result.push.deliveredCount} 台设备，但有 ${Math.max(result.push.invalidatedCount, result.push.errors.length)} 台设备失效或未送达。若目标是手机，请先在手机重新启用推送后再试。`,
            );
          } else {
            message.success(`已送出给 ${result.targetUser.email}，Push 成功送达 ${result.push.deliveredCount} 台设备`);
          }
        } else if (pushSubscriptionExpired) {
          message.error(
            `已写入站内通知，但 ${result.targetUser.email} 的手机 Push 订阅已失效。请先回到手机重新启用推送，再重试管理后台发送。`,
          );
        } else {
          message.warning(
            `已写入站内通知，但 Push 未送达：${result.push.errors[0] ?? '请检查目标用户是否有有效设备'}`,
          );
        }
      } else {
        message.success(`已写入站内通知给 ${result.targetUser.email}`);
      }

      void load(filters);
    } catch (err: any) {
      message.error(err.message || '发送手动讯息失败');
    } finally {
      setManualSending(false);
    }
  };

  const runtimeModeMeta = data?.runtime.messageOutboxMode === 'active'
    ? { label: 'ACTIVE', note: '正式由 message worker 承接异步分发', color: 'green' }
    : data?.runtime.messageOutboxMode === 'shadow'
      ? { label: 'SHADOW', note: '镜像写入 outbox，但正式通道仍以旧链路为主', color: 'gold' }
      : { label: 'OFF', note: 'Outbox 只保留站内 / 邮件原始链路', color: 'default' };

  const frameMetricItems: AdminMetricItem[] = data ? [
    {
      key: 'generated-at',
      label: '快照时间',
      value: new Date(data.generatedAt).toLocaleTimeString('zh-CN'),
      note: '目前画面显示的统计时间点',
    },
    {
      key: 'outbox-mode',
      label: 'Outbox 模式',
      value: runtimeModeMeta.label,
      note: runtimeModeMeta.note,
      tone: data.runtime.messageOutboxMode === 'active'
        ? 'success'
        : data.runtime.messageOutboxMode === 'shadow'
          ? 'warning'
          : 'info',
    },
    {
      key: 'active-devices',
      label: '活跃设备',
      value: data.summary.pushActiveDevices,
      note: `活跃用户 ${data.summary.pushActiveUsers}`,
    },
    {
      key: 'manual-follow-up',
      label: '人工跟进',
      value: data.summary.receiptManualFollowUpPending,
      note: `已认领 ${data.summary.receiptManualFollowUpClaimed}`,
      tone: data.summary.receiptManualFollowUpPending > 0 ? 'warning' : 'default',
    },
  ] : [];

  const summaryMetricItems: AdminMetricItem[] = data ? [
    {
      key: 'outbox-pending',
      label: 'Outbox 待处理',
      value: data.summary.outboxPending,
      note: `处理中 ${data.summary.outboxProcessing} · 陈旧锁 ${data.summary.outboxStaleLocks}`,
      tone: data.summary.outboxPending > 0 || data.summary.outboxStaleLocks > 0 ? 'warning' : 'default',
    },
    {
      key: 'outbox-processed',
      label: '24h 已处理',
      value: data.summary.outboxProcessed24h,
      note: `失败 ${data.summary.outboxFailed} · 待发邮件 ${data.summary.pendingEmails}`,
      tone: data.summary.outboxFailed > 0 ? 'warning' : 'success',
    },
    {
      key: 'push-devices',
      label: 'Push 设备覆盖',
      value: data.summary.pushActiveDevices,
      note: `活跃用户 ${data.summary.pushActiveUsers} · 沉睡设备 ${data.summary.pushDormantDevices}`,
    },
    {
      key: 'receipts',
      label: '待确认回执',
      value: data.summary.receiptPendingAck,
      note: `超时 ${data.summary.receiptOverdueAck} · 24h 已确认 ${data.summary.receiptAcknowledged24h}`,
      tone: data.summary.receiptOverdueAck > 0 ? 'warning' : 'default',
    },
    {
      key: 'manual-follow-up-summary',
      label: '人工跟进',
      value: data.summary.receiptManualFollowUpPending,
      note: `已认领 ${data.summary.receiptManualFollowUpClaimed} · 可直接跳任务中心处理`,
      tone: data.summary.receiptManualFollowUpPending > 0 ? 'warning' : 'default',
    },
    {
      key: 'provider-distribution',
      label: 'Provider 分布',
      value: data.summary.pushWebpushDevices,
      note: `Web Push · FCM ${data.summary.pushFcmDevices} · APNs ${data.summary.pushApnsDevices}`,
      tone: 'info',
    },
  ] : [];

  return (
    <AdminPageFrame
      eyebrow="讯息分发"
      title="讯息分发平台"
      subtitle="把 Outbox、回执、Push 设备与邮件兜底收敛在同一个工作面，让分发链路能被快速定位、验证与回放。"
      secondaryNav={[
        { key: 'distribution-runtime', label: '运行态配置', description: 'worker、通道与入口状态', targetId: 'distribution-runtime' },
        { key: 'distribution-summary', label: '分发总览', description: '排队、失败与设备压力', targetId: 'distribution-summary' },
        { key: 'distribution-manual', label: '手动测试', description: '指定用户即时验证推送', targetId: 'distribution-manual' },
        { key: 'distribution-devices', label: 'Push 设备', description: '设备注册表与活跃度筛选', targetId: 'distribution-devices' },
        { key: 'distribution-outbox', label: 'Outbox 异常', description: '最近失败任务与重试定位', targetId: 'distribution-outbox' },
        { key: 'distribution-receipts', label: '人工回执', description: '待跟进与已认领回执', targetId: 'distribution-receipts' },
      ]}
      actions={<Button type="primary" icon={<ReloadOutlined />} onClick={() => void load(filters)}>刷新</Button>}
      metrics={data?.generatedAt ? (
        <AdminMetricGrid
          compact
          items={frameMetricItems}
        />
      ) : null}
    >
      {loading || !data ? (
        <AdminLoadingState tip="加载分发平台数据中" />
      ) : (
        <div className="admin-section-stack">
          <AdminPanelSection
            sectionId="distribution-runtime"
            title="运行态与通道配置"
            note="先确认模式、Push 金钥与邮件兜底是否就绪，再决定要不要把 message worker 切到 active。"
            actions={(
              <>
                <Button size="small" onClick={() => openTaskCenter({ focus: 'outbox', outboxStatus: 'all', outboxLimit: 60 })}>
                  打开 Outbox 任务
                </Button>
                <Button size="small" onClick={() => openTaskCenter({ focus: 'receipts', receiptStatus: 'all', receiptLimit: 60 })}>
                  打开回执任务
                </Button>
              </>
            )}
          >
            <div className="admin-runtime-grid">
              <div className="admin-runtime-card">
                <div className="admin-kpi-label">Outbox 模式</div>
                <div className="admin-runtime-card__value">{runtimeModeMeta.label}</div>
                <div className="admin-summary-note">{runtimeModeMeta.note}</div>
              </div>
              <div className="admin-runtime-card">
                <div className="admin-kpi-label">Web Push 金钥</div>
                <div className="admin-runtime-card__value">{data.runtime.webPushConfigured ? '已配置' : '未配置'}</div>
                <div className="admin-summary-note admin-mono-text">{data.runtime.webPushSubject}</div>
              </div>
              <div className="admin-runtime-card">
                <div className="admin-kpi-label">邮件兜底</div>
                <div className="admin-runtime-card__value">{String(data.runtime.emailProvider).toUpperCase()}</div>
                <div className="admin-summary-note">当 Push 不可用时，回退到 email_queue 的可用通道</div>
              </div>
              <div className="admin-runtime-card">
                <div className="admin-kpi-label">对外入口</div>
                <div className="admin-runtime-card__value">/app</div>
                <div className="admin-summary-note admin-mono-text">{data.runtime.appUrl}</div>
              </div>
            </div>

            <div className="admin-worker-grid">
              {(['scanner', 'message_worker', 'receipt_escalation_worker'] as RuntimeWorkerKey[]).map((workerKey) => {
                const runtime = data.runtime.workers[workerKey];
                const health = runtimeHealthMeta[runtime.health];
                const stateLabel = runtime.state ? runtimeStateMeta[runtime.state] : '未知';

                return (
                  <div key={workerKey} className={`admin-worker-card admin-worker-card--${runtime.health}`}>
                    <div className="admin-list-item__header">
                      <div>
                        <div className="admin-kpi-label">{runtimeWorkerMeta[workerKey].label}</div>
                        <div className="admin-runtime-card__value">{stateLabel}</div>
                      </div>
                      <Tag color={health.color}>{health.label}</Tag>
                    </div>
                    <div className="admin-task-note">{runtimeWorkerMeta[workerKey].shortLabel} · 最近心跳 {formatRuntimeAge(runtime.ageMs)}</div>
                    <div className="admin-task-note">{runtime.lastDurationMs === null ? '最近耗时无数据' : `最近耗时 ${runtime.lastDurationMs} ms`} · 连续错误 {runtime.consecutiveErrors}</div>
                    {runtime.lastError ? <div className="admin-task-note admin-task-note--danger">{runtime.lastError}</div> : null}
                  </div>
                );
              })}
            </div>
          </AdminPanelSection>

          <AdminPanelSection
            sectionId="distribution-summary"
            title="分发总览"
            note="把排队、失败、沉睡设备与人工跟进压力放在同一视图里，便于快速判断链路瓶颈。"
          >
            <AdminMetricGrid items={summaryMetricItems} />
          </AdminPanelSection>

          <AdminPanelSection
            sectionId="distribution-manual"
            title="手动发送测试讯息"
            note="直接指定一位用户，立即写入站内通知并尝试发送 Push。这条测试链路不依赖 Outbox 模式，适合手动验证推送文案与设备效果。"
            chips={<span className="mobile-soft-tag mobile-soft-tag--list">预设文案模拟股票买入通知</span>}
          >
            <div className="admin-manual-compose">
              <div className="admin-manual-compose__full">
                <Input
                  value={manualMessageDraft.targetUserQuery}
                  placeholder="目标用户 Email 或 UUID"
                  onChange={event => setManualMessageDraft(prev => ({ ...prev, targetUserQuery: event.target.value }))}
                />
              </div>
              <div className="admin-manual-compose__full">
                <Input
                  value={manualMessageDraft.targetDeviceId}
                  placeholder="可选：锁定单一 deviceId；留空则发给该用户所有有效设备"
                  onChange={event => setManualMessageDraft(prev => ({ ...prev, targetDeviceId: event.target.value }))}
                />
              </div>
              <Input
                value={manualMessageDraft.symbol}
                placeholder="股票代码，例如 NVDA"
                onChange={event => handleManualStockFieldChange('symbol', event.target.value)}
              />
              <Input
                value={manualMessageDraft.score}
                placeholder="分数，例如 92"
                inputMode="numeric"
                onChange={event => handleManualStockFieldChange('score', event.target.value)}
              />
              <Input
                value={manualMessageDraft.price}
                placeholder="价格，例如 950.25"
                inputMode="decimal"
                onChange={event => handleManualStockFieldChange('price', event.target.value)}
              />
              <div className="admin-manual-compose__full admin-task-note">
                修改股票代码、分数或价格时，标题和内容会自动更新成标准股票提示文案；之后仍可手动微调。
              </div>
              <Input
                value={manualMessageDraft.title}
                placeholder="通知标题"
                className="admin-manual-compose__full"
                onChange={event => setManualMessageDraft(prev => ({ ...prev, title: event.target.value }))}
              />
              <div className="admin-manual-compose__full">
                <Input.TextArea
                  rows={4}
                  value={manualMessageDraft.body}
                  placeholder="通知内容"
                  onChange={event => setManualMessageDraft(prev => ({ ...prev, body: event.target.value }))}
                />
              </div>
              <div className="admin-manual-compose__full">
                <Input
                  value={manualMessageDraft.url}
                  placeholder="点击通知后跳转路径，预设 /app/notifications"
                  onChange={event => setManualMessageDraft(prev => ({ ...prev, url: event.target.value }))}
                />
              </div>
              <div className="admin-manual-compose__full admin-manual-compose__toggles">
                <div className="admin-manual-compose__toggle">
                  <span>同步写入站内通知</span>
                  <Switch
                    checked={manualMessageDraft.storeInApp}
                    onChange={checked => setManualMessageDraft(prev => ({ ...prev, storeInApp: checked }))}
                  />
                </div>
                <div className="admin-manual-compose__toggle">
                  <span>立即发送 Push</span>
                  <Switch
                    checked={manualMessageDraft.deliverPush}
                    onChange={checked => setManualMessageDraft(prev => ({ ...prev, deliverPush: checked }))}
                  />
                </div>
              </div>
              <div className="admin-manual-compose__full admin-manual-compose__actions">
                <div className="admin-task-note">可先在下方 Push 设备注册表点「带入手动发送」，把 deviceId 一起带入，直接只测这台手机。</div>
                <Button type="primary" loading={manualSending} onClick={handleSendManualMessage}>
                  发送测试讯息
                </Button>
              </div>
            </div>
          </AdminPanelSection>

          <div className="admin-section-stack">
            <AdminPanelSection
              sectionId="distribution-devices"
              title="Push 设备注册表"
              note="按 provider、活跃程度与关键字检索目前仍有效的设备绑定。"
              chips={(
                <>
                  <span className="mobile-soft-tag mobile-soft-tag--list">{formatLoadedDeviceLabel(data.devices.items.length, Boolean(data.devices.hasMore))}</span>
                  <span className="mobile-soft-tag mobile-soft-tag--list">Web Push {data.summary.pushWebpushDevices}</span>
                  <span className="mobile-soft-tag mobile-soft-tag--list">Dormant {data.summary.pushDormantDevices}</span>
                </>
              )}
            >
              <AdminFilterBar
                summary="筛选条件会同步写回网址，方便直接回到相同设备视图或贴给其他管理员复查。"
                actions={<Button type="primary" onClick={() => openDistributionView(filters)}>查询设备</Button>}
              >
                <Select
                  value={filters.provider}
                  options={[
                    { label: '全部 Provider', value: 'all' },
                    { label: 'Web Push', value: 'webpush' },
                    { label: 'FCM', value: 'fcm' },
                    { label: 'APNs', value: 'apns' },
                  ]}
                  onChange={value => setFilters(prev => ({ ...prev, provider: value }))}
                />
                <Select
                  value={filters.state}
                  options={[
                    { label: '全部设备', value: 'all' },
                    { label: '近 30 天活跃', value: 'active' },
                    { label: '沉睡设备', value: 'dormant' },
                  ]}
                  onChange={value => setFilters(prev => ({ ...prev, state: value }))}
                />
                <Input
                  placeholder="设备 ID / 用户 / UA 关键字"
                  value={filters.query}
                  onChange={event => setFilters(prev => ({ ...prev, query: event.target.value }))}
                />
                <Select
                  value={filters.limit}
                  options={[
                    { label: '20 条', value: 20 },
                    { label: '60 条', value: 60 },
                    { label: '120 条', value: 120 },
                  ]}
                  onChange={value => setFilters(prev => ({ ...prev, limit: value }))}
                />
              </AdminFilterBar>

              {data.devices.items.length === 0 ? (
                <AdminEmptyState description="目前筛选条件下没有有效设备" />
              ) : (
                <div className="admin-list-block">
                  {data.devices.items.map(item => (
                    <div key={item.id} className="admin-list-item">
                      <div className="admin-list-item__header">
                        <div className="admin-list-item__copy">
                          <div className="admin-list-item__title">{item.userName || item.userEmail || item.userId}</div>
                          <div className="admin-list-item__subtitle">{item.userEmail ?? item.userId}</div>
                        </div>
                        <div className="admin-list-item__aside">
                          <Tag color={providerColorMap[item.provider]}>{item.provider}</Tag>
                          <Tag color={item.isDormant ? 'orange' : 'green'}>{item.isDormant ? '沉睡' : '活跃'}</Tag>
                          {item.locale ? <Tag>{item.locale}</Tag> : null}
                        </div>
                      </div>
                      <div className="admin-task-note admin-mono-text">device {item.deviceId}</div>
                      <div className="admin-task-note">
                        最近同步 {new Date(item.lastSeenAt).toLocaleString()} · 建立 {new Date(item.createdAt).toLocaleString()}
                      </div>
                      {item.timezone ? <div className="admin-task-note">时区 {item.timezone}</div> : null}
                      {item.userAgent ? <div className="admin-task-note admin-mono-text">{item.userAgent}</div> : null}
                      <div className="admin-device-meta">
                        <Button size="small" onClick={() => handlePrefillManualRecipient(item)}>
                          带入手动发送
                        </Button>
                        <Button size="small" onClick={() => navigate(adminRoute(`users/${item.userId}`))}>
                          打开用户详情
                        </Button>
                        <Button
                          size="small"
                          onClick={() => openTaskCenter({
                            focus: 'receipts',
                            receiptStatus: item.isDormant ? 'overdue' : 'all',
                            receiptUserQuery: item.userEmail ?? item.userName ?? undefined,
                            receiptLimit: 60,
                          })}
                        >
                          查看相关回执
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </AdminPanelSection>

            <div className="admin-section-stack">
              <AdminPanelSection
                sectionId="distribution-outbox"
                title="最近失败的 Outbox 任务"
                note="先看错误样本，再决定是重试、释放陈旧锁，还是回检 Web Push / 邮件配置。"
                actions={(
                  <Button size="small" onClick={() => openTaskCenter({ focus: 'outbox', outboxStatus: 'failed', outboxLimit: 60 })}>
                    打开失败队列
                  </Button>
                )}
              >
                {data.recentOutboxFailures.length === 0 ? (
                  <AdminEmptyState compact description="目前没有失败样本" />
                ) : (
                  <div className="admin-list-block">
                    {data.recentOutboxFailures.map(item => (
                      <div key={item.id} className="admin-list-item">
                        <div className="admin-list-item__header">
                          <div className="admin-list-item__copy">
                            <div className="admin-list-item__title">#{item.id} · {item.sourceSystem}</div>
                            <div className="admin-list-item__subtitle">{item.userEmail ?? '未知用户'} · {new Date(item.createdAt).toLocaleString()}</div>
                          </div>
                          <div className="admin-list-item__aside">
                            <Tag color={item.channels.includes('push') ? 'blue' : 'default'}>{item.channels.join(', ') || 'none'}</Tag>
                          </div>
                        </div>
                        <div className="admin-task-note">尝试 {item.attempts} 次</div>
                        <div className="admin-task-note">{item.lastError ?? 'unknown-error'}</div>
                        <div className="admin-device-meta">
                          <Button size="small" onClick={() => openAuditLog({ targetType: 'message_outbox', targetIdQuery: item.id, limit: 120 })}>
                            查看审计
                          </Button>
                          <Button
                            size="small"
                            onClick={() => openTaskCenter({
                              focus: 'outbox',
                              outboxStatus: 'failed',
                              outboxErrorQuery: item.lastError ?? undefined,
                              outboxLimit: 60,
                            })}
                          >
                            在任务中心定位
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </AdminPanelSection>

              <AdminPanelSection
                sectionId="distribution-receipts"
                title="最近人工跟进回执"
                note="聚焦待处理与已认领中的关键回执，快速跳到任务中心或审计页继续处理。"
                actions={(
                  <Button size="small" onClick={() => openTaskCenter({ focus: 'receipts', receiptStatus: 'all', receiptFollowUpStatus: 'all', receiptLimit: 60 })}>
                    打开跟进队列
                  </Button>
                )}
              >
                {data.recentReceiptFollowUps.length === 0 ? (
                  <AdminEmptyState compact description="目前没有人工跟进中的回执" />
                ) : (
                  <div className="admin-list-block">
                    {data.recentReceiptFollowUps.map(item => (
                      <div key={item.id} className="admin-list-item">
                        <div className="admin-list-item__header">
                          <div className="admin-list-item__copy">
                            <div className="admin-list-item__title">#{item.id} · {item.sourceSystem} · {item.messageType}</div>
                            <div className="admin-list-item__subtitle">{item.userName || item.userEmail || item.userId} · {new Date(item.createdAt).toLocaleString()}</div>
                          </div>
                          <div className="admin-list-item__aside">
                            <Tag color={receiptFollowUpStatusMeta[item.followUpStatus].color}>{receiptFollowUpStatusMeta[item.followUpStatus].label}</Tag>
                            <Tag color="blue">{item.lastDeliveryStatus}</Tag>
                          </div>
                        </div>
                        <div className="admin-task-note">
                          升级 {item.escalationLevel}
                          {item.ackDeadlineAt ? ` · 截止 ${new Date(item.ackDeadlineAt).toLocaleString()}` : ''}
                          {item.tradeId ? ` · trade ${item.tradeId}` : ''}
                        </div>
                        {item.followUpAssignee ? (
                          <div className="admin-task-note">
                            跟进人 {item.followUpAssignee}
                            {item.followUpClaimedAt ? ` · ${new Date(item.followUpClaimedAt).toLocaleString()}` : ''}
                          </div>
                        ) : null}
                        {item.followUpNote ? <div className="admin-task-note">{item.followUpNote}</div> : null}
                        <div className="admin-device-meta">
                          <Button size="small" onClick={() => openAuditLog({ targetType: 'message_receipts', targetIdQuery: item.id, limit: 120 })}>
                            查看审计
                          </Button>
                          <Button
                            size="small"
                            onClick={() => openTaskCenter({
                              focus: 'receipts',
                              receiptStatus: 'all',
                              receiptFollowUpStatus: item.followUpStatus,
                              receiptMessageType: item.messageType,
                              receiptUserQuery: item.userEmail ?? item.userName ?? undefined,
                              receiptLimit: 60,
                            })}
                          >
                            在任务中心定位
                          </Button>
                          <Button size="small" onClick={() => navigate(adminRoute(`users/${item.userId}`))}>
                            打开用户详情
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </AdminPanelSection>
            </div>
          </div>
        </div>
      )}
    </AdminPageFrame>
  );
}