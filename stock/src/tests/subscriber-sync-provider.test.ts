import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { SubscriberSyncProvider, useSubscriberSync } from '../modules/subscriber/hooks/useSubscriberSync';
import {
  loadSubscriberOfflineState,
  queueWatchlistAdd,
} from '../modules/subscriber/services/subscriberOfflineService';
import {
  loadSubscriberInboxState,
  queueNotificationRead,
} from '../modules/subscriber/services/subscriberInboxOfflineService';

const mockUseAuth = vi.fn();
const mockUseApi = vi.fn();

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => mockUseAuth(),
  useApi: () => mockUseApi(),
}));

function SyncProbe() {
  const { pendingTotal, pendingDrafts, pendingInbox, isSyncing, retrySync } = useSubscriberSync();

  return React.createElement(
    React.Fragment,
    null,
    React.createElement('div', {
      id: 'sync-status',
      'data-total': String(pendingTotal),
      'data-drafts': String(pendingDrafts),
      'data-inbox': String(pendingInbox),
      'data-syncing': isSyncing ? 'yes' : 'no',
    }),
    React.createElement('button', {
      type: 'button',
      onClick: () => {
        void retrySync();
      },
    }, 'sync-now'),
  );
}

describe('SubscriberSyncProvider manual sync mode', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    mockUseAuth.mockReset();
    mockUseApi.mockReset();
    mockUseAuth.mockReturnValue({
      user: {
        id: 'user-1',
        email: 'user@example.com',
        name: 'User',
        plan: 'free',
        locale: 'zh-TW',
        timezone: 'Asia/Taipei',
      },
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
  });

  it('does not auto flush pending queues on mount or online events', async () => {
    queueWatchlistAdd('user-1', { symbol: 'amd', notify: true });
    queueNotificationRead('user-1', 'notice-1');

    const apiFetch = vi.fn(async () => {
      throw new Error('should not auto flush');
    });
    mockUseApi.mockReturnValue(apiFetch);

    await act(async () => {
      root.render(
        React.createElement(SubscriberSyncProvider, null, React.createElement(SyncProbe)),
      );
    });

    const status = container.querySelector('#sync-status');
    expect(status?.getAttribute('data-total')).toBe('2');
    expect(status?.getAttribute('data-drafts')).toBe('1');
    expect(status?.getAttribute('data-inbox')).toBe('1');
    expect(apiFetch).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });

    expect(apiFetch).not.toHaveBeenCalled();
    expect(container.querySelector('#sync-status')?.getAttribute('data-total')).toBe('2');
  });

  it('flushes draft and inbox queues only when retrySync is invoked manually', async () => {
    queueWatchlistAdd('user-1', { symbol: 'amd', notify: true });
    queueNotificationRead('user-1', 'notice-1');

    const apiFetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === '/api/watchlist' && options?.method === 'POST') {
        return {
          id: 'watch-remote-1',
          symbol: 'AMD',
          notify: true,
          min_score: 65,
          created_at: '2026-04-05T08:00:00Z',
        };
      }

      if (path === '/api/notifications/notice-1/read' && options?.method === 'PUT') {
        return {};
      }

      throw new Error(`Unexpected call: ${path}`);
    });
    mockUseApi.mockReturnValue(apiFetch);

    await act(async () => {
      root.render(
        React.createElement(SubscriberSyncProvider, null, React.createElement(SyncProbe)),
      );
    });

    const button = container.querySelector('button');
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/watchlist', expect.objectContaining({ method: 'POST' }));
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/notifications/notice-1/read', expect.objectContaining({ method: 'PUT' }));
    expect(loadSubscriberOfflineState('user-1')?.pending).toHaveLength(0);
    expect(loadSubscriberInboxState('user-1')?.pending).toHaveLength(0);
    expect(container.querySelector('#sync-status')?.getAttribute('data-total')).toBe('0');
    expect(container.querySelector('#sync-status')?.getAttribute('data-syncing')).toBe('no');
  });
});