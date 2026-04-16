// Test setup - mock browser APIs not available in jsdom
import { vi } from 'vitest';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

// Mock IndexedDB
const indexedDB = {
  open: vi.fn(() => ({
    result: null,
    error: null,
    onupgradeneeded: null,
    onsuccess: null,
    onerror: null,
  })),
};
vi.stubGlobal('indexedDB', indexedDB);

// Mock localStorage
const localStorageData: Record<string, string> = {};
vi.stubGlobal('localStorage', {
  getItem: (k: string) => localStorageData[k] ?? null,
  setItem: (k: string, v: string) => { localStorageData[k] = v; },
  removeItem: (k: string) => { delete localStorageData[k]; },
  clear: () => { Object.keys(localStorageData).forEach(k => delete localStorageData[k]); },
});

// Mock fetch
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Network not available in tests'))));

// Mock matchMedia for Ant Design responsive hooks.
vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
})));

// Ensure server-side config parsing has required values in test runs.
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test_db';
}
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'test-jwt-secret-minimum-32-chars!!';
}
if (!process.env.TRADE_LINK_SECRET) {
  process.env.TRADE_LINK_SECRET = 'test-trade-link-secret';
}
if (!process.env.EMAIL_FROM) {
  process.env.EMAIL_FROM = 'noreply@example.com';
}
