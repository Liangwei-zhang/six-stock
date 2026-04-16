export const PLATFORM_BASE = '/platform';
export const ADMIN_BASE = '/admin';
export const APP_BASE = '/app';
const SAFE_REDIRECT_BASES = [APP_BASE, ADMIN_BASE, PLATFORM_BASE] as const;

function withBase(base: string, path = ''): string {
  if (!path || path === '/') return base;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalized}`;
}

export function platformRoute(path = ''): string {
  return withBase(PLATFORM_BASE, path);
}

export function adminRoute(path = ''): string {
  return withBase(ADMIN_BASE, path);
}

export function appRoute(path = ''): string {
  return withBase(APP_BASE, path);
}

export function resolveSafeRedirect(redirectPath?: string | null): string | null {
  if (!redirectPath) return null;
  if (!SAFE_REDIRECT_BASES.some(base => redirectPath.startsWith(base))) return null;
  return redirectPath;
}

export function resolveAppRedirect(redirectPath?: string | null): string | null {
  const safeRedirect = resolveSafeRedirect(redirectPath);
  if (!safeRedirect?.startsWith(APP_BASE)) return null;
  return safeRedirect;
}

export function appLoginRoute(redirectPath?: string | null): string {
  const safeRedirect = resolveSafeRedirect(redirectPath);
  if (!safeRedirect) return appRoute('login');
  return `${appRoute('login')}?redirect=${encodeURIComponent(safeRedirect)}`;
}
