import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Routes, Route, useLocation } from 'react-router-dom';
import { AuthProvider } from './hooks/useAuth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AppShellLoader } from './components/AppShellLoader';
import { I18nProvider } from './i18n';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { ADMIN_BASE, APP_BASE, PLATFORM_BASE } from './routes';

import './adapters';
import './plugins';
import './uipro-foundation.css';

const DesktopApp = lazy(() => lazyWithRetry(() => import('./modules/platform/AppEntry'), 'desktop-app'));
const MobileApp = lazy(() => lazyWithRetry(() => import('./modules/subscriber/MobileAppEntry'), 'mobile-app'));
const AdminApp = lazy(() => lazyWithRetry(() => import('./modules/admin/AdminAppEntry'), 'admin-app'));

function RouteAppShellFallback() {
  const location = useLocation();
  const pathname = location.pathname;
  const isDesktop = pathname === '/desktop'
    || pathname === PLATFORM_BASE
    || pathname.startsWith(`${PLATFORM_BASE}/`);
  const isAdmin = pathname === ADMIN_BASE || pathname.startsWith(`${ADMIN_BASE}/`);
  const useSimplifiedChinese = isDesktop || isAdmin;
  const variant = isAdmin ? 'admin' : isDesktop ? 'desktop' : 'mobile';

  return (
    <AppShellLoader
      variant={variant}
      title={useSimplifiedChinese ? '正在准备交易工作台' : '正在準備交易工作台'}
      subtitle={useSimplifiedChinese
        ? (isAdmin
          ? '载入运营指标、权限上下文与当前控制台，让管理视图稳定接管。'
          : '载入核心模组、用户设定与当前路由，让首屏更快且更稳定。')
        : (isAdmin
          ? '載入營運指標、權限上下文與當前控制台，讓管理視圖穩定接管。'
          : '載入核心模組、使用者設定與當前路由，讓首屏更快且更穩定。')}
    />
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthProvider>
        <I18nProvider>
          <Suspense fallback={<RouteAppShellFallback />}>
            <Routes>
              <Route path="/" element={<Navigate to={APP_BASE} replace />} />
              <Route path="/desktop" element={<Navigate to={PLATFORM_BASE} replace />} />
              <Route path={`${PLATFORM_BASE}/*`} element={<DesktopApp />} />
              <Route path={`${ADMIN_BASE}/*`} element={<AdminApp />} />
              <Route path={`${APP_BASE}/*`} element={<MobileApp />} />
              <Route path="*" element={<Navigate to={APP_BASE} replace />} />
            </Routes>
          </Suspense>
        </I18nProvider>
      </AuthProvider>
    </BrowserRouter>
  </ErrorBoundary>,
);
