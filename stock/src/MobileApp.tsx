import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import { AppShellLoader } from './components/AppShellLoader';
import { InstallPromptProvider } from './hooks/useInstallPrompt';
import { SubscriberSyncProvider } from './modules/subscriber/hooks/useSubscriberSync';
import { useI18n } from './i18n';
import { appRoute, resolveSafeRedirect } from './routes';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { getSurfaceAntdTheme } from './core/uiproTheme';
import { useSurfaceTheme } from './hooks/useSurfaceTheme';
import './mobile-theme.css';
import './mobile-atlas.css';
import './surface-reboot.css';

const LoginPage = lazy(() => lazyWithRetry(() => import('./modules/subscriber/pages/LoginPage'), 'mobile-login'));
const OnboardPage = lazy(() => lazyWithRetry(() => import('./modules/subscriber/pages/OnboardPage'), 'mobile-onboard'));
const HomePage = lazy(async () => {
  const mod = await lazyWithRetry(() => import('./modules/subscriber/pages/HomePage'), 'mobile-home');
  return { default: mod.HomePage };
});
const WatchlistPage = lazy(async () => {
  const mod = await lazyWithRetry(() => import('./modules/subscriber/pages/WatchlistPage'), 'mobile-watchlist');
  return { default: mod.WatchlistPage };
});
const PortfolioPage = lazy(async () => {
  const mod = await lazyWithRetry(() => import('./modules/subscriber/pages/PortfolioPage'), 'mobile-portfolio');
  return { default: mod.PortfolioPage };
});
const NotificationsPage = lazy(async () => {
  const mod = await lazyWithRetry(() => import('./modules/subscriber/pages/NotificationsPage'), 'mobile-notifications');
  return { default: mod.NotificationsPage };
});
const SettingsPage = lazy(async () => {
  const mod = await lazyWithRetry(() => import('./modules/subscriber/pages/SettingsPage'), 'mobile-settings');
  return { default: mod.SettingsPage };
});
const TradeAdjustPage = lazy(() => lazyWithRetry(() => import('./modules/subscriber/pages/TradeAdjustPage'), 'mobile-trade-adjust'));
const TradeSuccessPage = lazy(async () => {
  const mod = await lazyWithRetry(() => import('./modules/subscriber/pages/TradeSuccessPage'), 'mobile-trade-success');
  return { default: mod.TradeSuccessPage };
});

export const MobileApp: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { antdLocale } = useI18n();
  useSurfaceTheme('mobile');
  const redirectPath = resolveSafeRedirect(new URLSearchParams(location.search).get('redirect'));
  const onboardRoute = redirectPath
    ? `${appRoute('onboard')}?redirect=${encodeURIComponent(redirectPath)}`
    : appRoute('onboard');
  const mobileFallback = (
    <AppShellLoader
      variant="mobile"
      title="正在載入行動頁面"
      subtitle="同步你的帳戶設定、通知偏好與目前頁面，讓訂閱端切換維持順暢。"
    />
  );

  return (
    <InstallPromptProvider>
      <SubscriberSyncProvider>
        <ConfigProvider locale={antdLocale} theme={getSurfaceAntdTheme('mobile')}>
          <Suspense fallback={mobileFallback}>
            <Routes>
              <Route path="login" element={<LoginPage onSuccess={(isNew) => navigate(isNew ? onboardRoute : (redirectPath ?? appRoute()))} />} />
              <Route path="onboard" element={<OnboardPage onComplete={() => navigate(redirectPath ?? appRoute())} />} />
              <Route index element={<HomePage />} />
              <Route path="watchlist" element={<WatchlistPage />} />
              <Route path="portfolio" element={<PortfolioPage />} />
              <Route path="notifications" element={<NotificationsPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="trade/adjust" element={<TradeAdjustPage />} />
              <Route path="trade/success" element={<TradeSuccessPage />} />
              <Route path="*" element={<Navigate to={appRoute()} replace />} />
            </Routes>
          </Suspense>
        </ConfigProvider>
      </SubscriberSyncProvider>
    </InstallPromptProvider>
  );
};
