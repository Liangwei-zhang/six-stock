import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  plan: string;
  locale: string;
  timezone: string;
  isNew?: boolean;
}

interface LogoutOptions {
  skipRemote?: boolean;
  expectedToken?: string;
}

interface AuthCtx {
  user: AuthUser | null;
  token: string | null;
  login: (token: string, user: AuthUser) => void;
  updateUser: (updates: Partial<AuthUser>) => void;
  logout: (options?: LogoutOptions) => Promise<void>;
  isLoading: boolean;
}

const AuthContext = createContext<AuthCtx | null>(null);

function decodeJwtExpiry(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const normalized = payload.padEnd(Math.ceil(payload.length / 4) * 4, '=');
    const decoded = JSON.parse(globalThis.atob(normalized)) as { exp?: unknown };
    return typeof decoded.exp === 'number' ? decoded.exp : null;
  } catch {
    return null;
  }
}

function clearStoredSession() {
  localStorage.removeItem('auth_token');
  localStorage.removeItem('auth_user');
}

function readStoredToken(): string | null {
  const token = localStorage.getItem('auth_token');
  if (!token) return null;

  const exp = decodeJwtExpiry(token);
  if (exp !== null && exp * 1000 <= Date.now()) {
    clearStoredSession();
    return null;
  }

  return token;
}

function readStoredUser(): AuthUser | null {
  const stored = localStorage.getItem('auth_user');
  if (!stored) return null;

  try {
    return JSON.parse(stored) as AuthUser;
  } catch {
    clearStoredSession();
    return null;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(() => readStoredToken());
  const [user, setUser] = useState<AuthUser | null>(() => readStoredUser());
  const [isLoading, setIsLoading] = useState(false);

  const syncFromStorage = useCallback(() => {
    const nextToken = readStoredToken();
    const nextUser = nextToken ? readStoredUser() : null;
    setToken(nextToken);
    setUser(nextUser);
  }, []);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key && event.key !== 'auth_token' && event.key !== 'auth_user') {
        return;
      }
      syncFromStorage();
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        syncFromStorage();
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('focus', syncFromStorage);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('focus', syncFromStorage);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [syncFromStorage]);

  const login = (newToken: string, newUser: AuthUser) => {
    localStorage.setItem('auth_token', newToken);
    localStorage.setItem('auth_user', JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
  };

  const updateUser = (updates: Partial<AuthUser>) => {
    setUser(prev => {
      if (!prev) return prev;
      const nextUser = { ...prev, ...updates };
      localStorage.setItem('auth_user', JSON.stringify(nextUser));
      return nextUser;
    });
  };

  const logout = async (options?: LogoutOptions) => {
    const expectedToken = options?.expectedToken;
    const activeToken = readStoredToken();

    if (expectedToken && activeToken !== expectedToken) {
      syncFromStorage();
      return;
    }

    const sessionToken = expectedToken ?? token ?? activeToken;
    setIsLoading(true);
    try {
      if (sessionToken && !options?.skipRemote) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionToken}` },
        });
      }
    } finally {
      const latestToken = readStoredToken();
      if (expectedToken && latestToken !== expectedToken) {
        syncFromStorage();
      } else {
        clearStoredSession();
        setToken(null);
        setUser(null);
      }
      setIsLoading(false);
    }
  };

  return (
    <AuthContext.Provider value={{ user, token, login, updateUser, logout, isLoading }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export function useApi() {
  const { token, logout } = useAuth();
  const fallbackBase = (import.meta.env.VITE_API_FALLBACK_URL as string | undefined)?.trim() || '';

  return useCallback(async <T,>(
    path: string,
    options: RequestInit = {},
  ): Promise<T> => {
    const authToken = token ?? readStoredToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;

    const urls = [path];
    if (fallbackBase && (path.startsWith('/api/') || path.startsWith('/admin-api/'))) {
      urls.push(`${fallbackBase}${path}`);
    }

    let lastResponse: Response | null = null;
    for (const url of urls) {
      const res = await fetch(url, { ...options, headers });
      lastResponse = res;

      if (res.status === 401) {
        await logout({ skipRemote: true, expectedToken: authToken ?? undefined });
        throw new Error('SESSION_EXPIRED');
      }

      if (res.ok) {
        const contentType = res.headers.get('content-type') ?? '';
        if (!contentType.includes('application/json') && !contentType.includes('text/plain')) {
          throw new Error('Server returned non-JSON response - make sure the backend is running.');
        }
        return res.json() as Promise<T>;
      }
    }

    if (!lastResponse) {
      throw new Error('REQUEST_NOT_SENT');
    }

    const data = await lastResponse.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error ?? `HTTP ${lastResponse.status}`);
  }, [fallbackBase, logout, token]);
}
