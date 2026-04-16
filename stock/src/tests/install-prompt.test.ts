import { describe, expect, it } from 'vitest';
import { detectInstallEnvironment } from '../hooks/useInstallPrompt';

describe('detectInstallEnvironment', () => {
  it('detects Android Chrome correctly', () => {
    const environment = detectInstallEnvironment(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Mobile Safari/537.36',
    );

    expect(environment.browserLabel).toBe('Chrome');
    expect(environment.isAndroid).toBe(true);
    expect(environment.isChrome).toBe(true);
    expect(environment.isIos).toBe(false);
  });

  it('detects iPhone Safari correctly', () => {
    const environment = detectInstallEnvironment(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    );

    expect(environment.browserLabel).toBe('iPhone Safari');
    expect(environment.isIos).toBe(true);
    expect(environment.isSafari).toBe(true);
    expect(environment.isChrome).toBe(false);
  });

  it('detects Firefox correctly', () => {
    const environment = detectInstallEnvironment(
      'Mozilla/5.0 (Android 14; Mobile; rv:147.0) Gecko/147.0 Firefox/147.0',
    );

    expect(environment.browserLabel).toBe('Firefox');
    expect(environment.isFirefox).toBe(true);
    expect(environment.isChrome).toBe(false);
  });
});