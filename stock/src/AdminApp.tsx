import React, { Suspense, lazy, useEffect } from 'react';
import { ConfigProvider } from 'antd';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShellLoader } from './components/AppShellLoader';
import { useSimplifiedChinese } from './hooks/useSimplifiedChinese';
import { AdminLayoutMazer } from './modules/admin/components/AdminLayoutMazer';
import { useI18n } from './i18n';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { getSurfaceAntdTheme } from './core/uiproTheme';
import { useSurfaceTheme } from './hooks/useSurfaceTheme';
import './admin-pearl-theme.css';
import './admin-atlas.css';
import './surface-reboot.css';

const AdminPage = lazy(() => lazyWithRetry(() => import('./modules/admin/pages/AdminPage'), 'admin-root'));
const AdminDistributionPage = lazy(() => lazyWithRetry(() => import('./modules/admin/pages/AdminDistributionPage'), 'admin-distribution'));
const AdminTasksPage = lazy(() => lazyWithRetry(() => import('./modules/admin/pages/AdminTasksPage'), 'admin-tasks'));
const AdminTradingAgentsPage = lazy(() => lazyWithRetry(() => import('./modules/admin/pages/AdminTradingAgentsPage'), 'admin-tradingagents'));
const AdminOperatorsPage = lazy(() => lazyWithRetry(() => import('./modules/admin/pages/AdminOperatorsPage'), 'admin-operators'));
const AdminAuditPage = lazy(() => lazyWithRetry(() => import('./modules/admin/pages/AdminAuditPage'), 'admin-audit'));
const AdminUserDetailPage = lazy(() => lazyWithRetry(() => import('./modules/admin/pages/AdminUserDetailPage'), 'admin-user-detail'));
const AdminAcceptancePage = lazy(() => lazyWithRetry(() => import('./modules/admin/pages/AdminAcceptancePage'), 'admin-acceptance'));

export const AdminApp: React.FC = () => {
  const { antdLocale } = useI18n();
  useSimplifiedChinese();
  useSurfaceTheme('admin', ['admin-console-body']);

  useEffect(() => {
    const previousTheme = document.documentElement.getAttribute('data-bs-theme');

    document.documentElement.setAttribute('data-bs-theme', 'light');

    return () => {
      if (previousTheme === null) {
        document.documentElement.removeAttribute('data-bs-theme');
      } else {
        document.documentElement.setAttribute('data-bs-theme', previousTheme);
      }
    };
  }, []);

  return (
    <ConfigProvider locale={antdLocale} theme={getSurfaceAntdTheme('admin')}>
      <div className="admin-app-root admin-console-page">
        <Suspense
          fallback={(
            <AppShellLoader
              variant="admin"
              title="正在载入管理后台"
              subtitle="同步会员、分发、验收与治理资料，准备接管今日运营视图。"
            />
          )}
        >
          <Routes>
            <Route element={<AdminLayoutMazer />}>
              <Route index element={<AdminPage />} />
              <Route path="users" element={<AdminPage />} />
              <Route path="users/:id" element={<AdminUserDetailPage />} />
              <Route path="distribution" element={<AdminDistributionPage />} />
              <Route path="tasks" element={<AdminTasksPage />} />
              <Route path="tradingagents" element={<AdminTradingAgentsPage />} />
              <Route path="operators" element={<AdminOperatorsPage />} />
              <Route path="audit" element={<AdminAuditPage />} />
              <Route path="acceptance" element={<AdminAcceptancePage />} />
              <Route path="*" element={<Navigate to="users" replace />} />
            </Route>
          </Routes>
        </Suspense>
      </div>
    </ConfigProvider>
  );
};

export default AdminApp;
