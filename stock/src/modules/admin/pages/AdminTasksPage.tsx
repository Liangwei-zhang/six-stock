import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Select, Tag, message } from 'antd';
import { MailOutlined, ReloadOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AdminEmptyState,
  AdminFilterBar,
  AdminLoadingState,
  AdminMetricGrid,
  AdminPanelSection,
} from '../components/AdminContent';
import { AdminPageFrame } from '../components/AdminPageFrame';
import { useApi, useAuth } from '../../../hooks/useAuth';
import { adminRoute, appRoute } from '../../../routes';

// 任務中心的分頁與繁體文案調整歷程保留於 scripts/frontend-fix-history/fix-tasks.cjs 與 fix-tasks-labels*.mjs。

type ReceiptFollowUpStatus = 'none' | 'pending' | 'claimed' | 'resolved';
type ReceiptFollowUpFilter = 'all' | ReceiptFollowUpStatus;

const receiptFollowUpStatusMeta: Record<ReceiptFollowUpStatus, { label: string; color: string }> = {
  none: { label: '无人工跟进', color: 'default' },
  pending: { label: '待人工跟进', color: 'orange' },
  claimed: { label: '已认领跟进', color: 'blue' },
  resolved: { label: '已结案', color: 'green' },
};

type TaskCenterFocus = 'receipts' | 'outbox' | null;

const defaultOutboxFilters = {
  status: 'failed' as 'all' | 'pending' | 'processing' | 'failed',
  sourceSystem: '',
  errorQuery: '',
  staleOnly: false,
  limit: 60,
};

const defaultReceiptFilters = {
  status: 'pending' as 'all' | 'pending' | 'overdue' | 'acknowledged',
  sourceSystem: '',
  messageType: '',
  userQuery: '',
  followUpStatus: 'all' as ReceiptFollowUpFilter,
  limit: 60,
};

function isOutboxStatus(value: string | null): value is 'all' | 'pending' | 'processing' | 'failed' {
  return value === 'all' || value === 'pending' || value === 'processing' || value === 'failed';
}

function isReceiptStatus(value: string | null): value is 'all' | 'pending' | 'overdue' | 'acknowledged' {
  return value === 'all' || value === 'pending' || value === 'overdue' || value === 'acknowledged';
}

function isReceiptFollowUpFilter(value: string | null): value is ReceiptFollowUpFilter {
  return value === 'all' || value === 'none' || value === 'pending' || value === 'claimed' || value === 'resolved';
}

function parseTaskLimit(value: string | null, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) return fallback;
  return parsed;
}

function parseTaskCenterState(search: string) {
  const params = new URLSearchParams(search);
  const focusParam = params.get('focus');
  const outboxStatusParam = params.get('outboxStatus');
  const receiptStatusParam = params.get('receiptStatus');
  const receiptFollowUpStatusParam = params.get('receiptFollowUpStatus');
  const focus: TaskCenterFocus = focusParam === 'receipts' || focusParam === 'outbox' ? focusParam : null;

  return {
    focus,
    outbox: {
      status: isOutboxStatus(outboxStatusParam) ? outboxStatusParam : defaultOutboxFilters.status,
      sourceSystem: params.get('outboxSourceSystem')?.trim() ?? defaultOutboxFilters.sourceSystem,
      errorQuery: params.get('outboxErrorQuery')?.trim() ?? defaultOutboxFilters.errorQuery,
      staleOnly: params.get('outboxStaleOnly') === 'true',
      limit: parseTaskLimit(params.get('outboxLimit'), defaultOutboxFilters.limit),
    },
    receipts: {
      status: isReceiptStatus(receiptStatusParam) ? receiptStatusParam : defaultReceiptFilters.status,
      sourceSystem: params.get('receiptSourceSystem')?.trim() ?? defaultReceiptFilters.sourceSystem,
      messageType: params.get('receiptMessageType')?.trim() ?? defaultReceiptFilters.messageType,
      userQuery: params.get('receiptUserQuery')?.trim() ?? defaultReceiptFilters.userQuery,
      followUpStatus: isReceiptFollowUpFilter(receiptFollowUpStatusParam)
        ? receiptFollowUpStatusParam
        : defaultReceiptFilters.followUpStatus,
      limit: parseTaskLimit(params.get('receiptLimit'), defaultReceiptFilters.limit),
    },
  };
}

function sameOutboxFilters(
  left: typeof defaultOutboxFilters,
  right: typeof defaultOutboxFilters,
): boolean {
  return left.status === right.status
    && left.sourceSystem === right.sourceSystem
    && left.errorQuery === right.errorQuery
    && left.staleOnly === right.staleOnly
    && left.limit === right.limit;
}

function sameReceiptFilters(
  left: typeof defaultReceiptFilters,
  right: typeof defaultReceiptFilters,
): boolean {
  return left.status === right.status
    && left.sourceSystem === right.sourceSystem
    && left.messageType === right.messageType
    && left.userQuery === right.userQuery
    && left.followUpStatus === right.followUpStatus
    && left.limit === right.limit;
}

function buildTaskCenterSearch(input: {
  focus?: TaskCenterFocus;
  outbox: typeof defaultOutboxFilters;
  receipts: typeof defaultReceiptFilters;
}): string {
  const params = new URLSearchParams();

  if (input.focus) params.set('focus', input.focus);

  if (input.outbox.status !== defaultOutboxFilters.status) params.set('outboxStatus', input.outbox.status);
  if (input.outbox.sourceSystem.trim()) params.set('outboxSourceSystem', input.outbox.sourceSystem.trim());
  if (input.outbox.errorQuery.trim()) params.set('outboxErrorQuery', input.outbox.errorQuery.trim());
  if (input.outbox.staleOnly) params.set('outboxStaleOnly', 'true');
  if (input.outbox.limit !== defaultOutboxFilters.limit) params.set('outboxLimit', String(input.outbox.limit));

  if (input.receipts.status !== defaultReceiptFilters.status) params.set('receiptStatus', input.receipts.status);
  if (input.receipts.sourceSystem.trim()) params.set('receiptSourceSystem', input.receipts.sourceSystem.trim());
  if (input.receipts.messageType.trim()) params.set('receiptMessageType', input.receipts.messageType.trim());
  if (input.receipts.userQuery.trim()) params.set('receiptUserQuery', input.receipts.userQuery.trim());
  if (input.receipts.followUpStatus !== defaultReceiptFilters.followUpStatus) params.set('receiptFollowUpStatus', input.receipts.followUpStatus);
  if (input.receipts.limit !== defaultReceiptFilters.limit) params.set('receiptLimit', String(input.receipts.limit));

  return params.toString();
}

interface AdminTasksResponse {
  summary: {
    pending_emails: string;
    failed_emails: string;
    pending_trades: string;
    pending_outbox: string;
    processing_outbox: string;
    failed_outbox: string;
    stale_outbox: string;
    pending_receipts: string;
    overdue_receipts: string;
    acknowledged_receipts_24h: string;
    follow_up_receipts_pending: string;
    follow_up_receipts_claimed: string;
  };
  pendingEmails: Array<{
    id: string;
    user_id: string | null;
    user_name: string | null;
    email: string;
    subject: string;
    status: string;
    attempts: number;
    priority: number;
    claimed_by: string | null;
    claimed_at: string | null;
    created_at: string;
  }>;
  failedEmails: Array<{
    id: string;
    user_id: string | null;
    user_name: string | null;
    email: string;
    subject: string;
    status: string;
    attempts: number;
    priority: number;
    error: string | null;
    error_category: string;
    sla_priority: string;
    claimed_by: string | null;
    claimed_at: string | null;
    created_at: string;
  }>;
  pendingTrades: Array<{
    id: string;
    user_id: string;
    user_email: string | null;
    user_name: string | null;
    symbol: string;
    action: string;
    suggested_amount: string;
    sla_priority: string;
    claimed_by: string | null;
    claimed_at: string | null;
    expires_at: string;
    created_at: string;
  }>;
}

interface AdminOutboxTasksResponse {
  summary: {
    pending: string;
    processing: string;
    failed: string;
    stale: string;
  };
  filters: {
    status: 'all' | 'pending' | 'processing' | 'failed';
    sourceSystem: string;
    errorQuery: string;
    staleOnly: boolean;
    limit: number;
  };
  total: number;
  hasMore?: boolean;
  items: Array<{
    id: string;
    source_system: string;
    user_email: string | null;
    status: 'pending' | 'processing' | 'failed';
    channels: string[];
    attempts: number;
    locked_by: string | null;
    locked_at: string | null;
    last_error: string | null;
    error_category: string;
    signal_id: string | null;
    trade_id: string | null;
    is_stale_lock: boolean;
    created_at: string;
    processed_at: string | null;
  }>;
}

interface AdminReceiptTasksResponse {
  summary: {
    pending: string;
    overdue: string;
    acknowledged_24h: string;
    follow_up_pending: string;
    follow_up_claimed: string;
  };
  filters: {
    status: 'all' | 'pending' | 'overdue' | 'acknowledged';
    sourceSystem: string;
    messageType: string;
    userQuery: string;
    followUpStatus: ReceiptFollowUpFilter;
    limit: number;
  };
  total: number;
  hasMore?: boolean;
  items: Array<{
    id: string;
    notification_id: string | null;
    user_id: string;
    user_email: string | null;
    user_name: string | null;
    source_system: string;
    message_type: string;
    channels: string[];
    ack_required: boolean;
    ack_deadline_at: string | null;
    opened_at: string | null;
    acknowledged_at: string | null;
    last_delivery_channel: string | null;
    last_delivery_status: string;
    last_delivery_error: string | null;
    escalation_level: number;
    signal_id: string | null;
    trade_id: string | null;
    ack_status: 'pending' | 'overdue' | 'acknowledged';
    manual_follow_up_status: ReceiptFollowUpStatus;
    manual_follow_up_assignee: string | null;
    manual_follow_up_claimed_at: string | null;
    manual_follow_up_note: string | null;
    manual_follow_up_updated_at: string | null;
    created_at: string;
  }>;
}

function formatLoadedCountLabel(count: number, hasMore: boolean): string {
  return hasMore ? `已加载 ${count} 笔，尚有更多` : `已加载 ${count} 笔`;
}

const receiptStatusMeta: Record<AdminReceiptTasksResponse['items'][number]['ack_status'], { label: string; color: string }> = {
  pending: { label: '待确认', color: 'gold' },
  overdue: { label: '确认超时', color: 'volcano' },
  acknowledged: { label: '已确认', color: 'green' },
};

const receiptStatusFilterLabels: Record<AdminReceiptTasksResponse['filters']['status'], string> = {
  all: '全部回执',
  pending: '待确认',
  overdue: '确认超时',
  acknowledged: '已确认',
};

const receiptFollowUpFilterLabels: Record<ReceiptFollowUpFilter, string> = {
  all: '全部跟进状态',
  none: '无人工跟进',
  pending: '待人工跟进',
  claimed: '已认领跟进',
  resolved: '已结案',
};

const outboxStatusMeta: Record<AdminOutboxTasksResponse['items'][number]['status'], { label: string; color: string }> = {
  pending: { label: '待处理', color: 'blue' },
  processing: { label: '处理中', color: 'gold' },
  failed: { label: '失败', color: 'red' },
};

const outboxStatusFilterLabels: Record<AdminOutboxTasksResponse['filters']['status'], string> = {
  all: '全部任务',
  pending: '待处理',
  processing: '处理中',
  failed: '失败任务',
};

function formatDateTime(value: string | null): string {
  if (!value) return '尚无数据';
  return new Date(value).toLocaleString(document.documentElement.lang || 'zh-CN');
}

function getSlaPriorityColor(priority: string): string {
  if (priority === 'P0') return 'volcano';
  if (priority === 'P1') return 'gold';
  return 'blue';
}

function getDeliveryStatusColor(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized.includes('fail')) return 'red';
  if (normalized.includes('sent') || normalized.includes('deliver')) return 'green';
  if (normalized.includes('queue') || normalized.includes('pend')) return 'gold';
  return 'blue';
}

function getDeliveryStatusLabel(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized === 'failed') return '投递失败';
  if (normalized === 'sent') return '已送出';
  if (normalized === 'delivered') return '已送达';
  if (normalized === 'queued') return '队列中';
  if (normalized === 'pending') return '待处理';
  return status;
}

function getOutboxErrorCategoryColor(category: string): string {
  if (category === 'push') return 'geekblue';
  if (category === 'timeout') return 'volcano';
  return 'default';
}

function getOutboxErrorCategoryLabel(category: string): string {
  if (!category) return '未分类';
  if (category === 'push') return '推送';
  if (category === 'timeout') return '逾时';
  return category;
}

export default function AdminTasksPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const receiptSectionRef = useRef<HTMLDivElement | null>(null);
  const outboxSectionRef = useRef<HTMLDivElement | null>(null);
  const lastFocusedSearchRef = useRef<string>('');
  const [loading, setLoading] = useState(true);
  const [outboxLoading, setOutboxLoading] = useState(true);
  const [receiptLoading, setReceiptLoading] = useState(true);
  const [data, setData] = useState<AdminTasksResponse | null>(null);
  const [outboxData, setOutboxData] = useState<AdminOutboxTasksResponse | null>(null);
  const [receiptData, setReceiptData] = useState<AdminReceiptTasksResponse | null>(null);
  const [receiptNotes, setReceiptNotes] = useState<Record<string, string>>({});
  const [acting, setActing] = useState<string | null>(null);
  const [outboxFilters, setOutboxFilters] = useState(defaultOutboxFilters);
  const [receiptFilters, setReceiptFilters] = useState(defaultReceiptFilters);
  const taskCenterState = useMemo(() => parseTaskCenterState(location.search), [location.search]);
  const receiptFilterSummary = useMemo(
    () => [
      `状态 ${receiptStatusFilterLabels[receiptFilters.status]}`,
      receiptFilters.sourceSystem ? `来源 ${receiptFilters.sourceSystem}` : '未限制来源系统',
      receiptFilters.messageType ? `讯息类型 ${receiptFilters.messageType}` : '未限制讯息类型',
      receiptFilters.userQuery ? `使用者关键字 ${receiptFilters.userQuery}` : null,
      receiptFilters.followUpStatus !== 'all'
        ? `人工跟进 ${receiptFollowUpFilterLabels[receiptFilters.followUpStatus]}`
        : null,
      `每次最多 ${receiptFilters.limit} 笔`,
    ].filter(Boolean).join(' · '),
    [receiptFilters],
  );
  const outboxFilterSummary = useMemo(
    () => [
      `状态 ${outboxStatusFilterLabels[outboxFilters.status]}`,
      outboxFilters.sourceSystem ? `来源 ${outboxFilters.sourceSystem}` : '未限制来源系统',
      outboxFilters.errorQuery ? `错误关键字 ${outboxFilters.errorQuery}` : null,
      outboxFilters.staleOnly ? '仅显示陈旧锁' : null,
      `每次最多 ${outboxFilters.limit} 笔`,
    ].filter(Boolean).join(' · '),
    [outboxFilters],
  );

  const openTaskCenterView = (next: {
    focus?: TaskCenterFocus;
    outbox?: typeof defaultOutboxFilters;
    receipts?: typeof defaultReceiptFilters;
  }) => {
    const search = buildTaskCenterSearch({
      focus: next.focus ?? taskCenterState.focus,
      outbox: next.outbox ?? outboxFilters,
      receipts: next.receipts ?? receiptFilters,
    });
    navigate(search ? `${adminRoute('tasks')}?${search}` : adminRoute('tasks'), { replace: true });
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

  const openReceiptAudit = (receiptId?: string) => {
    openAuditLog({
      targetType: 'message_receipts',
      targetIdQuery: receiptId,
      limit: 120,
    });
  };

  const openOutboxAudit = (outboxId?: string) => {
    openAuditLog({
      targetType: 'message_outbox',
      targetIdQuery: outboxId,
      limit: 120,
    });
  };

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }
    void load();
  }, [user, navigate]);

  useEffect(() => {
    if (!user) return;

    if (!sameOutboxFilters(outboxFilters, taskCenterState.outbox)) {
      setOutboxFilters(taskCenterState.outbox);
    }
    if (!sameReceiptFilters(receiptFilters, taskCenterState.receipts)) {
      setReceiptFilters(taskCenterState.receipts);
    }

    void loadOutbox(taskCenterState.outbox);
    void loadReceipts(taskCenterState.receipts);
  }, [user, taskCenterState]);

  useEffect(() => {
    if (!user || !taskCenterState.focus || lastFocusedSearchRef.current === location.search) return;

    if (taskCenterState.focus === 'receipts' && !receiptLoading && receiptSectionRef.current) {
      receiptSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      lastFocusedSearchRef.current = location.search;
    }

    if (taskCenterState.focus === 'outbox' && !outboxLoading && outboxSectionRef.current) {
      outboxSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      lastFocusedSearchRef.current = location.search;
    }
  }, [user, location.search, taskCenterState.focus, receiptLoading, outboxLoading]);

  const load = async () => {
    setLoading(true);
    try {
      const next = await apiFetch<AdminTasksResponse>('/admin-api/tasks');
      setData(next);
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '加载任务中心失败');
    } finally {
      setLoading(false);
    }
  };

  const buildOutboxQuery = (filters = outboxFilters) => {
    const params = new URLSearchParams({
      status: filters.status,
      limit: String(filters.limit),
    });
    if (filters.sourceSystem.trim()) params.set('sourceSystem', filters.sourceSystem.trim());
    if (filters.errorQuery.trim()) params.set('errorQuery', filters.errorQuery.trim());
    if (filters.staleOnly) params.set('staleOnly', 'true');
    return params.toString();
  };

  const loadOutbox = async (filters = outboxFilters) => {
    setOutboxLoading(true);
    try {
      const next = await apiFetch<AdminOutboxTasksResponse>(`/admin-api/tasks/outbox?${buildOutboxQuery(filters)}`);
      setOutboxData(next);
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '加载 Outbox 任务失败');
    } finally {
      setOutboxLoading(false);
    }
  };

  const buildReceiptQuery = (filters = receiptFilters) => {
    const params = new URLSearchParams({
      status: filters.status,
      limit: String(filters.limit),
    });
    if (filters.sourceSystem.trim()) params.set('sourceSystem', filters.sourceSystem.trim());
    if (filters.messageType.trim()) params.set('messageType', filters.messageType.trim());
    if (filters.userQuery.trim()) params.set('userQuery', filters.userQuery.trim());
    if (filters.followUpStatus !== 'all') params.set('followUpStatus', filters.followUpStatus);
    return params.toString();
  };

  const loadReceipts = async (filters = receiptFilters) => {
    setReceiptLoading(true);
    try {
      const next = await apiFetch<AdminReceiptTasksResponse>(`/admin-api/tasks/receipts?${buildReceiptQuery(filters)}`);
      setReceiptData(next);
      setReceiptNotes(
        Object.fromEntries(
          next.items.map(item => [item.id, item.manual_follow_up_note ?? '']),
        ),
      );
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '加载回执任务失败');
    } finally {
      setReceiptLoading(false);
    }
  };

  const toggleEmailClaim = async (id: string, claimedBy: string | null) => {
    const action = claimedBy === user?.email ? 'release' : 'claim';
    setActing(`claim-email:${id}`);
    try {
      await apiFetch('/admin-api/tasks/emails/claim', {
        method: 'POST',
        body: JSON.stringify({ ids: [Number(id)], action }),
      });
      message.success(action === 'claim' ? '邮件任务已认领' : '邮件任务已释放');
      await load();
    } catch (err: any) {
      message.error(err.message || '任务认领失败');
    } finally {
      setActing(null);
    }
  };

  const toggleTradeClaim = async (id: string, claimedBy: string | null) => {
    const action = claimedBy === user?.email ? 'release' : 'claim';
    setActing(`claim-trade:${id}`);
    try {
      await apiFetch('/admin-api/tasks/trades/claim', {
        method: 'POST',
        body: JSON.stringify({ ids: [id], action }),
      });
      message.success(action === 'claim' ? '交易任务已认领' : '交易任务已释放');
      await load();
    } catch (err: any) {
      message.error(err.message || '任务认领失败');
    } finally {
      setActing(null);
    }
  };

  const retryFailedEmail = async (id: string) => {
    setActing(`email:${id}`);
    try {
      await apiFetch('/admin-api/tasks/emails/retry', {
        method: 'POST',
        body: JSON.stringify({ ids: [Number(id)] }),
      });
      message.success('失败邮件已重新入列');
      await load();
    } catch (err: any) {
      message.error(err.message || '重试失败');
    } finally {
      setActing(null);
    }
  };

  const retryAllFailedEmails = async () => {
    const ids = data?.failedEmails.map(item => Number(item.id)) ?? [];
    if (ids.length === 0) {
      message.info('目前没有失败邮件');
      return;
    }
    setActing('email:all');
    try {
      await apiFetch('/admin-api/tasks/emails/retry', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      message.success(`已重试 ${ids.length} 封失败邮件`);
      await load();
    } catch (err: any) {
      message.error(err.message || '批次重试失败');
    } finally {
      setActing(null);
    }
  };

  const acknowledgeReceipts = async (ids: number[]) => {
    if (ids.length === 0) {
      message.info('目前没有可确认的回执任务');
      return;
    }
    try {
      const result = await apiFetch<{ ok: boolean; count: number }>('/admin-api/tasks/receipts/ack', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      message.success(`已标记 ${result.count} 个回执为已确认`);
      await load();
      await loadReceipts();
    } catch (err: any) {
      message.error(err.message || '标记回执失败');
    }
  };

  const acknowledgeSingleReceipt = async (id: string) => {
    setActing(`receipt-ack:${id}`);
    try {
      await acknowledgeReceipts([Number(id)]);
    } finally {
      setActing(null);
    }
  };

  const acknowledgeFilteredReceipts = async () => {
    const ids = (receiptData?.items ?? [])
      .filter(item => item.ack_status !== 'acknowledged')
      .map(item => Number(item.id));
    if (ids.length === 0) {
      message.info('目前筛选结果中没有待确认回执');
      return;
    }
    setActing('receipt-ack:all');
    try {
      await acknowledgeReceipts(ids);
    } finally {
      setActing(null);
    }
  };

  const escalateReceipts = async (ids: number[]) => {
    if (ids.length === 0) {
      message.info('目前没有可升级的回执任务');
      return;
    }
    try {
      const result = await apiFetch<{ ok: boolean; count: number; queued: number; missing_email: number }>('/admin-api/tasks/receipts/escalate', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      message.success(`已升级 ${result.count} 个回执，成功转入邮件 ${result.queued} 个`);
      if (result.missing_email > 0) {
        message.warning(`${result.missing_email} 个回执缺少信箱，已记录异常`);
      }
      await load();
      await loadReceipts();
    } catch (err: any) {
      message.error(err.message || '升级回执失败');
    }
  };

  const escalateSingleReceipt = async (id: string) => {
    setActing(`receipt-escalate:${id}`);
    try {
      await escalateReceipts([Number(id)]);
    } finally {
      setActing(null);
    }
  };

  const escalateFilteredReceipts = async () => {
    const ids = (receiptData?.items ?? [])
      .filter(item => item.ack_status !== 'acknowledged')
      .map(item => Number(item.id));
    if (ids.length === 0) {
      message.info('目前筛选结果中没有待升级回执');
      return;
    }
    setActing('receipt-escalate:all');
    try {
      await escalateReceipts(ids);
    } finally {
      setActing(null);
    }
  };

  const toggleReceiptClaim = async (id: string, assignee: string | null) => {
    const action = assignee === user?.email ? 'release' : 'claim';
    setActing(`receipt-claim:${id}`);
    try {
      const result = await apiFetch<{ ok: boolean; count: number }>('/admin-api/tasks/receipts/claim', {
        method: 'POST',
        body: JSON.stringify({ ids: [Number(id)], action }),
      });
      message.success(action === 'claim'
        ? `已认领 ${result.count} 个回执任务`
        : `已释放 ${result.count} 个回执任务`);
      await load();
      await loadReceipts();
    } catch (err: any) {
      message.error(err.message || '回执认领失败');
    } finally {
      setActing(null);
    }
  };

  const saveReceiptFollowUp = async (id: string, resolved = false) => {
    const draftNote = (receiptNotes[id] ?? '').trim();
    if (!resolved && draftNote.length === 0) {
      message.info('请先输入跟进备注或联络结果');
      return;
    }

    setActing(resolved ? `receipt-resolve:${id}` : `receipt-note:${id}`);
    try {
      const result = await apiFetch<{ ok: boolean; count: number }>('/admin-api/tasks/receipts/follow-up', {
        method: 'POST',
        body: JSON.stringify({
          id: Number(id),
          note: draftNote,
          resolved,
        }),
      });
      message.success(resolved
        ? `已完成 ${result.count} 个回执跟进结案`
        : `已保存 ${result.count} 个回执跟进备注`);
      await load();
      await loadReceipts();
    } catch (err: any) {
      message.error(err.message || (resolved ? '回执结案失败' : '保存跟进备注失败'));
    } finally {
      setActing(null);
    }
  };

  const retryFailedOutbox = async (ids: number[]) => {
    if (ids.length === 0) {
      message.info('目前没有可重试的 Outbox 任务');
      return;
    }
    try {
      const result = await apiFetch<{ ok: boolean; count: number }>('/admin-api/tasks/outbox/retry', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      message.success(`已重新入列 ${result.count} 个 Outbox 任务`);
      await load();
      await loadOutbox();
    } catch (err: any) {
      message.error(err.message || '重试 Outbox 失败');
    }
  };

  const retrySingleOutbox = async (id: string) => {
    setActing(`outbox:${id}`);
    try {
      await retryFailedOutbox([Number(id)]);
    } finally {
      setActing(null);
    }
  };

  const releaseStaleOutbox = async (ids: number[]) => {
    if (ids.length === 0) {
      message.info('目前没有陈旧锁任务');
      return;
    }
    try {
      const result = await apiFetch<{ ok: boolean; count: number }>('/admin-api/tasks/outbox/release-stale', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      message.success(`已释放 ${result.count} 个陈旧锁任务`);
      await load();
      await loadOutbox();
    } catch (err: any) {
      message.error(err.message || '释放陈旧锁失败');
    }
  };

  const releaseSingleStaleOutbox = async (id: string) => {
    setActing(`outbox-stale:${id}`);
    try {
      await releaseStaleOutbox([Number(id)]);
    } finally {
      setActing(null);
    }
  };

  const releaseFilteredStaleOutbox = async () => {
    const ids = (outboxData?.items ?? [])
      .filter(item => item.is_stale_lock)
      .map(item => Number(item.id));
    if (ids.length === 0) {
      message.info('目前筛选结果中没有陈旧锁任务');
      return;
    }
    setActing('outbox-stale:all');
    try {
      await releaseStaleOutbox(ids);
    } finally {
      setActing(null);
    }
  };

  const retryFilteredOutbox = async () => {
    const ids = (outboxData?.items ?? [])
      .filter(item => item.status === 'failed')
      .map(item => Number(item.id));
    if (ids.length === 0) {
      message.info('目前筛选结果中没有失败 Outbox');
      return;
    }
    setActing('outbox:all');
    try {
      await retryFailedOutbox(ids);
    } finally {
      setActing(null);
    }
  };

  const expireTrade = async (id: string) => {
    setActing(`trade:${id}`);
    try {
      await apiFetch('/admin-api/tasks/trades/expire', {
        method: 'POST',
        body: JSON.stringify({ ids: [id] }),
      });
      message.success('待确认交易已标记为过期');
      await load();
    } catch (err: any) {
      message.error(err.message || '操作失败');
    } finally {
      setActing(null);
    }
  };

  const resetReceiptView = () => {
    setReceiptFilters(defaultReceiptFilters);
    openTaskCenterView({ focus: 'receipts', receipts: defaultReceiptFilters });
  };

  const resetOutboxView = () => {
    setOutboxFilters(defaultOutboxFilters);
    openTaskCenterView({ focus: 'outbox', outbox: defaultOutboxFilters });
  };

  return (
    <AdminPageFrame
      eyebrow="任務中樞"
      title="任務中心"
      subtitle="先處理失敗與積壓，再回到使用者維度做定位，減少後台在大規模運營下的切換成本。"
            secondaryNav={[
        { key: 'task-pending-emails', label: '代發郵件', description: '認領與待處理郵件隊列', targetId: 'task-pending-emails' },
        { key: 'task-failures', label: '失敗異常', description: '失敗郵件與待確認交易', targetId: 'task-failures' },
        { key: 'task-receipts', label: '回執任務', description: '確認、跟進與升級處理', targetId: 'task-receipts' },
        { key: 'task-outbox', label: 'outbox任務', description: '狀態查詢、釋放鎖與重試', targetId: 'task-outbox' },
      ]}
      actions={(
        <>
          <Button type="primary" icon={<ReloadOutlined />} onClick={() => { void load(); void loadReceipts(); void loadOutbox(); }}>
            刷新
          </Button>
        </>
      )}
      metrics={loading || !data ? (
        <AdminLoadingState compact tip="正在同步任务总览" />
      ) : (
        <AdminMetricGrid
          compact
          className="admin-kpi-row--hero"
          items={[
            {
              key: 'pending-emails',
              label: '待发邮件',
              value: data.summary.pending_emails,
              note: '等待 worker 处理的邮件任务',
            },
            {
              key: 'failed-emails',
              label: '失败邮件',
              value: data.summary.failed_emails,
              note: '需要重试或认领处理',
              tone: 'danger',
            },
            {
              key: 'pending-trades',
              label: '待确认交易',
              value: data.summary.pending_trades,
              note: '逾时前需要人工跟进',
              tone: 'warning',
            },
            {
              key: 'pending-outbox',
              label: 'Outbox 待处理',
              value: data.summary.pending_outbox,
              note: `处理中 ${data.summary.processing_outbox}`,
            },
            {
              key: 'failed-outbox',
              label: 'Outbox 失败',
              value: data.summary.failed_outbox,
              note: `陈旧锁 ${data.summary.stale_outbox}`,
              tone: 'danger',
            },
            {
              key: 'pending-receipts',
              label: '回执待确认',
              value: data.summary.pending_receipts,
              note: `超时 ${data.summary.overdue_receipts}`,
            },
            {
              key: 'acknowledged-receipts',
              label: '24h 已确认',
              value: data.summary.acknowledged_receipts_24h,
              note: '最近一天完成确认的回执',
              tone: 'success',
            },
            {
              key: 'follow-up-receipts',
              label: '人工跟进',
              value: data.summary.follow_up_receipts_pending,
              note: `已认领 ${data.summary.follow_up_receipts_claimed}`,
              tone: 'warning',
            },
          ]}
        />
      )}
    >
      {loading || !data ? (
        <AdminLoadingState tip="加载任务中心摘要、待办与异常队列中" />
      ) : (
        <div className="admin-section-stack">
          <div className="admin-layout">
            <AdminPanelSection
              sectionId="task-pending-emails"
              title="代發郵件"
              note="按优先级和建立时间排序，方便运营先处理最有压力的待发任务。"
              chips={data.pendingEmails.length > 0 ? <Tag color="blue">待发 {data.pendingEmails.length}</Tag> : undefined}
            >
              {data.pendingEmails.length === 0 ? (
                <AdminEmptyState compact description="目前没有待发邮件" />
              ) : (
                <div className="admin-list-block">
                  {data.pendingEmails.map(item => (
                    <div key={item.id} className="admin-list-item">
                      <div className="admin-list-item__header">
                        <div className="admin-list-item__copy">
                          <div className="admin-list-item__title">{item.subject}</div>
                          <div className="admin-list-item__subtitle">{item.email}</div>
                          <div className="admin-list-item__meta">建立于 {formatDateTime(item.created_at)} · 尝试 {item.attempts} 次</div>
                        </div>

                        <div className="admin-list-item__aside">
                          <Tag color="gold">P{item.priority}</Tag>
                          <Tag color={item.claimed_by ? 'green' : 'default'}>{item.claimed_by ? '已认领' : '待认领'}</Tag>
                        </div>
                      </div>

                      {item.claimed_by ? (
                        <div className="admin-list-item__row">
                          <div className="admin-list-item__meta">
                            认领人 {item.claimed_by}
                            {item.claimed_at ? ` · ${formatDateTime(item.claimed_at)}` : ''}
                          </div>
                        </div>
                      ) : null}

                      <div className="admin-list-item__row">
                        <div className="admin-list-item__actions">
                          {item.user_id ? (
                            <Button type="link" className="admin-task-action" onClick={() => navigate(adminRoute(`users/${item.user_id}`))}>
                              查看使用者 {item.user_name || item.email}
                            </Button>
                          ) : null}
                          <Button type="link" className="admin-task-action" loading={acting === `claim-email:${item.id}`} onClick={() => void toggleEmailClaim(item.id, item.claimed_by)}>
                            {item.claimed_by === user?.email ? '释放任务' : '认领任务'}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </AdminPanelSection>

            <AdminPanelSection
              sectionId="task-failures"
              title="失敗異常"
              note="把失败邮件与待确认交易放在同一区块，先处理阻塞，再回到个别用户定位。"
              actions={(
                <Button onClick={() => void retryAllFailedEmails()} loading={acting === 'email:all'}>
                  批次重试失败邮件
                </Button>
              )}
            >
              <div className="admin-grid-2 admin-grid-2--balanced">
                <div className="admin-list-item admin-list-item--spotlight">
                  <div className="admin-list-item__section-title"><MailOutlined /> 失败邮件</div>
                  {data.failedEmails.length === 0 ? (
                    <AdminEmptyState compact description="目前没有失败邮件" />
                  ) : (
                    <div className="admin-list-block">
                      {data.failedEmails.map(item => (
                        <div key={item.id} className="admin-list-item">
                          <div className="admin-list-item__header">
                            <div className="admin-list-item__copy">
                              <div className="admin-list-item__title">{item.subject}</div>
                              <div className="admin-list-item__subtitle">{item.email}</div>
                              <div className="admin-list-item__meta">建立于 {formatDateTime(item.created_at)} · 尝试 {item.attempts} 次</div>
                            </div>

                            <div className="admin-list-item__aside">
                              <Tag color="red">失败</Tag>
                              <Tag color={getSlaPriorityColor(item.sla_priority)}>
                                {item.sla_priority}
                              </Tag>
                            </div>
                          </div>

                          <div className="admin-list-item__row">
                            <div className="admin-list-item__meta">分类 {item.error_category}</div>
                            {item.error ? <div className="admin-list-item__note">{item.error}</div> : null}
                          </div>

                          {item.claimed_by ? (
                            <div className="admin-list-item__row">
                              <div className="admin-list-item__meta">
                                认领人 {item.claimed_by}
                                {item.claimed_at ? ` · ${formatDateTime(item.claimed_at)}` : ''}
                              </div>
                            </div>
                          ) : null}

                          <div className="admin-list-item__row">
                            <div className="admin-list-item__actions">
                              {item.user_id ? (
                                <Button type="link" className="admin-task-action" onClick={() => navigate(adminRoute(`users/${item.user_id}`))}>
                                  查看使用者 {item.user_name || item.email}
                                </Button>
                              ) : null}
                              <Button type="link" className="admin-task-action" loading={acting === `claim-email:${item.id}`} onClick={() => void toggleEmailClaim(item.id, item.claimed_by)}>
                                {item.claimed_by === user?.email ? '释放任务' : '认领任务'}
                              </Button>
                              <Button type="link" className="admin-task-action" loading={acting === `email:${item.id}`} onClick={() => void retryFailedEmail(item.id)}>
                                重新入列
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="admin-list-item admin-list-item--spotlight">
                  <div className="admin-list-item__section-title">待确认交易</div>
                  {data.pendingTrades.length === 0 ? (
                    <AdminEmptyState compact description="目前没有待确认交易" />
                  ) : (
                    <div className="admin-list-block">
                      {data.pendingTrades.map(item => (
                        <div key={item.id} className="admin-list-item">
                          <div className="admin-list-item__header">
                            <div className="admin-list-item__copy">
                              <div className="admin-list-item__title">{item.symbol}</div>
                              <div className="admin-list-item__subtitle">{item.action.toUpperCase()} · 建议金额 ${item.suggested_amount}</div>
                              <div className="admin-list-item__meta">使用者 {item.user_name || item.user_email || item.user_id}</div>
                            </div>

                            <div className="admin-list-item__aside">
                              <Tag color="blue">{item.action.toUpperCase()}</Tag>
                              <Tag color={getSlaPriorityColor(item.sla_priority)}>{item.sla_priority}</Tag>
                            </div>
                          </div>

                          <div className="admin-list-item__row">
                            <div className="admin-list-item__meta">建立于 {formatDateTime(item.created_at)} · 过期于 {formatDateTime(item.expires_at)}</div>
                          </div>

                          {item.claimed_by ? (
                            <div className="admin-list-item__row">
                              <div className="admin-list-item__meta">
                                认领人 {item.claimed_by}
                                {item.claimed_at ? ` · ${formatDateTime(item.claimed_at)}` : ''}
                              </div>
                            </div>
                          ) : null}
                          <div className="admin-list-item__row">
                            <div className="admin-list-item__actions">
                              <Button type="link" className="admin-task-action" onClick={() => navigate(adminRoute(`users/${item.user_id}`))}>
                                开启使用者详情
                              </Button>
                              <Button type="link" className="admin-task-action" loading={acting === `claim-trade:${item.id}`} onClick={() => void toggleTradeClaim(item.id, item.claimed_by)}>
                                {item.claimed_by === user?.email ? '释放任务' : '认领任务'}
                              </Button>
                              <Button type="link" danger className="admin-task-action" loading={acting === `trade:${item.id}`} onClick={() => void expireTrade(item.id)}>
                                标记过期
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </AdminPanelSection>
          </div>

          <div id="task-receipts" ref={receiptSectionRef} className="admin-section-anchor">
            <AdminPanelSection
              title="回執任務"
              note="按确认状态、来源系统和讯息类型筛选关键回执，并支援人工确认、认领跟进与升级到邮件。"
              chips={receiptLoading || !receiptData ? undefined : (
                <>
                  <Tag color="blue">{formatLoadedCountLabel(receiptData.items.length, Boolean(receiptData.hasMore))}</Tag>
                  <Tag color="gold">待确认 {receiptData.summary.pending}</Tag>
                  <Tag color="volcano">超时 {receiptData.summary.overdue}</Tag>
                  <Tag color="green">24h 已确认 {receiptData.summary.acknowledged_24h}</Tag>
                  <Tag>待跟进 {receiptData.summary.follow_up_pending}</Tag>
                </>
              )}
              actions={(
                <>
                  <Button onClick={() => openReceiptAudit()}>
                    查看回执审计
                  </Button>
                  <Button onClick={() => void acknowledgeFilteredReceipts()} loading={acting === 'receipt-ack:all'}>
                    批次标记已确认
                  </Button>
                  <Button onClick={() => void escalateFilteredReceipts()} loading={acting === 'receipt-escalate:all'}>
                    批次升级到邮件
                  </Button>
                </>
              )}
            >
              <AdminFilterBar
                summary={receiptFilterSummary}
                actions={(
                  <>
                    <Button onClick={resetReceiptView}>重设条件</Button>
                    <Button type="primary" onClick={() => openTaskCenterView({ focus: 'receipts', receipts: receiptFilters })}>
                      查询回执
                    </Button>
                  </>
                )}
              >
                <Select
                  value={receiptFilters.status}
                  options={[
                    { label: '待确认', value: 'pending' },
                    { label: '确认超时', value: 'overdue' },
                    { label: '已确认', value: 'acknowledged' },
                    { label: '全部回执', value: 'all' },
                  ]}
                  onChange={value => setReceiptFilters(prev => ({ ...prev, status: value }))}
                />
                <Input
                  placeholder="来源系统，例如 stock"
                  value={receiptFilters.sourceSystem}
                  onChange={event => setReceiptFilters(prev => ({ ...prev, sourceSystem: event.target.value }))}
                />
                <Input
                  placeholder="讯息类型，例如 buy_signal"
                  value={receiptFilters.messageType}
                  onChange={event => setReceiptFilters(prev => ({ ...prev, messageType: event.target.value }))}
                />
                <Input
                  placeholder="使用者信箱或名称关键字"
                  value={receiptFilters.userQuery}
                  onChange={event => setReceiptFilters(prev => ({ ...prev, userQuery: event.target.value }))}
                />
                <Select
                  value={receiptFilters.followUpStatus}
                  options={[
                    { label: '全部跟进状态', value: 'all' },
                    { label: '无人工跟进', value: 'none' },
                    { label: '待人工跟进', value: 'pending' },
                    { label: '已认领跟进', value: 'claimed' },
                    { label: '已结案', value: 'resolved' },
                  ]}
                  onChange={value => setReceiptFilters(prev => ({ ...prev, followUpStatus: value }))}
                />
                <Select
                  value={receiptFilters.limit}
                  options={[
                    { label: '20 笔', value: 20 },
                    { label: '60 笔', value: 60 },
                    { label: '120 笔', value: 120 },
                  ]}
                  onChange={value => setReceiptFilters(prev => ({ ...prev, limit: value }))}
                />
              </AdminFilterBar>

              {receiptLoading || !receiptData ? (
                <AdminLoadingState tip="加载回执任务中" />
              ) : receiptData.items.length === 0 ? (
                <AdminEmptyState description="目前筛选条件下没有回执任务" />
              ) : (
                  <div className="admin-list-block">
                    {receiptData.items.map(item => (
                      <div key={item.id} className="admin-list-item">
                        <div className="admin-list-item__header">
                          <div className="admin-list-item__copy">
                            <div className="admin-list-item__title">#{item.id} · {item.source_system} · {item.message_type}</div>
                            <div className="admin-list-item__subtitle">{item.user_name || item.user_email || item.user_id}</div>
                            <div className="admin-list-item__meta">
                              建立于 {formatDateTime(item.created_at)}
                              {item.ack_deadline_at ? ` · 截止 ${formatDateTime(item.ack_deadline_at)}` : ''}
                            </div>
                          </div>

                          <div className="admin-list-item__aside">
                            <Tag color={receiptStatusMeta[item.ack_status].color}>{receiptStatusMeta[item.ack_status].label}</Tag>
                            <Tag color={receiptFollowUpStatusMeta[item.manual_follow_up_status].color}>{receiptFollowUpStatusMeta[item.manual_follow_up_status].label}</Tag>
                            <Tag color={getDeliveryStatusColor(item.last_delivery_status)}>{getDeliveryStatusLabel(item.last_delivery_status)}</Tag>
                            <Tag>{item.last_delivery_channel || '未知通道'}</Tag>
                            <Tag>升级 {item.escalation_level}</Tag>
                          </div>
                        </div>

                        <div className="admin-list-item__row">
                          <div className="admin-list-item__section-title">投递与关联</div>
                          <div className="admin-list-item__meta">
                            通道 {item.channels.join(', ') || '无'}
                            {item.trade_id ? ` · trade ${item.trade_id}` : ''}
                            {item.signal_id ? ` · signal ${item.signal_id}` : ''}
                            {item.notification_id ? ` · notification ${item.notification_id}` : ''}
                          </div>
                          {item.last_delivery_error ? <div className="admin-list-item__note">{item.last_delivery_error}</div> : null}
                        </div>

                        {(item.opened_at || item.acknowledged_at || item.manual_follow_up_assignee || item.manual_follow_up_updated_at) ? (
                          <div className="admin-list-item__row">
                            {item.opened_at ? <div className="admin-list-item__meta">已开启 {formatDateTime(item.opened_at)}</div> : null}
                            {item.acknowledged_at ? <div className="admin-list-item__meta">已确认 {formatDateTime(item.acknowledged_at)}</div> : null}
                            {item.manual_follow_up_assignee ? (
                              <div className="admin-list-item__meta">
                                跟进人 {item.manual_follow_up_assignee}
                                {item.manual_follow_up_claimed_at ? ` · ${formatDateTime(item.manual_follow_up_claimed_at)}` : ''}
                              </div>
                            ) : null}
                            {item.manual_follow_up_updated_at ? (
                              <div className="admin-list-item__note">跟进状态更新于 {formatDateTime(item.manual_follow_up_updated_at)}</div>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="admin-list-item__row">
                          <Input.TextArea
                            value={receiptNotes[item.id] ?? ''}
                            placeholder="记录人工跟进备注、联络结果或处理结论"
                            autoSize={{ minRows: 2, maxRows: 4 }}
                            onChange={event => setReceiptNotes(prev => ({ ...prev, [item.id]: event.target.value }))}
                          />
                        </div>

                        <div className="admin-list-item__row">
                          <div className="admin-list-item__actions">
                            <Button type="link" className="admin-task-action" onClick={() => navigate(adminRoute(`users/${item.user_id}`))}>
                              开启使用者详情
                            </Button>
                            <Button type="link" className="admin-task-action" onClick={() => openReceiptAudit(item.id)}>
                              查看审计
                            </Button>
                            {item.ack_status !== 'acknowledged' && item.manual_follow_up_status !== 'resolved' ? (
                              <Button type="link" className="admin-task-action" loading={acting === `receipt-claim:${item.id}`} onClick={() => void toggleReceiptClaim(item.id, item.manual_follow_up_assignee)}>
                                {item.manual_follow_up_assignee === user?.email ? '释放任务' : item.manual_follow_up_assignee ? '接手任务' : '认领任务'}
                              </Button>
                            ) : null}
                            <Button type="link" className="admin-task-action" loading={acting === `receipt-note:${item.id}`} onClick={() => void saveReceiptFollowUp(item.id)}>
                              储存跟进备注
                            </Button>
                            {item.manual_follow_up_status !== 'resolved' ? (
                              <Button type="link" className="admin-task-action" loading={acting === `receipt-resolve:${item.id}`} onClick={() => void saveReceiptFollowUp(item.id, true)}>
                                记录跟进并结案
                              </Button>
                            ) : null}
                            {item.ack_status !== 'acknowledged' ? (
                              <Button type="link" className="admin-task-action" loading={acting === `receipt-ack:${item.id}`} onClick={() => void acknowledgeSingleReceipt(item.id)}>
                                标记已确认
                              </Button>
                            ) : null}
                            {item.ack_status !== 'acknowledged' ? (
                              <Button type="link" className="admin-task-action" loading={acting === `receipt-escalate:${item.id}`} onClick={() => void escalateSingleReceipt(item.id)}>
                                升级到邮件
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
              )}
            </AdminPanelSection>
          </div>

          <div id="task-outbox" ref={outboxSectionRef} className="admin-section-anchor">
            <AdminPanelSection
              title="outbox任務"
              note="按状态、来源系统和错误关键字筛选分发任务，并对失败项重新入队。"
              chips={outboxLoading || !outboxData ? undefined : (
                <>
                  <Tag color="blue">{formatLoadedCountLabel(outboxData.items.length, Boolean(outboxData.hasMore))}</Tag>
                  <Tag color="blue">待处理 {outboxData.summary.pending}</Tag>
                  <Tag color="gold">处理中 {outboxData.summary.processing}</Tag>
                  <Tag color="red">失败 {outboxData.summary.failed}</Tag>
                  <Tag color="orange">陈旧锁 {outboxData.summary.stale}</Tag>
                </>
              )}
              actions={(
                <>
                  <Button onClick={() => openOutboxAudit()}>
                    查看 Outbox 审计
                  </Button>
                  <Button onClick={() => void releaseFilteredStaleOutbox()} loading={acting === 'outbox-stale:all'}>
                    释放目前陈旧锁
                  </Button>
                  <Button onClick={() => void retryFilteredOutbox()} loading={acting === 'outbox:all'}>
                    批量重试目前失败项
                  </Button>
                </>
              )}
            >
              <AdminFilterBar
                summary={outboxFilterSummary}
                actions={(
                  <>
                    <Button onClick={resetOutboxView}>重设条件</Button>
                    <Button type="primary" onClick={() => openTaskCenterView({ focus: 'outbox', outbox: outboxFilters })}>
                      查询 Outbox
                    </Button>
                  </>
                )}
              >
                <Select
                  value={outboxFilters.status}
                  options={[
                    { label: '失败任务', value: 'failed' },
                    { label: '待处理', value: 'pending' },
                    { label: '处理中', value: 'processing' },
                    { label: '全部任务', value: 'all' },
                  ]}
                  onChange={value => setOutboxFilters(prev => ({ ...prev, status: value }))}
                />
                <Input
                  placeholder="来源系统，例如 stock"
                  value={outboxFilters.sourceSystem}
                  onChange={event => setOutboxFilters(prev => ({ ...prev, sourceSystem: event.target.value }))}
                />
                <Input
                  placeholder="错误关键字，例如 push / timeout"
                  value={outboxFilters.errorQuery}
                  onChange={event => setOutboxFilters(prev => ({ ...prev, errorQuery: event.target.value }))}
                />
                <Button
                  type={outboxFilters.staleOnly ? 'primary' : 'default'}
                  onClick={() => setOutboxFilters(prev => ({
                    ...prev,
                    staleOnly: !prev.staleOnly,
                    status: !prev.staleOnly ? 'processing' : prev.status,
                  }))}
                >
                  仅看陈旧锁
                </Button>
                <Select
                  value={outboxFilters.limit}
                  options={[
                    { label: '20 笔', value: 20 },
                    { label: '60 笔', value: 60 },
                    { label: '120 笔', value: 120 },
                  ]}
                  onChange={value => setOutboxFilters(prev => ({ ...prev, limit: value }))}
                />
              </AdminFilterBar>

              {outboxLoading || !outboxData ? (
                <AdminLoadingState tip="加载 Outbox 任务中" />
              ) : outboxData.items.length === 0 ? (
                <AdminEmptyState description="目前筛选条件下没有 Outbox 任务" />
              ) : (
                  <div className="admin-list-block">
                    {outboxData.items.map(item => (
                      <div key={item.id} className="admin-list-item">
                        <div className="admin-list-item__header">
                          <div className="admin-list-item__copy">
                            <div className="admin-list-item__title">#{item.id} · {item.source_system}</div>
                            <div className="admin-list-item__subtitle">{item.user_email ?? '未知使用者'}</div>
                            <div className="admin-list-item__meta">
                              建立于 {formatDateTime(item.created_at)}
                              {item.processed_at ? ` · 处理于 ${formatDateTime(item.processed_at)}` : ''}
                            </div>
                          </div>

                          <div className="admin-list-item__aside">
                            <Tag color={outboxStatusMeta[item.status].color}>{outboxStatusMeta[item.status].label}</Tag>
                            <Tag color={getOutboxErrorCategoryColor(item.error_category)}>{getOutboxErrorCategoryLabel(item.error_category)}</Tag>
                            <Tag>{item.channels.join(', ') || '无'}</Tag>
                            {item.is_stale_lock ? <Tag color="orange">陈旧锁</Tag> : null}
                          </div>
                        </div>

                        <div className="admin-list-item__row">
                          <div className="admin-list-item__meta">
                            尝试 {item.attempts} 次
                            {item.trade_id ? ` · trade ${item.trade_id}` : ''}
                            {item.signal_id ? ` · signal ${item.signal_id}` : ''}
                          </div>
                          {item.locked_by ? (
                            <div className="admin-list-item__meta">
                              锁定人 {item.locked_by}
                              {item.locked_at ? ` · ${formatDateTime(item.locked_at)}` : ''}
                            </div>
                          ) : null}
                          {item.last_error ? <div className="admin-list-item__note">{item.last_error}</div> : null}
                        </div>

                        <div className="admin-list-item__row">
                          <div className="admin-list-item__actions">
                            <Button type="link" className="admin-task-action" onClick={() => openOutboxAudit(item.id)}>
                              查看审计
                            </Button>
                            {item.is_stale_lock ? (
                              <Button type="link" className="admin-task-action" loading={acting === `outbox-stale:${item.id}`} onClick={() => void releaseSingleStaleOutbox(item.id)}>
                                释放陈旧锁
                              </Button>
                            ) : null}
                            {item.status === 'failed' ? (
                              <Button type="link" className="admin-task-action" loading={acting === `outbox:${item.id}`} onClick={() => void retrySingleOutbox(item.id)}>
                                重新入列
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
              )}
            </AdminPanelSection>
          </div>
        </div>
      )}
    </AdminPageFrame>
  );
}
