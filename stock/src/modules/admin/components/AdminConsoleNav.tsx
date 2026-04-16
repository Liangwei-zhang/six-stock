import React from 'react';
import {
  ApiOutlined,
  AuditOutlined,
  CheckCircleOutlined,
  NotificationOutlined,
  SafetyCertificateOutlined,
  UnorderedListOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { adminRoute } from '../../../routes';

function joinClassNames(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

export const ADMIN_CONSOLE_ITEMS = [
  {
    label: '用户工作台',
    shortLabel: '用户',
    description: '帐户、套餐与策略总览',
    to: adminRoute('users'),
    icon: <UserOutlined />,
  },
  {
    label: '分发平台',
    shortLabel: '分发',
    description: 'Push、Outbox 与回执状态',
    to: adminRoute('distribution'),
    icon: <NotificationOutlined />,
  },
  {
    label: '任务中心',
    shortLabel: '任务',
    description: '失败、积压与人工跟进处理',
    to: adminRoute('tasks'),
    icon: <UnorderedListOutlined />,
  },
  {
    label: 'TradingAgents',
    shortLabel: 'TA',
    description: 'AI 深度研判送單與追蹤',
    to: adminRoute('tradingagents'),
    icon: <ApiOutlined />,
  },
  {
    label: '角色权限',
    shortLabel: '权限',
    description: '操作者角色与 scope 管理',
    to: adminRoute('operators'),
    icon: <SafetyCertificateOutlined />,
  },
  {
    label: '审计日志',
    shortLabel: '审计',
    description: '高风险后台行为追踪',
    to: adminRoute('audit'),
    icon: <AuditOutlined />,
  },
  {
    label: '上线验收',
    shortLabel: '验收',
    description: '上线前健康度与阻塞检查',
    to: adminRoute('acceptance'),
    icon: <CheckCircleOutlined />,
  },
] as const;

export interface AdminSecondaryNavItem {
  key?: string;
  label: React.ReactNode;
  description?: React.ReactNode;
  targetId: string;
}

interface AdminConsoleNavProps {
  variant?: 'sidebar' | 'pills';
  onNavigate?: () => void;
}

export const AdminConsoleNav: React.FC<AdminConsoleNavProps> = ({ variant = 'sidebar', onNavigate }) => {
  const { pathname } = useLocation();
  const isSidebar = variant === 'sidebar';

  return (
    <ul
      className={joinClassNames(
        'navbar-nav',
        'admin-console-nav',
        isSidebar ? 'admin-console-nav--sidebar pt-lg-3' : 'admin-console-nav--pills',
      )}
    >
      {ADMIN_CONSOLE_ITEMS.map((item) => {
        const active = pathname === item.to || pathname.startsWith(`${item.to}/`);

        return (
          <li className={joinClassNames('nav-item', active && 'active')} key={item.to}>
            <Link
              to={item.to}
              className={joinClassNames('nav-link', 'admin-console-nav__item', active && 'active')}
              onClick={onNavigate}
            >
              <span className="admin-console-nav__icon">
                {item.icon}
              </span>
              <span className="admin-console-nav__copy">
                <span className="admin-console-nav__label">{isSidebar ? item.label : item.shortLabel}</span>
                {isSidebar ? <span className="admin-console-nav__description">{item.description}</span> : null}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
};

interface AdminSecondaryNavProps {
  items: AdminSecondaryNavItem[];
  onNavigate?: () => void;
  variant?: 'stack' | 'pills';
  eyebrow?: React.ReactNode | null;
}

export const AdminSecondaryNav: React.FC<AdminSecondaryNavProps> = ({
  items,
  onNavigate,
  variant = 'stack',
  eyebrow = '功能模块',
}) => {
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();
  const isPillVariant = variant === 'pills';

  if (items.length === 0) return null;

  const handleSelect = (targetId: string) => {
    if (hash === `#${targetId}`) {
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      onNavigate?.();
      return;
    }

    navigate(`${pathname}#${targetId}`, { replace: true });
    onNavigate?.();
  };

  return (
    <div className={joinClassNames('admin-secondary-nav', isPillVariant && 'admin-secondary-nav--pills')}>
      {!isPillVariant && eyebrow !== null ? <div className="admin-secondary-nav__eyebrow">{eyebrow}</div> : null}
      <ul className={joinClassNames('admin-secondary-nav__list', isPillVariant && 'admin-secondary-nav__list--pills')}>
        {items.map((item) => {
          const active = hash === `#${item.targetId}`;

          return (
            <li className="admin-secondary-nav__entry" key={item.key ?? item.targetId}>
              <button
                type="button"
                className={joinClassNames(
                  'admin-secondary-nav__button',
                  isPillVariant && 'admin-secondary-nav__button--pill',
                  active && 'active'
                )}
                onClick={() => handleSelect(item.targetId)}
              >
                <span className="admin-secondary-nav__label">{item.label}</span>
                {!isPillVariant && item.description ? <span className="admin-secondary-nav__description">{item.description}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default AdminConsoleNav;
