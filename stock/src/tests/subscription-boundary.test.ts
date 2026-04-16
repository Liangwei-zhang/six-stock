import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function read(path: string): string {
  return readFileSync(join(process.cwd(), path), 'utf8');
}

describe('subscription boundary checks', () => {
  it('keeps subscription pages free from admin api coupling', () => {
    const files = [
      'src/modules/subscriber/pages/LoginPage.tsx',
      'src/modules/subscriber/pages/OnboardPage.tsx',
      'src/modules/subscriber/pages/HomePage.tsx',
      'src/modules/subscriber/pages/WatchlistPage.tsx',
      'src/modules/subscriber/pages/PortfolioPage.tsx',
      'src/modules/subscriber/pages/NotificationsPage.tsx',
      'src/modules/subscriber/pages/SettingsPage.tsx',
      'src/modules/subscriber/pages/TradeAdjustPage.tsx',
      'src/modules/subscriber/pages/TradeSuccessPage.tsx',
      'src/MobileApp.tsx',
    ];

    for (const file of files) {
      const content = read(file);
      expect(content).not.toContain('/admin-api');
      expect(content).not.toContain('/api/admin');
      expect(content).not.toContain('adminRoute(');
    }
  });

  it('keeps mobile app navigation on the app route base', () => {
    const files = [
      'src/modules/subscriber/pages/LoginPage.tsx',
      'src/modules/subscriber/pages/OnboardPage.tsx',
      'src/modules/subscriber/pages/HomePage.tsx',
      'src/modules/subscriber/pages/WatchlistPage.tsx',
      'src/modules/subscriber/pages/PortfolioPage.tsx',
      'src/modules/subscriber/pages/NotificationsPage.tsx',
      'src/modules/subscriber/pages/SettingsPage.tsx',
      'src/modules/subscriber/pages/TradeAdjustPage.tsx',
      'src/modules/subscriber/pages/TradeSuccessPage.tsx',
    ];

    for (const file of files) {
      const content = read(file);
      expect(content).not.toMatch(/navigate\(\s*['"]\/(?!api\b)/);
      expect(content).not.toMatch(/href=\s*['"]\/(?!api\b)/);
    }
  });

  it('keeps mobile routes focused on user app flow only', () => {
    const mobileApp = read('src/MobileApp.tsx');

    expect(mobileApp).toContain("path=\"login\"");
    expect(mobileApp).toContain("path=\"watchlist\"");
    expect(mobileApp).toContain("path=\"portfolio\"");
    expect(mobileApp).toContain("path=\"notifications\"");
    expect(mobileApp).toContain("path=\"trade/adjust\"");
    expect(mobileApp).toContain("path=\"trade/success\"");
    expect(mobileApp).not.toContain('AdminPage');
    expect(mobileApp).not.toContain('/admin');
  });

  it('hydrates subscription portfolio defaults with valid target and stop rates', () => {
    const homePage = read('src/modules/subscriber/pages/HomePage.tsx');

    expect(homePage).toContain('target_profit: 0.15');
    expect(homePage).toContain('stop_loss: 0.08');
    expect(homePage).not.toContain('target_profit: 0,');
    expect(homePage).not.toContain('stop_loss: 0,');
  });
});
