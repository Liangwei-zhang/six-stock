import { describe, expect, it } from 'vitest';
import { appLoginRoute, resolveAppRedirect, resolveSafeRedirect } from '../routes';

describe('route helpers', () => {
  it('allows safe internal redirects for app, admin, and platform surfaces', () => {
    expect(resolveSafeRedirect('/app/watchlist')).toBe('/app/watchlist');
    expect(resolveSafeRedirect('/admin/users')).toBe('/admin/users');
    expect(resolveSafeRedirect('/platform')).toBe('/platform');
    expect(resolveSafeRedirect('https://example.com')).toBeNull();
    expect(resolveSafeRedirect('/')).toBeNull();
  });

  it('keeps app-only redirect resolution strict for subscriber flows', () => {
    expect(resolveAppRedirect('/app/portfolio')).toBe('/app/portfolio');
    expect(resolveAppRedirect('/admin/users')).toBeNull();
  });

  it('builds login return links for non-app surfaces without opening external redirects', () => {
    expect(appLoginRoute('/admin/users')).toBe('/app/login?redirect=%2Fadmin%2Fusers');
    expect(appLoginRoute('/platform')).toBe('/app/login?redirect=%2Fplatform');
    expect(appLoginRoute('https://example.com')).toBe('/app/login');
  });
});
