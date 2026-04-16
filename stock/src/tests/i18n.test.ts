import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../hooks/useAuth';
import { convertTraditionalToSimplified } from '../hooks/useSimplifiedChinese';
import { I18nProvider, resolveForcedLocaleFromPathname, translateText, useI18n } from '../i18n';

function LocaleProbe() {
  const { locale } = useI18n();
  return React.createElement('div', {
    'data-locale': locale,
  });
}

describe('i18n route forcing', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('lang');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
    document.documentElement.removeAttribute('lang');
  });

  it('forces zh-CN on platform routes without overwriting the stored preference', async () => {
    localStorage.setItem('app_locale', 'zh-TW');

    await act(async () => {
      root.render(
        React.createElement(MemoryRouter, {
            initialEntries: ['/platform'],
            future: { v7_startTransition: true, v7_relativeSplatPath: true },
          },
          React.createElement(AuthProvider, null,
            React.createElement(I18nProvider, null, React.createElement(LocaleProbe)),
          ),
        ),
      );
    });

    const probe = container.querySelector('div');
    expect(probe?.getAttribute('data-locale')).toBe('zh-CN');
    expect(localStorage.getItem('app_locale')).toBe('zh-TW');
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('keeps the stored preference on subscriber routes', async () => {
    localStorage.setItem('app_locale', 'zh-TW');

    await act(async () => {
      root.render(
        React.createElement(MemoryRouter, {
            initialEntries: ['/app/watchlist'],
            future: { v7_startTransition: true, v7_relativeSplatPath: true },
          },
          React.createElement(AuthProvider, null,
            React.createElement(I18nProvider, null, React.createElement(LocaleProbe)),
          ),
        ),
      );
    });

    const probe = container.querySelector('div');
    expect(probe?.getAttribute('data-locale')).toBe('zh-TW');
    expect(localStorage.getItem('app_locale')).toBe('zh-TW');
    expect(document.documentElement.lang).toBe('zh-TW');
  });

  it('identifies the admin and platform routes as forced simplified chinese', () => {
    expect(resolveForcedLocaleFromPathname('/admin/users')).toBe('zh-CN');
    expect(resolveForcedLocaleFromPathname('/platform')).toBe('zh-CN');
    expect(resolveForcedLocaleFromPathname('/desktop')).toBe('zh-CN');
    expect(resolveForcedLocaleFromPathname('/app/watchlist')).toBeNull();
  });
});

describe('simplified chinese conversion', () => {
  it('converts desktop and admin traditional copy into simplified chinese', () => {
    expect(convertTraditionalToSimplified('管理後台 股票訊號工作台 已載入 觀察名單')).toBe(
      '管理后台 股票信号工作台 已载入 观察名单',
    );
  });
});

describe('subscriber localization coverage', () => {
  it('keeps the new subscription and sync copy available in all supported locales', () => {
    expect(translateText('en-US', 'home.subscription.section.activeTitle')).toBe('Live subscription is on');
    expect(translateText('zh-CN', 'home.subscription.section.activeTitle')).toBe('订阅监控已启用');
    expect(translateText('zh-TW', 'home.subscription.section.activeTitle')).toBe('訂閱監控已啟用');

    expect(translateText('en-US', 'sync.banner.action.syncNow')).toBe('Sync Now');
    expect(translateText('zh-CN', 'sync.banner.action.syncNow')).toBe('立即同步');
    expect(translateText('zh-TW', 'sync.banner.action.syncNow')).toBe('立即同步');
  });
});
