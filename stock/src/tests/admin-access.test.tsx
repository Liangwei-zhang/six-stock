import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../hooks/useAuth';
import { AdminLayoutMazer } from '../modules/admin/components/AdminLayoutMazer';

describe('admin access experience', () => {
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

  it('keeps admin users on an admin-branded access gate and preserves the return path', async () => {
    await act(async () => {
      root.render(
        React.createElement(MemoryRouter, {
            initialEntries: ['/admin/acceptance?tab=ops#acceptance-summary'],
            future: { v7_startTransition: true, v7_relativeSplatPath: true },
          },
          React.createElement(AuthProvider, null,
            React.createElement(Routes, null,
              React.createElement(Route, {
                path: '/admin/*',
                element: React.createElement(AdminLayoutMazer),
              }, React.createElement(Route, {
                path: 'acceptance',
                element: React.createElement('div', { 'data-testid': 'admin-outlet' }, 'acceptance page'),
              })),
            ),
          ),
        ),
      );
    });

    expect(container.textContent).toContain('管理後台需要身份驗證');
    expect(container.querySelector('[data-testid="admin-outlet"]')).toBeNull();

    const loginLink = Array.from(container.querySelectorAll('a')).find(node => node.textContent?.includes('前往登入'));
    expect(loginLink?.getAttribute('href')).toBe('/app/login?redirect=%2Fadmin%2Facceptance%3Ftab%3Dops%23acceptance-summary');
  });
});
