import { afterEach, describe, expect, it, vi } from 'vitest';

const baseConfig = {
  RESEND_API_KEY: undefined,
  SES_ACCESS_KEY: undefined,
  SES_SECRET_KEY: undefined,
  SES_REGION: 'us-east-1',
  EMAIL_FROM: 'noreply@example.com',
  EMAIL_FROM_NAME: 'Stock Signal',
  NODE_ENV: 'production' as const,
  APP_URL: 'http://localhost:3000',
};

async function loadEmailService(configOverrides: Partial<typeof baseConfig> = {}) {
  vi.resetModules();
  vi.doMock('../core/config.js', () => ({
    config: {
      ...baseConfig,
      ...configOverrides,
    },
  }));

  return import('../services/emailService.js');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock('../core/config.js');
});

describe('emailService.ts', () => {
  it('returns devCode on localhost even when NODE_ENV is production', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { sendVerificationCode } = await loadEmailService({ APP_URL: 'http://localhost:3000' });

    await expect(sendVerificationCode('test@example.com', '123456')).resolves.toEqual({ devCode: '123456' });
  });

  it('returns devCode when localhost access is explicitly allowed on a non-local production URL', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { sendVerificationCode } = await loadEmailService({ APP_URL: 'https://app.example.com' });

    await expect(
      sendVerificationCode('test@example.com', '123456', { allowDevFallback: true }),
    ).resolves.toEqual({ devCode: '123456' });
  });

  it('throws when email service is missing on a non-local production URL', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { sendVerificationCode } = await loadEmailService({ APP_URL: 'https://app.example.com' });

    await expect(sendVerificationCode('test@example.com', '123456')).rejects.toThrow(
      '郵件服務未配置：生產環境必須設置 SES_ACCESS_KEY 或 RESEND_API_KEY',
    );
  });
});