import React, { useEffect, useMemo, useState } from 'react';
import { Button, Input, Select, Tag, message } from 'antd';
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

// 審計頁的 hash 導航修補歷程保留於 scripts/frontend-fix-history/fix-audit.cjs。

const defaultAuditFilters = {
  action: '',
  targetType: '',
  actorQuery: '',
  targetIdQuery: '',
  noteQuery: '',
  limit: 100,
};

const auditActionOptions = [
  { label: '全部动作', value: '' },
  { label: '回执认领', value: 'receipts-claim' },
  { label: '回执释放', value: 'receipts-release' },
  { label: '回执备注 / 结案', value: 'receipts-follow-up' },
  { label: '回执标记已确认', value: 'receipts-ack' },
  { label: '回执升级到邮件', value: 'receipts-escalate' },
  { label: 'Outbox 重试', value: 'outbox-retry' },
  { label: 'Outbox 释放陈旧锁', value: 'outbox-release-stale' },
  { label: '邮件重试', value: 'emails-retry' },
  { label: '交易过期', value: 'trades-expire' },
  { label: '操作员角色更新', value: 'operator-role-update' },
] as const;

const auditTargetTypeOptions = [
  { label: '全部目标', value: '' },
  { label: '回执', value: 'message_receipts' },
  { label: 'Outbox', value: 'message_outbox' },
  { label: '邮件队列', value: 'email_queue' },
  { label: '交易任务', value: 'trade_log' },
  { label: '使用者', value: 'user' },
] as const;

function parseAuditLimit(value: string | null, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) return fallback;
  return parsed;
}

function parseAuditFilters(search: string) {
  const params = new URLSearchParams(search);
  return {
    action: params.get('action')?.trim() ?? defaultAuditFilters.action,
    targetType: params.get('targetType')?.trim() ?? defaultAuditFilters.targetType,
    actorQuery: params.get('actorQuery')?.trim() ?? defaultAuditFilters.actorQuery,
    targetIdQuery: params.get('targetIdQuery')?.trim() ?? defaultAuditFilters.targetIdQuery,
    noteQuery: params.get('noteQuery')?.trim() ?? defaultAuditFilters.noteQuery,
    limit: parseAuditLimit(params.get('limit'), defaultAuditFilters.limit),
  };
}

function sameAuditFilters(
  left: typeof defaultAuditFilters,
  right: typeof defaultAuditFilters,
): boolean {
  return left.action === right.action
    && left.targetType === right.targetType
    && left.actorQuery === right.actorQuery
    && left.targetIdQuery === right.targetIdQuery
    && left.noteQuery === right.noteQuery
    && left.limit === right.limit;
}

function buildAuditSearch(filters: typeof defaultAuditFilters): string {
  const params = new URLSearchParams();
  if (filters.action) params.set('action', filters.action);
  if (filters.targetType) params.set('targetType', filters.targetType);
  if (filters.actorQuery.trim()) params.set('actorQuery', filters.actorQuery.trim());
  if (filters.targetIdQuery.trim()) params.set('targetIdQuery', filters.targetIdQuery.trim());
  if (filters.noteQuery.trim()) params.set('noteQuery', filters.noteQuery.trim());
  if (filters.limit !== defaultAuditFilters.limit) params.set('limit', String(filters.limit));
  return params.toString();
}

function getAuditActionMeta(action?: string) {
  if (!action) return { label: '未知动作', color: 'default' as const };
  if (action.startsWith('receipts-')) return { label: action, color: 'blue' as const };
  if (action.startsWith('outbox-')) return { label: action, color: 'geekblue' as const };
  if (action.startsWith('emails-')) return { label: action, color: 'gold' as const };
  if (action.startsWith('trades-')) return { label: action, color: 'orange' as const };
  if (action.startsWith('operator-')) return { label: action, color: 'purple' as const };
  return { label: action, color: 'default' as const };
}

function getAuditActionLabel(action: string): string {
  return auditActionOptions.find(item => item.value === action)?.label ?? getAuditActionMeta(action).label;
}

function getAuditTargetTypeLabel(targetType: string): string {
  return auditTargetTypeOptions.find(item => item.value === targetType)?.label ?? targetType;
}

function getActorRoleLabel(role?: string): string {
  if (!role) return '管理员';
  if (role === 'super_admin') return '超级管理员';
  if (role === 'ops') return '运营';
  if (role === 'support') return '客服';
  if (role === 'auditor') return '稽核';
  return role;
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString('zh-CN');
}

function formatMetaValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  if (value === null || value === undefined) return 'null';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

interface AuditItem {
  id: string;
  user_id: string;
  created_at: string;
  payload: {
    actor_email?: string;
    actor_role?: string;
    action?: string;
    target_type?: string;
    target_ids?: string[];
    note?: string | null;
    meta?: Record<string, unknown>;
  };
}

interface AdminAuditResponse {
  total: number;
  filters: typeof defaultAuditFilters;
  items: AuditItem[];
}

export default function AdminAuditPage() {
  const location = useLocation();
  const { hash } = location;
  const currentTab = hash ? hash.slice(1) : 'audit-filters';
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<AuditItem[]>([]);
  const [filters, setFilters] = useState(defaultAuditFilters);
  const auditState = useMemo(() => parseAuditFilters(location.search), [location.search]);

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }
    if (!sameAuditFilters(filters, auditState)) {
      setFilters(auditState);
    }
    void load(auditState);
  }, [user, navigate, auditState]);

  const openAuditView = (next: Partial<typeof defaultAuditFilters>) => {
    const search = buildAuditSearch({ ...filters, ...next });
    navigate(search ? `${adminRoute('audit')}?${search}` : adminRoute('audit'), { replace: true });
  };

  const load = async (nextFilters = filters) => {
    setLoading(true);
    try {
      const search = buildAuditSearch(nextFilters);
      const data = await apiFetch<AdminAuditResponse>(search ? `/admin-api/audit?${search}` : '/admin-api/audit');
      setTotal(data.total ?? 0);
      setItems(data.items ?? []);
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '加载审计日志失败');
    } finally {
      setLoading(false);
    }
  };

  const hasActiveFilters = !sameAuditFilters(filters, defaultAuditFilters);
  const latestItem = items[0] ?? null;
  const uniqueActionCount = new Set(items.map(item => item.payload.action ?? 'unknown')).size;
  const uniqueActorCount = new Set(items.map(item => item.payload.actor_email || item.user_id)).size;
  const receiptActionCount = items.filter(item => item.payload.target_type === 'message_receipts').length;

  const filterSummary = useMemo(
    () => [
      `目前共 ${total} 笔符合条件`,
      `本页加载 ${items.length} 笔`,
      hasActiveFilters ? '筛选条件会同步到网址，方便分享与回放。' : '尚未套用额外筛选条件。',
      filters.actorQuery ? `操作人关键字：${filters.actorQuery}` : null,
      filters.noteQuery ? `备注关键字：${filters.noteQuery}` : null,
    ].filter(Boolean).join(' · '),
    [filters.actorQuery, filters.noteQuery, hasActiveFilters, items.length, total],
  );

  const metricItems: AdminMetricItem[] = [
    {
      key: 'total',
      label: '匹配结果',
      value: total,
      note: hasActiveFilters ? '目前已套用筛选条件' : '目前显示全部审计记录',
      tone: total === 0 && hasActiveFilters ? 'warning' : 'default',
    },
    {
      key: 'loaded',
      label: '本页加载',
      value: items.length,
      note: `单次上限 ${filters.limit} 笔`,
    },
    {
      key: 'action',
      label: '动作范围',
      value: filters.action ? getAuditActionLabel(filters.action) : '全部动作',
      note: filters.action ? '已锁定单一动作类型' : '未限制操作类型',
      tone: filters.action ? 'info' : 'default',
    },
    {
      key: 'target',
      label: '目标类型',
      value: filters.targetType ? getAuditTargetTypeLabel(filters.targetType) : '全部目标',
      note: filters.targetIdQuery ? `目标 ID：${filters.targetIdQuery}` : '未指定目标 ID',
      tone: filters.targetType ? 'info' : 'default',
    },
  ];
  const governanceBandItems = [
    {
      label: '治理範圍',
      value: hasActiveFilters ? '已聚焦' : '全量回放',
      note: hasActiveFilters ? '目前結果已收斂到指定條件。' : '目前顯示整體審計流。',
      tone: hasActiveFilters ? 'info' : 'default',
    },
    {
      label: '動作類型',
      value: uniqueActionCount,
      note: `本頁涵蓋 ${uniqueActorCount} 位操作人`,
      tone: uniqueActionCount > 0 ? 'success' : 'default',
    },
    {
      label: '回執治理',
      value: receiptActionCount,
      note: receiptActionCount > 0 ? '回執相關動作仍是主要治理主線。' : '目前頁面沒有回執動作。',
      tone: receiptActionCount > 0 ? 'warning' : 'default',
    },
    {
      label: '最新事件',
      value: latestItem ? formatDateTime(latestItem.created_at) : '無資料',
      note: latestItem ? `${getAuditActionLabel(latestItem.payload.action || 'unknown')} · ${latestItem.payload.actor_email || latestItem.user_id}` : '等待審計資料載入。',
      tone: latestItem ? 'info' : 'default',
    },
  ] as const;

  return (
    <AdminPageFrame
      eyebrow="审计追踪"
      title="审计日志"
      subtitle="追踪后台高风险动作，特别是回执认领、跟进、确认与升级等运营流程，避免出现谁改了什么却无法回溯。"
      secondaryNav={[
        { key: 'audit-filters', label: '筛选条件', description: '动作、目标与操作人过滤', targetId: 'audit-filters' },
        { key: 'audit-results', label: '审计结果', description: '记录回放与定位跳转', targetId: 'audit-results' },
      ]}
      actions={(
        <>
          <Button type="primary" icon={<ReloadOutlined />} onClick={() => void load(filters)}>
            刷新
          </Button>
        </>
      )}
      metrics={loading ? (
        <AdminLoadingState compact tip="正在同步审计数据" />
      ) : (
        <AdminMetricGrid compact className="admin-kpi-row--hero" items={metricItems} />
      )}
    >
            <div className="admin-section-stack">
        { (currentTab === 'audit-filters' || currentTab === '') && (
        <AdminPanelSection
          sectionId="audit-filters"
          title="筛选条件"
          note="可依动作、目标类型、操作人、目标 ID 与备注关键字缩小范围，快速回放运营操作。"
          chips={(
            <>
              <Tag color="blue">匹配结果 {total}</Tag>
              {filters.action ? <Tag color="geekblue">{getAuditActionLabel(filters.action)}</Tag> : null}
              {filters.targetType ? <Tag>{getAuditTargetTypeLabel(filters.targetType)}</Tag> : null}
            </>
          )}
        >
          <div className="admin-executive-band">
            {governanceBandItems.map(item => (
              <article key={item.label} className={`admin-executive-band__item is-${item.tone}`}>
                <div className="admin-executive-band__eyebrow">{item.label}</div>
                <div className="admin-executive-band__value">{item.value}</div>
                <div className="admin-executive-band__note">{item.note}</div>
              </article>
            ))}
          </div>

          <AdminFilterBar
            summary={filterSummary}
            actions={(
              <>
                <Button onClick={() => {
                  setFilters(defaultAuditFilters);
                  openAuditView(defaultAuditFilters);
                }}>
                  重设条件
                </Button>
                <Button type="primary" onClick={() => openAuditView(filters)}>
                  套用筛选
                </Button>
              </>
            )}
          >
            <Select
              value={filters.action}
              options={auditActionOptions.map(item => ({ label: item.label, value: item.value }))}
              onChange={value => setFilters(prev => ({ ...prev, action: value }))}
            />
            <Select
              value={filters.targetType}
              options={auditTargetTypeOptions.map(item => ({ label: item.label, value: item.value }))}
              onChange={value => setFilters(prev => ({ ...prev, targetType: value }))}
            />
            <Input
              placeholder="操作人信箱或角色关键字"
              value={filters.actorQuery}
              onChange={event => setFilters(prev => ({ ...prev, actorQuery: event.target.value }))}
            />
            <Input
              placeholder="目标 ID，例如 51 / trade-1"
              value={filters.targetIdQuery}
              onChange={event => setFilters(prev => ({ ...prev, targetIdQuery: event.target.value }))}
            />
            <Input
              placeholder="备注关键字"
              value={filters.noteQuery}
              onChange={event => setFilters(prev => ({ ...prev, noteQuery: event.target.value }))}
            />
            <Select
              value={filters.limit}
              options={[
                { label: '50 笔', value: 50 },
                { label: '100 笔', value: 100 },
                { label: '200 笔', value: 200 },
              ]}
              onChange={value => setFilters(prev => ({ ...prev, limit: value }))}
            />
          </AdminFilterBar>

          <div className="admin-filter-presets">
            <Button size="small" onClick={() => openAuditView({ ...defaultAuditFilters, targetType: 'message_receipts', action: '' })}>
              全部回执动作
            </Button>
            <Button size="small" onClick={() => openAuditView({ ...defaultAuditFilters, targetType: 'message_receipts', action: 'receipts-claim' })}>
              回执认领
            </Button>
            <Button size="small" onClick={() => openAuditView({ ...defaultAuditFilters, targetType: 'message_receipts', action: 'receipts-follow-up' })}>
              回执备注 / 结案
            </Button>
            <Button size="small" onClick={() => openAuditView({ ...defaultAuditFilters, targetType: 'message_receipts', action: 'receipts-ack' })}>
              回执确认
            </Button>
            <Button size="small" onClick={() => openAuditView({ ...defaultAuditFilters, targetType: 'message_receipts', action: 'receipts-escalate' })}>
              回执升级
            </Button>
            <Button size="small" onClick={() => openAuditView({ ...defaultAuditFilters, targetType: 'message_outbox', action: 'outbox-retry' })}>
              Outbox 重试
            </Button>
          </div>
        </AdminPanelSection>
        )}

        { currentTab === 'audit-results' && (
        <AdminPanelSection
          sectionId="audit-results"
          title="审计结果"
          note="每笔记录都保留操作人、动作、目标与附加资讯，方便回到对应页面或搜寻相同类型动作。"
          chips={items.length > 0 ? (
            <>
              <Tag color="blue">本页 {items.length} 笔</Tag>
              <Tag>上限 {filters.limit}</Tag>
            </>
          ) : undefined}
        >
          {loading ? (
            <AdminLoadingState tip="加载审计记录中" />
          ) : items.length === 0 ? (
            <AdminEmptyState description="目前筛选条件下没有审计记录。" />
          ) : (
            <div className="admin-list-block">
              {items.map(item => (
                <div key={item.id} className="admin-list-item">
                  <div className="admin-list-item__header">
                    <div className="admin-list-item__copy">
                      <div className="admin-list-item__title">#{item.id} · {getAuditActionMeta(item.payload.action).label}</div>
                      <div className="admin-list-item__subtitle">{item.payload.actor_email || item.user_id}</div>
                      <div className="admin-list-item__meta">{formatDateTime(item.created_at)}</div>
                    </div>

                    <div className="admin-list-item__aside">
                      <Tag color={getAuditActionMeta(item.payload.action).color}>{item.payload.action || '未知'}</Tag>
                      <Tag color="blue">{getActorRoleLabel(item.payload.actor_role)}</Tag>
                      <Tag>{item.payload.target_type || '未分类'}</Tag>
                    </div>
                  </div>

                  <div className="admin-list-item__row">
                    <div className="admin-list-item__section-title">目标</div>
                    <div className="admin-list-item__meta">
                      {(item.payload.target_ids || []).length > 0
                        ? (item.payload.target_ids || []).slice(0, 4).join(', ')
                        : '没有关联目标'}
                      {(item.payload.target_ids || []).length > 4 ? ` 等 ${(item.payload.target_ids || []).length} 项` : ''}
                    </div>
                  </div>

                  {item.payload.note ? (
                    <div className="admin-list-item__row">
                      <div className="admin-list-item__section-title">备注</div>
                      <div className="admin-list-item__meta">{item.payload.note}</div>
                    </div>
                  ) : null}

                  {item.payload.meta && Object.keys(item.payload.meta).length > 0 ? (
                    <div className="admin-list-item__row">
                      <div className="admin-list-item__section-title">附加数据</div>
                      <div className="admin-list-item__meta">
                        {Object.entries(item.payload.meta).map(([key, value]) => `${key}: ${formatMetaValue(value)}`).join(' · ')}
                      </div>
                    </div>
                  ) : null}

                  <div className="admin-list-item__row">
                    <div className="admin-list-item__actions">
                      {item.payload.target_type && (item.payload.target_ids || []).length > 0 ? (
                        <Button
                          size="small"
                          onClick={() => openAuditView({
                            ...defaultAuditFilters,
                            targetType: item.payload.target_type ?? '',
                            targetIdQuery: item.payload.target_ids?.[0] ?? '',
                            limit: 120,
                          })}
                        >
                          定位此目标
                        </Button>
                      ) : null}
                      {item.payload.action ? (
                        <Button
                          size="small"
                          onClick={() => openAuditView({
                            ...defaultAuditFilters,
                            action: item.payload.action ?? '',
                            targetType: item.payload.target_type ?? '',
                            limit: 120,
                          })}
                        >
                          查看同类动作
                        </Button>
                      ) : null}
                      {item.payload.target_type === 'user' && (item.payload.target_ids || []).length === 1 ? (
                        <Button size="small" onClick={() => navigate(adminRoute(`users/${item.payload.target_ids?.[0] ?? ''}`))}>
                          开启使用者详情
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </AdminPanelSection>
        )}
      </div>
    </AdminPageFrame>
  );
}
