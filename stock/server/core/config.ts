import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  ADMIN_PORT: z.coerce.number().default(3001),
  APP_URL: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default('redis://localhost:6379/0'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.coerce.number().default(604800),
  TRADE_LINK_SECRET: z.string().min(16, 'TRADE_LINK_SECRET must be at least 16 characters'),
  SES_REGION: z.string().default('us-east-1'),
  SES_ACCESS_KEY: z.string().optional(),
  SES_SECRET_KEY: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().email().default('noreply@example.com'),
  EMAIL_FROM_NAME: z.string().default('Stock Signal'),
  MESSAGE_OUTBOX_MODE: z.enum(['off', 'shadow', 'active']).default('off'),
  MESSAGE_WORKER_BATCH_SIZE: z.coerce.number().default(50),
  MESSAGE_WORKER_POLL_INTERVAL_MS: z.coerce.number().default(2000),
  EMAIL_WORKER_BATCH_SIZE: z.coerce.number().default(50),
  EMAIL_WORKER_POLL_INTERVAL_MS: z.coerce.number().default(2000),
  RECEIPT_ESCALATION_BATCH_SIZE: z.coerce.number().default(50),
  RECEIPT_ESCALATION_POLL_INTERVAL_MS: z.coerce.number().default(60000),
  RETENTION_WORKER_POLL_INTERVAL_MS: z.coerce.number().default(3_600_000),
  RETENTION_CLEANUP_BATCH_SIZE: z.coerce.number().default(1000),
  RETENTION_EMAIL_QUEUE_RETENTION_DAYS: z.coerce.number().default(90),
  RETENTION_MESSAGE_OUTBOX_RETENTION_DAYS: z.coerce.number().default(30),
  RETENTION_MESSAGE_RECEIPT_ARCHIVE_DAYS: z.coerce.number().default(0),
  RETENTION_PARTITION_MONTHS_AHEAD: z.coerce.number().default(3),
  RETENTION_NOTIFICATION_PARTITION_RETENTION_MONTHS: z.coerce.number().default(0),
  RETENTION_USER_EVENT_PARTITION_RETENTION_MONTHS: z.coerce.number().default(0),
  WEB_PUSH_PUBLIC_KEY: z.string().optional(),
  WEB_PUSH_PRIVATE_KEY: z.string().optional(),
  WEB_PUSH_SUBJECT: z.string().default('mailto:noreply@example.com'),
  CORS_ORIGINS: z.string().default(''),
  INTERNAL_TOKEN: z.string().optional(),
  ADMIN_EMAILS: z.string().default(''),
  BACKTEST_REFRESH_ENABLED: z.string().default('true'),
  BACKTEST_REFRESH_INTERVAL_MINUTES: z.coerce.number().default(360),
  BACKTEST_REFRESH_SYMBOL_LIMIT: z.coerce.number().default(8),
  BACKTEST_REFRESH_LOOKBACK_DAYS: z.coerce.number().default(365),
  BACKTEST_REFRESH_STALE_HOURS: z.coerce.number().default(12),
  BACKTEST_REFRESH_STRATEGY_ID: z.string().optional(),
  TRADINGAGENTS_SERVICE_ENABLED: z.string().default('false'),
  TRADINGAGENTS_SERVICE_BASE_URL: z.string().optional(),
  TRADINGAGENTS_SERVICE_PUBLIC_BASE_URL: z.string().optional(),
  TRADINGAGENTS_SERVICE_AUTH_TOKEN: z.string().optional(),
  TRADINGAGENTS_SERVICE_TIMEOUT_MS: z.coerce.number().default(5000),
  TRADINGAGENTS_SERVICE_POLL_BATCH_SIZE: z.coerce.number().default(25),
  TRADINGAGENTS_SERVICE_POLL_INTERVAL_MS: z.coerce.number().default(30000),
  TRADINGAGENTS_SERVICE_POLL_DRAIN_INTERVAL_MS: z.coerce.number().default(5000),
  TRADINGAGENTS_SERVICE_POLL_TIMEOUT_MINUTES: z.coerce.number().default(30),
  TRADINGAGENTS_SERVICE_RESULT_WEBHOOK_AUTH_TOKEN: z.string().optional(),
  TRADINGAGENTS_SERVICE_SELECTED_ANALYSTS: z.string().default('market,social,news,fundamentals'),
  TRADINGAGENTS_SERVICE_LLM_PROVIDER: z.string().optional(),
  TRADINGAGENTS_SERVICE_DEEP_MODEL: z.string().optional(),
  TRADINGAGENTS_SERVICE_QUICK_MODEL: z.string().optional(),
  // 格式: '[{"botToken":"xxx","chatId":"yyy","name":"main"}]'
  TELEGRAM_TARGETS: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
});

type AppConfig = z.infer<typeof envSchema>;

function parseConfig(): AppConfig {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error('[config] Invalid environment configuration');
    result.error.issues.forEach(issue => {
      console.error(`  ${issue.path.join('.')}: ${issue.message}`);
    });
    process.exit(1);
  }
  return result.data;
}

export const config = parseConfig();

export const corsOrigins: string[] = config.CORS_ORIGINS
  ? config.CORS_ORIGINS.split(',').map(value => value.trim()).filter(Boolean)
  : ['http://localhost:5173', 'http://localhost:3000'];

export const adminEmails = new Set(
  config.ADMIN_EMAILS
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean),
);

export const backtestRefreshEnabled = ['1', 'true', 'yes', 'on']
  .includes(config.BACKTEST_REFRESH_ENABLED.toLowerCase());

export const messageOutboxShadowEnabled = config.MESSAGE_OUTBOX_MODE === 'shadow';
export const messageOutboxActiveEnabled = config.MESSAGE_OUTBOX_MODE === 'active';

export const tradingAgentsServiceEnabled = ['1', 'true', 'yes', 'on']
  .includes(config.TRADINGAGENTS_SERVICE_ENABLED.toLowerCase());
