import React, { useEffect, useState } from 'react';
import { Button, Select, Switch, Tag, message } from 'antd';
import { ArrowLeftOutlined, MailOutlined, ReloadOutlined } from '@ant-design/icons';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AdminEmptyState,
  AdminLoadingState,
  AdminMetricGrid,
  AdminPanelSection,
} from '../components/AdminContent';
import type { AdminMetricItem } from '../components/AdminContent';
import { AdminPageFrame } from '../components/AdminPageFrame';
import { useApi, useAuth } from '../../../hooks/useAuth';
import { adminRoute, appRoute } from '../../../routes';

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

const PLAN_LIMITS: Record<'free' | 'pro' | 'max', { watchlist: number; portfolio: number }> = {
  free: { watchlist: 5, portfolio: 3 },
  pro: { watchlist: 10, portfolio: 6 },
  max: { watchlist: 20, portfolio: 12 },
};

const PLAN_LABELS: Record<'free' | 'pro' | 'max', string> = {
  free: '免费方案',
  pro: 'PRO 方案',
  max: 'MAX 方案',
};

function formatDateTime(value: string | null): string {
  if (!value) return '尚无数据';
  return new Date(value).toLocaleString('zh-CN');
}

function getPlanTagColor(plan: AdminUserDetail['user']['plan']): string {
  if (plan === 'max') return 'purple';
  if (plan === 'pro') return 'blue';
  return 'default';
}

function getEmailStatusColor(status: string): string {
  if (status === 'sent') return 'green';
  if (status === 'failed') return 'red';
  return 'gold';
}

function getEmailStatusLabel(status: string): string {
  if (status === 'sent') return '已寄送';
  if (status === 'failed') return '寄送失败';
  if (status === 'queued') return '队列中';
  return status;
}

function getPriorityColor(priority: number): string {
  if (priority >= 8) return 'volcano';
  if (priority >= 5) return 'gold';
  return 'blue';
}

export default function AdminUserDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }
    if (!id) {
      setLoading(false);
      return;
    }
    void load();
  }, [user, id, navigate]);

  const load = async () => {
    if (!id) return;
    setLoading(true);
    try {
      const next = await apiFetch<AdminUserDetail>(`/admin-api/users/${id}`);
      setDetail(next);
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '加载使用者详情失败');
    } finally {
      setLoading(false);
    }
  };

  const updateUser = async (payload: { plan?: 'free' | 'pro' | 'max'; is_active?: boolean }) => {
    if (!id || !detail) return;
    setUpdating(true);
    try {
      await apiFetch(`/admin-api/users/${id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      await load();
      message.success('使用者已更新');
    } catch (err: any) {
      message.error(err.message || '更新失败');
    } finally {
      setUpdating(false);
    }
  };

  const planLimits = detail ? PLAN_LIMITS[detail.user.plan] : null;
  const watchlistRemaining = detail && planLimits ? Math.max(planLimits.watchlist - detail.watchlist.length, 0) : 0;
  const portfolioRemaining = detail && planLimits ? Math.max(planLimits.portfolio - detail.portfolio.length, 0) : 0;

  const frameMetricItems: AdminMetricItem[] = detail && planLimits ? [
    {
      key: 'status',
      label: '账户状态',
      value: detail.user.is_active ? '启用中' : '已停用',
      note: detail.user.last_login_at ? `最近登入 ${formatDateTime(detail.user.last_login_at)}` : '尚未有登入记录',
      tone: detail.user.is_active ? 'success' : 'danger',
    },
    {
      key: 'plan',
      label: '套餐方案',
      value: PLAN_LABELS[detail.user.plan],
      note: `关注上限 ${planLimits.watchlist} 档，持仓上限 ${planLimits.portfolio} 档`,
      tone: detail.user.plan === 'max' ? 'info' : 'default',
    },
    {
      key: 'watchlist',
      label: '关注清单',
      value: `${detail.watchlist.length} / ${planLimits.watchlist}`,
      note: watchlistRemaining > 0 ? `剩余 ${watchlistRemaining} 档额度` : '已达方案上限',
      tone: watchlistRemaining === 0 && detail.watchlist.length > 0 ? 'warning' : 'default',
    },
    {
      key: 'portfolio',
      label: '持仓',
      value: `${detail.portfolio.length} / ${planLimits.portfolio}`,
      note: portfolioRemaining > 0 ? `剩余 ${portfolioRemaining} 档额度` : '已达方案上限',
      tone: portfolioRemaining === 0 && detail.portfolio.length > 0 ? 'warning' : 'default',
    },
    {
      key: 'emails',
      label: '邮件记录',
      value: detail.emails.length,
      note: detail.emails[0] ? `最新建立于 ${formatDateTime(detail.emails[0].created_at)}` : '目前没有邮件记录',
    },
  ] : [];

  const accountMetricItems: AdminMetricItem[] = detail ? [
    {
      key: 'capital',
      label: '总资金',
      value: `${detail.account.currency} ${detail.account.total_capital}`,
      note: '目前账户资金设置',
      tone: 'info',
    },
    {
      key: 'created',
      label: '建立时间',
      value: formatDateTime(detail.user.created_at),
      note: '建立使用者账户的时间',
    },
    {
      key: 'last-login',
      label: '最近登入',
      value: detail.user.last_login_at ? formatDateTime(detail.user.last_login_at) : '尚未登入',
      note: '用来判断账户近期活跃度',
    },
    {
      key: 'locale',
      label: '语系 / 时区',
      value: detail.user.locale,
      note: detail.user.timezone,
    },
  ] : [];

  return (
    <AdminPageFrame
      eyebrow="使用者详情"
      title="使用者详情"
      subtitle="独立详情页适合从搜寻结果、任务异常或运营工单直接进入，不依赖列表上下文。"
      actions={(
        <>
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(adminRoute('users'))}>
            返回使用者工作台
          </Button>
          <Button type="primary" icon={<ReloadOutlined />} onClick={() => void load()}>
            刷新
          </Button>
        </>
      )}
      metrics={loading ? (
        <AdminLoadingState compact tip="正在同步使用者数据" />
      ) : detail ? (
        <AdminMetricGrid compact className="admin-kpi-row--hero" items={frameMetricItems} />
      ) : undefined}
    >
      {loading ? (
        <AdminLoadingState tip="加载使用者账户、方案与讯息轨迹中" />
      ) : !detail ? (
        <AdminEmptyState description="找不到这位使用者的详情数据。" />
      ) : (
        <div className="admin-section-stack">
          <AdminPanelSection
            title="账户概览"
            note="快速查看账户状态、方案额度、资金设置与近期活跃度。"
            chips={(
              <>
                <Tag color={detail.user.is_active ? 'green' : 'red'}>{detail.user.is_active ? '已启用' : '已停用'}</Tag>
                <Tag color="blue">{detail.user.locale}</Tag>
                <Tag>{detail.user.timezone}</Tag>
              </>
            )}
            actions={(
              <>
                <Select
                  value={detail.user.plan}
                  loading={updating}
                  options={[
                    { label: '免费方案', value: 'free' },
                    { label: 'PRO 方案', value: 'pro' },
                    { label: 'MAX 方案', value: 'max' },
                  ]}
                  onChange={value => void updateUser({ plan: value as AdminUserDetail['user']['plan'] })}
                />
                <Switch
                  checkedChildren="启用"
                  unCheckedChildren="停用"
                  checked={detail.user.is_active}
                  loading={updating}
                  onChange={checked => void updateUser({ is_active: checked })}
                />
              </>
            )}
          >
            <div className="admin-list-item admin-list-item--spotlight">
              <div className="admin-list-item__header">
                <div className="admin-list-item__copy">
                  <div className="admin-list-item__title">{detail.user.name || detail.user.email}</div>
                  <div className="admin-list-item__subtitle">{detail.user.email}</div>
                  <div className="admin-list-item__meta">使用者 ID {detail.user.id}</div>
                </div>

                <div className="admin-list-item__aside">
                  <Tag color={getPlanTagColor(detail.user.plan)}>{PLAN_LABELS[detail.user.plan]}</Tag>
                  <Tag color={detail.user.is_active ? 'green' : 'red'}>{detail.user.is_active ? '启用中' : '已停用'}</Tag>
                </div>
              </div>

              <div className="admin-list-item__row">
                <div className="admin-list-item__section-title">活动资讯</div>
                <div className="admin-list-item__meta">建立于 {formatDateTime(detail.user.created_at)}</div>
                <div className="admin-list-item__meta">
                  {detail.user.last_login_at ? `最近登入 ${formatDateTime(detail.user.last_login_at)}` : '目前还没有登入记录'}
                </div>
              </div>

              <div className="admin-list-item__row">
                <div className="admin-list-item__section-title">账户设置</div>
                <div className="admin-list-item__meta">语系 {detail.user.locale} · 时区 {detail.user.timezone}</div>
                <div className="admin-list-item__note">方案与启用状态调整后，会立即影响该使用者在订阅端可使用的功能。</div>
              </div>
            </div>

            <AdminMetricGrid items={accountMetricItems} />
          </AdminPanelSection>

          <div className="admin-grid-2 admin-grid-2--balanced">
            <AdminPanelSection
              title="关注清单"
              note="列出这位使用者目前追踪的标的、提醒状态与最小分数门槛。"
              chips={planLimits ? <Tag color="blue">已用 {detail.watchlist.length} / {planLimits.watchlist}</Tag> : undefined}
            >
              {detail.watchlist.length === 0 ? (
                <AdminEmptyState compact description="目前没有关注标的。" />
              ) : (
                <div className="admin-list-block">
                  {detail.watchlist.map(item => (
                    <div key={item.id} className="admin-list-item">
                      <div className="admin-list-item__header">
                        <div className="admin-list-item__copy">
                          <div className="admin-list-item__title">{item.symbol}</div>
                          <div className="admin-list-item__subtitle">最小分数 {item.min_score}</div>
                          <div className="admin-list-item__meta">建立于 {formatDateTime(item.created_at)}</div>
                        </div>

                        <div className="admin-list-item__aside">
                          <Tag color={item.notify ? 'green' : 'default'}>{item.notify ? '提醒开启' : '提醒关闭'}</Tag>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </AdminPanelSection>

            <AdminPanelSection
              title="持仓"
              note="查看目前持仓规模、成本与停利停损设置，方便处理交易异常。"
              chips={planLimits ? <Tag color="blue">已用 {detail.portfolio.length} / {planLimits.portfolio}</Tag> : undefined}
            >
              {detail.portfolio.length === 0 ? (
                <AdminEmptyState compact description="目前没有持仓数据。" />
              ) : (
                <div className="admin-list-block">
                  {detail.portfolio.map(item => (
                    <div key={item.id} className="admin-list-item">
                      <div className="admin-list-item__header">
                        <div className="admin-list-item__copy">
                          <div className="admin-list-item__title">{item.symbol}</div>
                          <div className="admin-list-item__subtitle">{item.shares} 股 · 成本 {detail.account.currency} {item.avg_cost}</div>
                          <div className="admin-list-item__meta">更新于 {formatDateTime(item.updated_at)}</div>
                        </div>

                        <div className="admin-list-item__aside">
                          <Tag color={item.notify ? 'green' : 'default'}>{item.notify ? '提醒开启' : '提醒关闭'}</Tag>
                        </div>
                      </div>

                      <div className="admin-list-item__row">
                        <div className="admin-list-item__meta admin-list-item__meta--strong">部位 {detail.account.currency} {item.total_capital}</div>
                        <div className="admin-list-item__meta">
                          停利 {(Number(item.target_profit) * 100).toFixed(0)}% · 停损 {(Number(item.stop_loss) * 100).toFixed(0)}%
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </AdminPanelSection>
          </div>

          <AdminPanelSection
            title={<><MailOutlined /> 邮件记录</>}
            note="保留最近邮件建立与送达状态，方便从通知问题回推到使用者层级。"
          >
            {detail.emails.length === 0 ? (
              <AdminEmptyState compact description="目前没有邮件记录。" />
            ) : (
              <div className="admin-list-block">
                {detail.emails.map(item => (
                  <div key={item.id} className="admin-list-item">
                    <div className="admin-list-item__header">
                      <div className="admin-list-item__copy">
                        <div className="admin-list-item__title">{item.subject}</div>
                        <div className="admin-list-item__subtitle">{item.email}</div>
                        <div className="admin-list-item__meta">
                          建立于 {formatDateTime(item.created_at)}
                          {item.sent_at ? ` · 寄送于 ${formatDateTime(item.sent_at)}` : ''}
                        </div>
                      </div>

                      <div className="admin-list-item__aside">
                        <Tag color={getEmailStatusColor(item.status)}>{getEmailStatusLabel(item.status)}</Tag>
                        <Tag color={getPriorityColor(item.priority)}>P{item.priority}</Tag>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </AdminPanelSection>
        </div>
      )}
    </AdminPageFrame>
  );
}
