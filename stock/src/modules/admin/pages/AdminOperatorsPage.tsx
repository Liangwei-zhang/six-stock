import React, { useEffect, useMemo, useState } from 'react';
import { Button, Select, Tag, message } from 'antd';
import { ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import {
  AdminEmptyState,
  AdminLoadingState,
  AdminMetricGrid,
  AdminPanelSection,
} from '../components/AdminContent';
import type { AdminMetricItem } from '../components/AdminContent';
import { AdminPageFrame } from '../components/AdminPageFrame';
import { useApi, useAuth } from '../../../hooks/useAuth';
import { appRoute } from '../../../routes';

interface OperatorItem {
  id: string;
  email: string;
  name: string | null;
  last_login_at: string | null;
  role: 'super_admin' | 'ops' | 'support' | 'auditor';
  scopes: string[];
}

const ROLE_LABELS: Record<OperatorItem['role'], string> = {
  super_admin: '超级管理员',
  ops: '运营',
  support: '客服',
  auditor: '稽核',
};

const ROLE_COLORS: Record<OperatorItem['role'], string> = {
  super_admin: 'red',
  ops: 'green',
  support: 'blue',
  auditor: 'gold',
};

const ROLE_BLUEPRINTS: Array<{
  key: OperatorItem['role'];
  summary: string;
  responsibilities: string[];
}> = [
  {
    key: 'super_admin',
    summary: '负责高风险设置、角色调整与跨模块决策，应维持最小必要人数。',
    responsibilities: ['角色分配', '高风险审批', '全域设置变更'],
  },
  {
    key: 'ops',
    summary: '偏重日常运营、分发检查与任务处理，确保用户流程稳定运转。',
    responsibilities: ['任务中心', '分发平台', '上线验收'],
  },
  {
    key: 'support',
    summary: '以用户与通知问题定位为主，快速查看账户数据与近期处理上下文。',
    responsibilities: ['用户工作台', '用户详情', '通知异常定位'],
  },
  {
    key: 'auditor',
    summary: '聚焦操作追溯与流程覆盘，避免高风险行为缺乏可稽核记录。',
    responsibilities: ['审计日志', '回执流程覆盘', '风险抽查'],
  },
];

function formatDateTime(value: string | null): string {
  if (!value) return '尚未登入';
  return new Date(value).toLocaleString('zh-CN');
}

function hasRecentLogin(value: string | null): boolean {
  if (!value) return false;
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return false;
  return Date.now() - timestamp <= 7 * 24 * 60 * 60 * 1000;
}

export default function AdminOperatorsPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const apiFetch = useApi();
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<OperatorItem[]>([]);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  useEffect(() => {
    if (!user) {
      navigate(appRoute('login'));
      return;
    }
    void load();
  }, [user, navigate]);

  const load = async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ items: OperatorItem[] }>('/admin-api/operators');
      setItems(data.items ?? []);
    } catch (err: any) {
      if (err.message === 'Admin access required' || err.message === 'HTTP 403') {
        navigate(appRoute());
        return;
      }
      message.error(err.message || '加载角色权限失败');
    } finally {
      setLoading(false);
    }
  };

  const updateRole = async (id: string, role: OperatorItem['role']) => {
    setUpdatingId(id);
    try {
      const data = await apiFetch<{ user: { id: string; role: OperatorItem['role'] } }>(`/admin-api/operators/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ role }),
      });
      setItems(prev => prev.map(item => item.id === id ? { ...item, role: data.user.role } : item));
      message.success('角色已更新');
    } catch (err: any) {
      message.error(err.message || '角色更新失败');
    } finally {
      setUpdatingId(null);
    }
  };

  const roleCounts = useMemo(
    () => items.reduce(
      (result, item) => {
        result[item.role] += 1;
        return result;
      },
      {
        super_admin: 0,
        ops: 0,
        support: 0,
        auditor: 0,
      } satisfies Record<OperatorItem['role'], number>,
    ),
    [items],
  );

  const loggedInCount = useMemo(
    () => items.filter(item => item.last_login_at).length,
    [items],
  );

  const recentLoginCount = useMemo(
    () => items.filter(item => hasRecentLogin(item.last_login_at)).length,
    [items],
  );

  const customScopeUsers = useMemo(
    () => items.filter(item => item.scopes.length > 0).length,
    [items],
  );

  const customScopeCount = useMemo(
    () => items.reduce((total, item) => total + item.scopes.length, 0),
    [items],
  );

  const metricItems: AdminMetricItem[] = [
    {
      key: 'operators',
      label: '操作者数',
      value: items.length,
      note: '白名单内可登入管理后台的人员',
    },
    {
      key: 'super-admins',
      label: '超级管理员',
      value: roleCounts.super_admin,
      note: '保留最小必要权限人数',
      tone: roleCounts.super_admin > 2 ? 'warning' : 'default',
    },
    {
      key: 'recent-logins',
      label: '7 日活跃',
      value: recentLoginCount,
      note: `有登入记录 ${loggedInCount} 位`,
      tone: recentLoginCount === 0 && items.length > 0 ? 'warning' : 'success',
    },
    {
      key: 'custom-scopes',
      label: '自订权限',
      value: customScopeCount,
      note: `分散于 ${customScopeUsers} 位操作者`,
      tone: customScopeUsers > 0 ? 'info' : 'default',
    },
  ];

  return (
    <AdminPageFrame
      eyebrow="角色控管"
      title="角色权限"
      subtitle="集中管理后台操作者角色，避免所有管理员都预设拥有最高权限。"
      secondaryNav={[
        { key: 'operator-role-matrix', label: '角色矩阵', description: '各角色责任边界与分工', targetId: 'operator-role-matrix' },
        { key: 'operator-accounts', label: '操作者列表', description: '账号、角色与自订权限', targetId: 'operator-accounts' },
      ]}
      actions={(
        <>
          <Button type="primary" icon={<ReloadOutlined />} onClick={() => void load()}>
            刷新
          </Button>
        </>
      )}
      metrics={loading ? (
        <AdminLoadingState compact tip="正在同步角色与权限设置" />
      ) : (
        <AdminMetricGrid compact className="admin-kpi-row--hero" items={metricItems} />
      )}
    >
      <div className="admin-section-stack">
        <AdminPanelSection
          sectionId="operator-role-matrix"
          title="角色矩阵"
          note="先定义每种角色应该负责什么，再回头调整个别操作者，避免权限越配越散。"
        >
          <div className="admin-grid-2 admin-grid-2--balanced">
            {ROLE_BLUEPRINTS.map((role) => (
              <div key={role.key} className="admin-list-item admin-list-item--spotlight">
                <div className="admin-list-item__header">
                  <div className="admin-list-item__copy">
                    <div className="admin-list-item__title">{ROLE_LABELS[role.key]}</div>
                    <div className="admin-list-item__subtitle">{role.summary}</div>
                  </div>
                  <div className="admin-list-item__aside">
                    <Tag color={ROLE_COLORS[role.key]}>{ROLE_LABELS[role.key]}</Tag>
                    <Tag>{roleCounts[role.key]} 位</Tag>
                  </div>
                </div>

                <div className="admin-list-item__chips admin-list-item__chips--offset">
                  {role.responsibilities.map((responsibility) => (
                    <span key={responsibility} className="mobile-soft-tag mobile-soft-tag--list">{responsibility}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </AdminPanelSection>

        <AdminPanelSection
          sectionId="operator-accounts"
          title="后台操作者"
          note="白名单信箱能进入后台，这里再把权限细分成运营、客服、稽核与超级管理员。"
          chips={items.length > 0 ? (
            <>
              <Tag color="red">超级管理员 {roleCounts.super_admin}</Tag>
              <Tag color="green">运营 {roleCounts.ops}</Tag>
              <Tag color="blue">客服 {roleCounts.support}</Tag>
              <Tag color="gold">稽核 {roleCounts.auditor}</Tag>
            </>
          ) : undefined}
        >
          {loading ? (
            <AdminLoadingState tip="加载后台操作者与权限分工中" />
          ) : items.length === 0 ? (
            <AdminEmptyState description="目前没有可管理的后台操作者。" />
          ) : (
            <div className="admin-list-block">
              {items.map(item => (
                <div key={item.id} className="admin-list-item">
                  <div className="admin-list-item__header">
                    <div className="admin-list-item__copy">
                      <div className="admin-list-item__title">{item.name || item.email}</div>
                      <div className="admin-list-item__subtitle">{item.email}</div>
                      <div className="admin-list-item__meta">最近登入 {formatDateTime(item.last_login_at)}</div>
                    </div>

                    <div className="admin-list-item__aside">
                      <Tag color={ROLE_COLORS[item.role]}>{ROLE_LABELS[item.role]}</Tag>
                      <Tag>{item.scopes.length > 0 ? `自订权限 ${item.scopes.length}` : '预设权限'}</Tag>
                    </div>
                  </div>

                  <div className="admin-list-item__row">
                    <div className="admin-list-item__section-title">权限范围</div>
                    {item.scopes.length > 0 ? (
                      <div className="admin-list-item__chips">
                        {item.scopes.map(scope => (
                          <Tag key={scope}>
                            <SafetyCertificateOutlined /> {scope}
                          </Tag>
                        ))}
                      </div>
                    ) : (
                      <div className="admin-list-item__empty">目前沿用角色预设权限。</div>
                    )}
                  </div>

                  <div className="admin-list-item__row">
                    <div className="admin-list-item__actions">
                      <Select
                        value={item.role}
                        loading={updatingId === item.id}
                        options={[
                          { label: '超级管理员', value: 'super_admin' },
                          { label: '运营', value: 'ops' },
                          { label: '客服', value: 'support' },
                          { label: '稽核', value: 'auditor' },
                        ]}
                        onChange={value => void updateRole(item.id, value)}
                      />
                    </div>
                    <div className="admin-list-item__note">角色更新后会立即影响该操作者可进入的管理后台能力。</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </AdminPanelSection>
      </div>
    </AdminPageFrame>
  );
}
