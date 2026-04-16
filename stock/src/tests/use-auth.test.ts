import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { AuthProvider, useApi, useAuth } from '../hooks/useAuth';

function AuthProbe() {
  const { token, user } = useAuth();
  return React.createElement('div', {
    'data-token': token ?? '',
    'data-email': user?.email ?? '',
    'data-user-id': user?.id ?? '',
  });
}

function LogoutProbe() {
  const { token, user, logout } = useAuth();
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('div', {
      'data-token': token ?? '',
      'data-email': user?.email ?? '',
    }),
    React.createElement('button', {
      type: 'button',
      onClick: () => {
        void logout({ skipRemote: true, expectedToken: token ?? undefined });
      },
    }, 'logout'),
  );
}

function ApiProbe({ onResolved }: { onResolved: (value: unknown) => void }) {
  const apiFetch = useApi();

  return React.createElement('button', {
    type: 'button',
    onClick: () => {
      void apiFetch('/api/account').then(onResolved);
    },
  }, 'call-api');
}

describe('AuthProvider storage sync', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.mocked(fetch).mockReset();
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.mocked(fetch).mockReset();
    container.remove();
    localStorage.clear();
  });

  it('updates auth state when another tab writes auth_token and auth_user', async () => {
    await act(async () => {
      root.render(
        React.createElement(AuthProvider, null, React.createElement(AuthProbe)),
      );
    });

    localStorage.setItem('auth_token', 'token-from-other-tab');
    localStorage.setItem('auth_user', JSON.stringify({
      id: 'user-1',
      email: 'user@example.test',
      name: 'User',
      plan: 'pro',
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
    }));

    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: 'auth_token',
        newValue: 'token-from-other-tab',
      }));
    });

    const probe = container.querySelector('div');
    expect(probe?.getAttribute('data-token')).toBe('token-from-other-tab');
    expect(probe?.getAttribute('data-email')).toBe('user@example.test');
    expect(probe?.getAttribute('data-user-id')).toBe('user-1');
  });

  it('uses the latest stored token for API calls before auth context resyncs', async () => {
    const resolved: unknown[] = [];

    vi.mocked(fetch).mockResolvedValue(new Response(
      JSON.stringify({ ok: true }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      },
    ));

    await act(async () => {
      root.render(
        React.createElement(AuthProvider, null, React.createElement(ApiProbe, {
          onResolved: value => {
            resolved.push(value);
          },
        })),
      );
    });

    localStorage.setItem('auth_token', 'fresh-token');
    localStorage.setItem('auth_user', JSON.stringify({
      id: 'fresh-user',
      email: 'fresh@example.test',
      name: 'Fresh User',
      plan: 'pro',
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
    }));

    const button = container.querySelector('button');

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });

    expect(fetch).toHaveBeenCalledWith('/api/account', expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: 'Bearer fresh-token',
      }),
    }));
    expect(resolved).toEqual([{ ok: true }]);
  });

  it('keeps a newer stored session when a stale token triggers logout', async () => {
    localStorage.setItem('auth_token', 'stale-token');
    localStorage.setItem('auth_user', JSON.stringify({
      id: 'stale-user',
      email: 'stale@example.test',
      name: 'Stale User',
      plan: 'pro',
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
    }));

    await act(async () => {
      root.render(
        React.createElement(AuthProvider, null, React.createElement(LogoutProbe)),
      );
    });

    localStorage.setItem('auth_token', 'fresh-token');
    localStorage.setItem('auth_user', JSON.stringify({
      id: 'fresh-user',
      email: 'fresh@example.test',
      name: 'Fresh User',
      plan: 'pro',
      locale: 'zh-TW',
      timezone: 'Asia/Taipei',
    }));

    const button = container.querySelector('button');

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });

    const probe = container.querySelector('div');
    expect(fetch).not.toHaveBeenCalled();
    expect(localStorage.getItem('auth_token')).toBe('fresh-token');
    expect(probe?.getAttribute('data-token')).toBe('fresh-token');
    expect(probe?.getAttribute('data-email')).toBe('fresh@example.test');
  });
});