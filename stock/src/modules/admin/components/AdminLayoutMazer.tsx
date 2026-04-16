import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../../hooks/useAuth';
import {
  ApiOutlined,
  UserOutlined,
  NotificationOutlined,
  SafetyCertificateOutlined,
  UnorderedListOutlined,
  AuditOutlined,
  CheckCircleOutlined,
  MenuOutlined,
  CloseOutlined,
  LogoutOutlined,
  RightOutlined,
  SearchOutlined,
  CloseCircleFilled,
} from '@ant-design/icons';
import { adminRoute, appLoginRoute, appRoute } from '../../../routes';

// 側欄營運模組的重組歷程保留於 scripts/frontend-fix-history/fix-mazer.cjs。

interface AdminSubModule {
  key: string;
  label: string;
  description: string;
  to: string;
}

interface AdminPrimaryGroup {
  key: string;
  label: string;
  summary: string;
  icon: React.ReactElement;
  modules: AdminSubModule[];
}

const ADMIN_MENU_GROUPS: AdminPrimaryGroup[] = [
  {
    key: 'workspace',
    label: '用戶工作台',
    summary: '會員與策略決策工作線',
    icon: <UserOutlined />,
    modules: [
      {
        key: 'users-overview',
        label: '總覽台',
        description: '焦點會員與策略溫度',
        to: `${adminRoute('users')}#users-overview`,
      },
      {
        key: 'user-detail',
        label: '會員工作台',
        description: '單一會員四條工作線',
        to: `${adminRoute('users')}#user-detail`,
      },
      {
        key: 'signal-filters',
        label: '訊號查詢條件',
        description: '統一刷新統計與健康度',
        to: `${adminRoute('users')}#signal-filters`,
      },
      {
        key: 'strategy-health',
        label: '策略觀測中心',
        description: '退化與滾動比較',
        to: `${adminRoute('users')}#strategy-health`,
      },
    ]
  },
  {
    key: 'operation',
    label: '訊息營運中心',
    summary: '分發、任務與追蹤',
    icon: <NotificationOutlined />,
    modules: [
      {
        key: 'distribution',
        label: '訊息分發',
        description: '運行態、通道與設備',
        to: adminRoute('distribution'),
      },
      {
        key: 'tasks',
        label: '任務中心',
        description: '回執與 Outbox',
        to: adminRoute('tasks'),
      },
      {
        key: 'audit',
        label: '審計日誌',
        description: '高風險操作記錄',
        to: adminRoute('audit'),
      },
    ]
  },
  {
    key: 'analysis',
    label: 'AI 研判中心',
    summary: 'TradingAgents 送單與結果追蹤',
    icon: <ApiOutlined />,
    modules: [
      {
        key: 'tradingagents-runtime',
        label: 'TradingAgents 控台',
        description: '接線狀態與手動送單',
        to: `${adminRoute('tradingagents')}#tradingagents-runtime`,
      },
      {
        key: 'tradingagents-history',
        label: '任務結果',
        description: '歷史任務與 payload 詳情',
        to: `${adminRoute('tradingagents')}#tradingagents-history`,
      },
    ]
  },
  {
    key: 'governance',
    label: '平台治理',
    summary: '權限與上線門檻',
    icon: <SafetyCertificateOutlined />,
    modules: [
      {
        key: 'operator-role-matrix',
        label: '角色矩陣',
        description: '職責邊界與權限分工',
        to: `${adminRoute('operators')}#operator-role-matrix`,
      },
      {
        key: 'operator-accounts',
        label: '操作者列表',
        description: '帳號、角色與自訂權限',
        to: `${adminRoute('operators')}#operator-accounts`,
      },
      {
        key: 'acceptance-summary',
        label: '驗收摘要',
        description: '整體健康度與核心指標',
        to: `${adminRoute('acceptance')}#acceptance-summary`,
      },
      {
        key: 'acceptance-blockers',
        label: '阻塞項目',
        description: '上線前必清風險',
        to: `${adminRoute('acceptance')}#acceptance-blockers`,
      },
    ]
  }
];

const QUICK_LINKS = [
  { label: '任務中心', to: `${adminRoute('tasks')}#task-failures`, icon: <UnorderedListOutlined /> },
  { label: 'TradingAgents', to: `${adminRoute('tradingagents')}#tradingagents-submit`, icon: <ApiOutlined /> },
  { label: '審計日誌', to: `${adminRoute('audit')}#audit-filters`, icon: <AuditOutlined /> },
  { label: '上線驗收', to: `${adminRoute('acceptance')}#acceptance-summary`, icon: <CheckCircleOutlined /> },
];

function splitRoute(target: string): { path: string; hash: string } {
  const [path, section] = target.split('#');
  return {
    path,
    hash: section ? `#${section}` : '',
  };
}

export const AdminLayoutMazer: React.FC = () => {
  const { pathname, hash, search } = useLocation();
  const { user, logout } = useAuth();
  const [sidebarActive, setSidebarActive] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth >= 992));
  const [expandedGroupKey, setExpandedGroupKey] = useState<string>(ADMIN_MENU_GROUPS[0]?.key ?? 'workspace');
  const [navQuery, setNavQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const normalizedQuery = navQuery.trim().toLowerCase();

  const filteredGroups = useMemo(() => {
    if (!normalizedQuery) return ADMIN_MENU_GROUPS;

    const next = ADMIN_MENU_GROUPS.map((group) => {
      const groupMatched = `${group.label} ${group.summary}`.toLowerCase().includes(normalizedQuery);
      if (groupMatched) return group;

      const modules = group.modules.filter((module) => (`${module.label} ${module.description}`).toLowerCase().includes(normalizedQuery));
      if (modules.length === 0) return null;
      return {
        ...group,
        modules,
      };
    }).filter((group): group is AdminPrimaryGroup => group !== null);

    return next;
  }, [normalizedQuery]);

  const filteredQuickLinks = useMemo(() => {
    if (!normalizedQuery) return QUICK_LINKS;
    return QUICK_LINKS.filter(linkItem => linkItem.label.toLowerCase().includes(normalizedQuery));
  }, [normalizedQuery]);

  const adminReturnPath = useMemo(() => `${pathname}${search}${hash}`, [hash, pathname, search]);
  const signInPath = useMemo(() => appLoginRoute(adminReturnPath), [adminReturnPath]);

  const activeState = useMemo(() => {
    const fallbackGroup = ADMIN_MENU_GROUPS[0];
    const fallbackModule = fallbackGroup?.modules[0];

    for (const group of ADMIN_MENU_GROUPS) {
      const modulesInPage = group.modules.filter((module) => splitRoute(module.to).path === pathname);
      if (modulesInPage.length === 0) continue;

      const exactModule = modulesInPage.find((module) => splitRoute(module.to).hash === hash && hash !== '');
      return {
        group,
        module: exactModule ?? modulesInPage[0],
      };
    }

    return {
      group: fallbackGroup,
      module: fallbackModule,
    };
  }, [hash, pathname]);

  useEffect(() => {
    if (window.innerWidth < 992) {
      setSidebarActive(false);
    }
  }, [pathname, hash]);

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 992) {
        setSidebarActive(true);
        return;
      }

      setSidebarActive(false);
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    if (activeState.group) {
      setExpandedGroupKey(activeState.group.key);
    }
  }, [activeState.group]);

  useEffect(() => {
    const handleKeydown = (event: KeyboardEvent) => {
      const isQuickSearch = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
      if (isQuickSearch) {
        event.preventDefault();
        if (window.innerWidth < 992) {
          setSidebarActive(true);
        }
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }

      if (event.key === 'Escape' && sidebarActive && window.innerWidth < 992) {
        setSidebarActive(false);
      }
    };

    window.addEventListener('keydown', handleKeydown);
    return () => window.removeEventListener('keydown', handleKeydown);
  }, [sidebarActive]);

  const toggleSidebar = () => {
    setSidebarActive(!sidebarActive);
  };

  const handleNavigate = () => {
    if (window.innerWidth < 992) {
      setSidebarActive(false);
    }
  };

  return (
    <div className="admin-redesign-shell admin-redesign-shell--pearl">
      <aside className={`admin-redesign-sidebar ${sidebarActive ? 'is-open' : ''}`}>
        <div className="admin-redesign-sidebar__inner">
          <div className="admin-redesign-brand">
            <Link to={adminRoute('users')} className="admin-redesign-brand__link" onClick={handleNavigate}>
              <span className="admin-redesign-brand__mark">SA</span>
              <span className="admin-redesign-brand__copy">
                <span className="admin-redesign-brand__title">Atlas Console</span>
                <span className="admin-redesign-brand__subtitle">信号运营 / 审计 / 交付中枢</span>
              </span>
            </Link>
            <button
              type="button"
              className="admin-redesign-sidebar__close d-lg-none"
              onClick={toggleSidebar}
              aria-label="關閉側欄"
            >
              <CloseOutlined />
            </button>
          </div>

          <div className="admin-redesign-sidebar__eyebrow">一級選單</div>

          <div className="admin-redesign-sidebar__tools">
            <div className="admin-redesign-sidebar__search-wrap">
              <SearchOutlined className="admin-redesign-sidebar__search-icon" />
              <input
                ref={searchInputRef}
                type="search"
                className="admin-redesign-sidebar__search"
                value={navQuery}
                onChange={(event) => setNavQuery(event.target.value)}
                placeholder="搜尋模組、頁面、功能"
                aria-label="搜尋後台功能"
              />
              {navQuery ? (
                <button
                  type="button"
                  className="admin-redesign-sidebar__search-clear"
                  onClick={() => setNavQuery('')}
                  aria-label="清空搜尋"
                >
                  <CloseCircleFilled />
                </button>
              ) : null}
            </div>
            <span className="admin-redesign-sidebar__search-hint">Ctrl/⌘+K</span>
          </div>

          <nav className="admin-redesign-nav" aria-label="後台主導覽">
            {filteredGroups.map((group) => {
              const isExpanded = normalizedQuery ? true : expandedGroupKey === group.key;
              const isActiveGroup = activeState.group?.key === group.key;

              return (
                <section key={group.key} className={`admin-redesign-group ${isActiveGroup ? 'is-active' : ''}`}>
                  <button
                    type="button"
                    className={`admin-redesign-group__trigger ${isExpanded ? 'is-open' : ''}`}
                    onClick={() => setExpandedGroupKey(isExpanded ? '' : group.key)}
                    aria-expanded={isExpanded}
                  >
                    <span className="admin-redesign-group__icon">{group.icon}</span>
                    <span className="admin-redesign-group__copy">
                      <span className="admin-redesign-group__label">{group.label}</span>
                      <span className="admin-redesign-group__summary">{group.summary}</span>
                    </span>
                    <RightOutlined className={`admin-redesign-group__arrow ${isExpanded ? 'is-open' : ''}`} />
                  </button>

                  {isExpanded ? (
                    <ul className="admin-redesign-subnav">
                      {group.modules.map((module) => {
                        const { path, hash: targetHash } = splitRoute(module.to);
                        const isModuleActive = pathname === path && (hash === targetHash || (hash === '' && activeState.module?.key === module.key));

                        return (
                          <li key={module.key} className="admin-redesign-subnav__item">
                            <Link
                              to={module.to}
                              className={`admin-redesign-subnav__link ${isModuleActive ? 'is-active' : ''}`}
                              onClick={handleNavigate}
                            >
                              <span className="admin-redesign-subnav__label">{module.label}</span>
                              <span className="admin-redesign-subnav__description">{module.description}</span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </section>
              );
            })}

            {filteredGroups.length === 0 ? (
              <div className="admin-redesign-nav__empty">沒有符合項目，請換個關鍵字。</div>
            ) : null}
          </nav>

          <div className="admin-redesign-sidebar__quicklinks">
            <div className="admin-redesign-sidebar__eyebrow">快捷入口</div>
            <div className="admin-redesign-quicklinks">
              {filteredQuickLinks.map((linkItem) => (
                <Link
                  key={linkItem.label}
                  to={linkItem.to}
                  className="admin-redesign-quicklink"
                  onClick={handleNavigate}
                >
                  {React.cloneElement(linkItem.icon, { className: 'admin-redesign-quicklink__icon' })}
                  <span>{linkItem.label}</span>
                </Link>
              ))}

              {filteredQuickLinks.length === 0 ? (
                <div className="admin-redesign-nav__empty">目前搜尋條件下無快捷入口。</div>
              ) : null}
            </div>
          </div>

          <div className="admin-redesign-sidebar__footer">
            <div className="admin-redesign-user__label">{user ? '登入者' : '訪問狀態'}</div>
            <div className="admin-redesign-user__name">{user?.name || 'Admin Access'}</div>
            <div className="admin-redesign-user__email">{user?.email || 'sign-in required'}</div>
            {user ? (
              <button type="button" className="admin-redesign-logout" onClick={() => { void logout(); }}>
                <LogoutOutlined />
                <span>登出</span>
              </button>
            ) : (
              <Link to={signInPath} className="admin-redesign-logout admin-redesign-logout--link">
                <UserOutlined />
                <span>前往登入</span>
              </Link>
            )}
          </div>
        </div>
      </aside>

      {sidebarActive ? <button type="button" className="admin-redesign-backdrop d-lg-none" onClick={toggleSidebar} aria-label="關閉選單" /> : null}

      <div className="admin-redesign-main">
        <header className="admin-redesign-topbar">
          <button
            type="button"
            className="admin-redesign-topbar__menu d-lg-none"
            onClick={toggleSidebar}
            aria-label="開啟側欄"
          >
            <MenuOutlined />
          </button>

          <div className="admin-redesign-topbar__copy">
            <div className="admin-redesign-topbar__eyebrow">目前模組</div>
            <div className="admin-redesign-topbar__version">Atlas Ops 3.0</div>
            <h2 className="admin-redesign-topbar__title">
              {activeState.group?.label || '管理後台'} / {activeState.module?.label || '總覽'}
            </h2>
            <p className="admin-redesign-topbar__description">{activeState.module?.description || '請從左側選單進入功能模組。'}</p>
          </div>

          <div className="admin-redesign-topbar__meta">
            <span className="admin-redesign-topbar__meta-label">{user ? '操作帳號' : '訪問狀態'}</span>
            <strong>{user?.name || user?.email || '等待登入'}</strong>
          </div>
        </header>

        <main className="admin-redesign-content">
          {user ? (
            <Outlet />
          ) : (
            <section className="admin-access-gate">
              <div className="admin-access-gate__eyebrow">Atlas Console Access</div>
              <h1 className="admin-access-gate__title">管理後台需要身份驗證</h1>
              <p className="admin-access-gate__description">
                為了保護分發、審計、AI 研判與上線治理能力，請先使用同一個帳戶登入。登入完成後會自動返回當前後台頁面。
              </p>
              <div className="admin-access-gate__actions">
                <Link to={signInPath} className="admin-access-gate__action admin-access-gate__action--primary">
                  前往登入
                </Link>
                <Link to={appRoute()} className="admin-access-gate__action admin-access-gate__action--secondary">
                  先看訂閱端
                </Link>
              </div>
              <div className="admin-access-gate__grid">
                <div className="admin-access-gate__card">
                  <span className="admin-access-gate__card-label">返回位置</span>
                  <strong className="admin-access-gate__card-value">{pathname}</strong>
                  <span className="admin-access-gate__card-note">登入成功後會自動帶回目前這個管理模組。</span>
                </div>
                <div className="admin-access-gate__card">
                  <span className="admin-access-gate__card-label">工作範圍</span>
                  <strong className="admin-access-gate__card-value">Distribution / Tasks / Audit</strong>
                  <span className="admin-access-gate__card-note">保留分發、任務、TradingAgents 與驗收治理的專屬入口。</span>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>
    </div>
  );
};
