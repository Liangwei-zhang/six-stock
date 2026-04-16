import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../core/config.js';
import { pool, query, transaction } from '../db/pool.js';

interface SeedSymbol {
  symbol: string;
  name: string;
  nameZh: string;
  exchange: string;
  sector: string;
  price: number;
}

interface SeededUserSummary {
  index: number;
  userId: string;
  email: string;
  plan: 'pro';
  cash: number;
  totalCapital: number;
  watchlist: string[];
  holdings: Array<{
    symbol: string;
    shares: number;
    avgCost: number;
    totalCapital: number;
  }>;
  pushProvider: 'fcm' | 'apns';
  deviceId: string;
}

const DEFAULT_COUNT = 10;
const DEFAULT_SEED = 7070;
const WATCHLIST_SIZE = 5;
const WATCHLIST_SHARED_SYMBOL = 'AAPL';
const EMAIL_PREFIX = 'sim-subscriber';
const EMAIL_DOMAIN = 'example.test';
const SIMULATION_LABEL = 'simulated-subscribers';
const DEFAULT_SESSION_DEVICE = {
  source: 'seed-script',
  label: SIMULATION_LABEL,
};

const SYMBOL_POOL: SeedSymbol[] = [
  { symbol: 'AAPL', name: 'Apple Inc.', nameZh: '蘋果', exchange: 'NASDAQ', sector: 'Technology', price: 214.32 },
  { symbol: 'MSFT', name: 'Microsoft Corp.', nameZh: '微軟', exchange: 'NASDAQ', sector: 'Technology', price: 428.75 },
  { symbol: 'NVDA', name: 'NVIDIA Corp.', nameZh: '輝達', exchange: 'NASDAQ', sector: 'Technology', price: 119.24 },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', nameZh: '亞馬遜', exchange: 'NASDAQ', sector: 'Consumer Cyclical', price: 188.41 },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', nameZh: '谷歌', exchange: 'NASDAQ', sector: 'Communication Services', price: 162.08 },
  { symbol: 'META', name: 'Meta Platforms Inc.', nameZh: 'Meta', exchange: 'NASDAQ', sector: 'Communication Services', price: 507.62 },
  { symbol: 'TSLA', name: 'Tesla Inc.', nameZh: '特斯拉', exchange: 'NASDAQ', sector: 'Consumer Cyclical', price: 171.53 },
  { symbol: 'AMD', name: 'Advanced Micro Devices Inc.', nameZh: '超微', exchange: 'NASDAQ', sector: 'Technology', price: 167.18 },
  { symbol: 'TSM', name: 'Taiwan Semiconductor Manufacturing', nameZh: '台積電 ADR', exchange: 'NYSE', sector: 'Technology', price: 147.91 },
  { symbol: 'NFLX', name: 'Netflix Inc.', nameZh: 'Netflix', exchange: 'NASDAQ', sector: 'Communication Services', price: 636.44 },
  { symbol: 'JPM', name: 'JPMorgan Chase & Co.', nameZh: '摩根大通', exchange: 'NYSE', sector: 'Financial Services', price: 198.66 },
  { symbol: 'QQQ', name: 'Invesco QQQ Trust', nameZh: '納指 ETF', exchange: 'NASDAQ', sector: 'ETF', price: 444.15 },
];

function normalizeExecutionError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const databaseHost = new URL(config.DATABASE_URL).hostname;

  if (databaseHost === 'pgbouncer' && message.includes('Connection terminated due to connection timeout')) {
    return new Error('目前 DATABASE_URL 指向 compose 內網的 pgbouncer；請改在 api 容器內執行此腳本，或覆寫成 host 可直連的資料庫位址。');
  }

  return error instanceof Error ? error : new Error(message);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let result = Math.imul(state ^ (state >>> 15), 1 | state);
    result ^= result + Math.imul(result ^ (result >>> 7), 61 | result);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function parseArgs(argv: string[]) {
  const values = new Map<string, string>();

  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const [key, value] = raw.slice(2).split('=', 2);
    values.set(key, value ?? '');
  }

  return {
    count: parsePositiveInteger(values.get('count'), DEFAULT_COUNT),
    seed: parsePositiveInteger(values.get('seed'), DEFAULT_SEED),
  };
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return parsed;
}

function roundMoney(value: number): number {
  return Number(value.toFixed(2));
}

function randomInteger(rng: () => number, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function randomFloat(rng: () => number, min: number, max: number): number {
  return min + (max - min) * rng();
}

function padIndex(index: number): string {
  return String(index).padStart(2, '0');
}

function sampleUnique<T>(items: readonly T[], count: number, rng: () => number): T[] {
  const pool = [...items];
  const result: T[] = [];

  while (result.length < count && pool.length > 0) {
    const selectedIndex = randomInteger(rng, 0, pool.length - 1);
    result.push(pool.splice(selectedIndex, 1)[0]);
  }

  return result;
}

function buildWatchlistSymbols(rng: () => number): SeedSymbol[] {
  const shared = SYMBOL_POOL.find((item) => item.symbol === WATCHLIST_SHARED_SYMBOL);
  if (!shared) {
    throw new Error(`Missing shared symbol ${WATCHLIST_SHARED_SYMBOL} in seed pool`);
  }

  const rest = sampleUnique(
    SYMBOL_POOL.filter((item) => item.symbol !== WATCHLIST_SHARED_SYMBOL),
    WATCHLIST_SIZE - 1,
    rng,
  );

  return [shared, ...rest].sort((left, right) => left.symbol.localeCompare(right.symbol));
}

function buildHoldings(watchlist: SeedSymbol[], rng: () => number) {
  const selected = sampleUnique(watchlist, randomInteger(rng, 2, Math.min(4, watchlist.length)), rng)
    .sort((left, right) => left.symbol.localeCompare(right.symbol));

  return selected.map((symbol) => {
    const shares = randomInteger(rng, 8, 96);
    const avgCost = roundMoney(symbol.price * randomFloat(rng, 0.78, 1.12));
    const totalCapital = roundMoney(shares * avgCost);

    return {
      symbol: symbol.symbol,
      shares,
      avgCost,
      totalCapital,
      targetProfit: Number(randomFloat(rng, 0.1, 0.24).toFixed(4)),
      stopLoss: Number(randomFloat(rng, 0.03, 0.1).toFixed(4)),
    };
  });
}

function buildSessionToken(userId: string): { token: string; tokenHash: string; expiresAt: string } {
  const expiresAt = new Date(Date.now() + config.JWT_EXPIRES_IN * 1000);
  const token = jwt.sign(
    { sub: userId, iat: Math.floor(Date.now() / 1000) },
    config.JWT_SECRET,
    { expiresIn: config.JWT_EXPIRES_IN },
  );
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  return {
    token,
    tokenHash,
    expiresAt: expiresAt.toISOString(),
  };
}

async function cleanupPreviousSeedUsers(): Promise<{ deletedUsers: number }> {
  const users = await query<{ id: string }>(
    `SELECT id::text
     FROM users
     WHERE lower(email) LIKE $1`,
    [`${EMAIL_PREFIX}-%@${EMAIL_DOMAIN}`],
  );

  const userIds = users.map((item) => item.id);
  if (userIds.length === 0) {
    return { deletedUsers: 0 };
  }

  await transaction(async (client) => {
    await client.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`DELETE FROM user_events WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`DELETE FROM email_queue WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`DELETE FROM trade_log WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`DELETE FROM orders WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
  });

  return { deletedUsers: userIds.length };
}

async function upsertSymbols(): Promise<void> {
  await transaction(async (client) => {
    for (const symbol of SYMBOL_POOL) {
      await client.query(
        `INSERT INTO symbols (
           symbol, name, name_zh, asset_type, exchange, sector, is_active, updated_at, extra
         ) VALUES ($1, $2, $3, 'equity', $4, $5, true, now(), $6::jsonb)
         ON CONFLICT (symbol) DO UPDATE SET
           name = EXCLUDED.name,
           name_zh = EXCLUDED.name_zh,
           exchange = EXCLUDED.exchange,
           sector = EXCLUDED.sector,
           is_active = true,
           updated_at = now(),
           extra = EXCLUDED.extra`,
        [
          symbol.symbol,
          symbol.name,
          symbol.nameZh,
          symbol.exchange,
          symbol.sector,
          JSON.stringify({
            seed_label: SIMULATION_LABEL,
            reference_price: symbol.price,
          }),
        ],
      );
    }
  });
}

async function seedSubscribers(count: number, seed: number) {
  const rng = mulberry32(seed);
  const now = new Date().toISOString();
  const summaries: SeededUserSummary[] = [];
  let adminToken = '';
  let adminUserId = '';
  let adminEmail = '';

  await transaction(async (client) => {
    for (let index = 1; index <= count; index += 1) {
      const tag = padIndex(index);
      const email = `${EMAIL_PREFIX}-${tag}@${EMAIL_DOMAIN}`;
      const name = `模擬訂閱用戶 ${tag}`;
      const watchlist = buildWatchlistSymbols(rng);
      const holdings = buildHoldings(watchlist, rng);
      const holdingsCapital = roundMoney(holdings.reduce((sum, item) => sum + item.totalCapital, 0));
      const cash = roundMoney(randomInteger(rng, 8_000, 55_000));
      const totalCapital = roundMoney(cash + holdingsCapital);
      const pushProvider = index % 2 === 0 ? 'apns' : 'fcm';
      const deviceId = `sim-device-${tag}`;
      const extra = {
        subscription: {
          status: 'active',
          started_at: now,
          last_synced_at: now,
          last_sync_reason: SIMULATION_LABEL,
        },
        notification_preferences: {
          in_app: true,
          email: true,
          push: true,
        },
        simulation: {
          label: SIMULATION_LABEL,
          seed,
          cash,
          sharedSymbol: WATCHLIST_SHARED_SYMBOL,
        },
        ...(index === 1 ? { admin_role: 'super_admin' } : {}),
      };

      const userResult = await client.query<{ id: string }>(
        `INSERT INTO users (
           email, name, plan, locale, timezone, is_active, last_login_at, extra
         ) VALUES ($1, $2, 'pro', 'zh-TW', 'Asia/Taipei', true, $3, $4::jsonb)
         RETURNING id::text`,
        [email, name, now, JSON.stringify(extra)],
      );
      const userId = userResult.rows[0]?.id;
      if (!userId) {
        throw new Error(`Failed to create seed user ${email}`);
      }

      await client.query(
        `INSERT INTO user_account (user_id, total_capital, currency, updated_at, extra)
         VALUES ($1, $2, 'USD', now(), $3::jsonb)`,
        [
          userId,
          totalCapital,
          JSON.stringify({
            simulated_cash: cash,
            simulation_label: SIMULATION_LABEL,
            seed,
          }),
        ],
      );

      for (const item of watchlist) {
        await client.query(
          `INSERT INTO user_watchlist (user_id, symbol, notify, min_score, extra)
           VALUES ($1, $2, true, $3, $4::jsonb)`,
          [
            userId,
            item.symbol,
            randomInteger(rng, 58, 86),
            JSON.stringify({
              simulation_label: SIMULATION_LABEL,
              seed,
            }),
          ],
        );
      }

      for (const item of holdings) {
        await client.query(
          `INSERT INTO user_portfolio (
             user_id, symbol, shares, avg_cost, total_capital,
             target_profit, stop_loss, notify, notes, updated_at, extra
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, now(), $9::jsonb)`,
          [
            userId,
            item.symbol,
            item.shares,
            item.avgCost,
            item.totalCapital,
            item.targetProfit,
            item.stopLoss,
            '模擬持倉',
            JSON.stringify({
              simulation_label: SIMULATION_LABEL,
              seed,
            }),
          ],
        );
      }

      await client.query(
        `INSERT INTO push_subscriptions (
           user_id, device_id, endpoint, provider,
           public_key, auth_key, user_agent, locale, timezone,
           is_active, last_seen_at, created_at, extra
         ) VALUES ($1, $2, $3, $4, NULL, NULL, $5, 'zh-TW', 'Asia/Taipei', true, now(), now(), $6::jsonb)`,
        [
          userId,
          deviceId,
          `https://push.example.test/${pushProvider}/${deviceId}`,
          pushProvider,
          `seed-${pushProvider}-agent/${tag}`,
          JSON.stringify({
            simulation_label: SIMULATION_LABEL,
            seed,
          }),
        ],
      );

      if (index === 1) {
        const session = buildSessionToken(userId);
        adminToken = session.token;
        adminUserId = userId;
        adminEmail = email;

        await client.query(
          `INSERT INTO sessions (token_hash, user_id, device_info, expires_at)
           VALUES ($1, $2, $3::jsonb, $4)`,
          [session.tokenHash, userId, JSON.stringify(DEFAULT_SESSION_DEVICE), session.expiresAt],
        );
      }

      summaries.push({
        index,
        userId,
        email,
        plan: 'pro',
        cash,
        totalCapital,
        watchlist: watchlist.map((item) => item.symbol),
        holdings: holdings.map((item) => ({
          symbol: item.symbol,
          shares: item.shares,
          avgCost: item.avgCost,
          totalCapital: item.totalCapital,
        })),
        pushProvider,
        deviceId,
      });
    }
  });

  await pool.query('REFRESH MATERIALIZED VIEW CONCURRENTLY active_symbols');

  const activeSymbols = await query<{ symbol: string }>(
    'SELECT symbol FROM active_symbols ORDER BY symbol ASC',
  );

  return {
    adminToken,
    adminUserId,
    adminEmail,
    activeSymbols: activeSymbols.map((item) => item.symbol),
    summaries,
  };
}

async function main() {
  const { count, seed } = parseArgs(process.argv.slice(2));
  const cleaned = await cleanupPreviousSeedUsers();
  await upsertSymbols();
  const result = await seedSubscribers(count, seed);

  console.log(JSON.stringify({
    ok: true,
    label: SIMULATION_LABEL,
    seed,
    requestedCount: count,
    deletedUsers: cleaned.deletedUsers,
    sharedSignalSymbol: WATCHLIST_SHARED_SYMBOL,
    admin: {
      userId: result.adminUserId,
      email: result.adminEmail,
      token: result.adminToken,
    },
    activeSymbols: result.activeSymbols,
    users: result.summaries,
  }, null, 2));
}

main()
  .catch((error) => {
    const normalizedError = normalizeExecutionError(error);
    console.error(JSON.stringify({
      ok: false,
      label: SIMULATION_LABEL,
      error: normalizedError.message,
    }, null, 2));
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([
      pool.end(),
    ]);
    process.exit(process.exitCode ?? 0);
  });
