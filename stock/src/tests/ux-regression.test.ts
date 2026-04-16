import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../hooks/useAuth';
import { I18nProvider } from '../i18n';
import LoginPage from '../modules/subscriber/pages/LoginPage';
import { getSurfaceAntdTheme } from '../core/uiproTheme';

function read(path: string): string {
  return readFileSync(join(process.cwd(), path), 'utf8');
}

describe('ui regression guards', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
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
  });

  it('keeps CJK-safe font fallbacks on every surface theme', () => {
    for (const surface of ['desktop', 'mobile', 'admin'] as const) {
      const theme = getSurfaceAntdTheme(surface);
      expect(String(theme.token?.fontFamily ?? '')).toContain('Noto Sans SC');
    }
  });

  it('keeps the visual QA CSS safeguards in place', () => {
    const foundationCss = read('src/uipro-foundation.css');
    const mobileCss = read('src/mobile-theme.css');
    const mobileAtlasCss = read('src/mobile-atlas.css');
    const adminAtlasCss = read('src/admin-atlas.css');
    const adminThemeCss = read('src/admin-pearl-theme.css');
    const desktopCss = read('src/desktop-atlas.css');
    const rebootCss = read('src/surface-reboot.css');
    const bottomNavSource = read('src/components/BottomNav.tsx');
    const homePageSource = read('src/modules/subscriber/pages/HomePage.tsx');
    const loginPageSource = read('src/modules/subscriber/pages/LoginPage.tsx');
    const indexHtml = read('index.html');
    const webManifest = read('public/app.webmanifest');
    const appIcon = read('public/app-icon.svg');
    const manifestJson = JSON.parse(webManifest) as {
      start_url?: string;
      icons?: Array<{ src?: string }>;
    };

    expect(foundationCss).toContain('Noto+Sans+SC');
    expect(foundationCss).toContain('Noto+Serif+SC');
    expect(mobileCss).toContain('align-items: flex-start;');
    expect(mobileCss).toContain('padding: 16px 16px 152px;');
    expect(mobileAtlasCss).toContain('padding: 18px 16px 156px;');
    expect(mobileAtlasCss).toContain('Noto Serif SC');
    expect(adminAtlasCss).toContain('Noto Serif SC');
    expect(adminThemeCss).toContain('Noto Sans SC');
    expect(desktopCss).toContain('.desktop-canvas__rail .stat-item');
    expect(rebootCss).toContain('.signal-atlas-app');
    expect(rebootCss).toContain('.mobile-nav__label');
    expect(rebootCss).toContain('white-space: nowrap;');
    expect(rebootCss).toContain('.admin-redesign-shell');
    expect(bottomNavSource).toContain('mobile-nav__label');
    expect(bottomNavSource).not.toContain("textTransform: 'uppercase'");
    expect(homePageSource).not.toContain('整理關注名單');
    expect(homePageSource).not.toContain('訂閱監控已啟用');
    expect(loginPageSource).toContain('res.status === 429');
    expect(loginPageSource).toContain("login.message.rateLimited");
    expect(loginPageSource).toContain('data.devCode');
    expect(indexHtml).toContain('href="/app.webmanifest"');
    expect(indexHtml).toContain('href="/app-icon.svg"');
    expect(manifestJson.start_url).toBe('/app');
    expect(manifestJson.icons?.some((icon) => icon.src === '/app-icon.svg')).toBe(true);
    expect(appIcon).toContain('<svg');
  });

  it('renders the subscriber login shell with a real icon and compact controls', async () => {
    await act(async () => {
      root.render(
        React.createElement(MemoryRouter, {
            initialEntries: ['/app/login'],
            future: { v7_startTransition: true, v7_relativeSplatPath: true },
          },
          React.createElement(AuthProvider, null,
            React.createElement(I18nProvider, null,
              React.createElement(LoginPage, { onSuccess: () => undefined }),
            ),
          ),
        ),
      );
    });

    expect(container.querySelector('.mobile-auth-card')).not.toBeNull();
    expect(container.querySelector('.mobile-auth-icon svg')).not.toBeNull();
    expect(container.querySelectorAll('.mobile-auth-language-row .ant-btn')).toHaveLength(3);
    expect(container.querySelectorAll('.mobile-feature-card')).toHaveLength(3);
  });
});
