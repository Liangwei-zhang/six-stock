import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import type { PoolClient } from 'pg';
import { query, queryOne, transaction } from '../db/pool.js';
import { redis } from '../core/cache.js';
import { adminEmails, config } from '../core/config.js';

export interface UserRecord {
  id: string;
  email: string;
  name: string | null;
  plan: 'free' | 'pro' | 'max' | 'premium';
  locale: string;
  timezone: string;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

const memoryCodes = new Map<string, { code: string; expiresAt: number }>();
const memoryVerifyAttempts = new Map<string, { count: number; expiresAt: number }>();
const memoryCodeLimits = new Map<string, number>();

export interface CodeRateLimitStatus {
  limited: boolean;
  retryAfter: number;
}

function redisReady(): boolean {
  return redis.status === 'ready';
}

function getMemoryCode(email: string): string | null {
  const entry = memoryCodes.get(email);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryCodes.delete(email);
    return null;
  }
  return entry.code;
}

export function isAdminEmail(email: string): boolean {
  return adminEmails.has(email.trim().toLowerCase());
}

export function generateCode(): string {
  return String(crypto.randomInt(100000, 999999));
}

export async function saveEmailCode(
  email: string,
  code: string,
  ip: string | null,
): Promise<void> {
  const normalizedEmail = email.toLowerCase();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

  await query(
    `INSERT INTO email_codes (email, code, ip, expires_at)
     VALUES (lower($1), $2, $3::inet, $4)`,
    [normalizedEmail, code, ip, expiresAt],
  );

  if (!redisReady()) {
    memoryCodes.set(normalizedEmail, { code, expiresAt: Date.now() + 300_000 });
    return;
  }

  try {
    await redis.setex(`code:${normalizedEmail}`, 300, code);
  } catch {
    memoryCodes.set(normalizedEmail, { code, expiresAt: Date.now() + 300_000 });
  }
}

export async function getLatestActiveEmailCode(email: string): Promise<string | null> {
  const normalizedEmail = email.toLowerCase();

  const memoryCode = getMemoryCode(normalizedEmail);
  if (memoryCode) {
    return memoryCode;
  }

  if (redisReady()) {
    try {
      const cached = await redis.get(`code:${normalizedEmail}`);
      if (cached) {
        return cached;
      }
    } catch {
      // Fall through to persisted store.
    }
  }

  const row = await queryOne<{ code: string }>(
    `SELECT code FROM email_codes
     WHERE lower(email) = $1
       AND used_at IS NULL
       AND expires_at > now()
     ORDER BY id DESC
     LIMIT 1`,
    [normalizedEmail],
  );
  return row?.code ?? null;
}

export async function verifyEmailCode(
  email: string,
  code: string,
): Promise<boolean> {
  const normalizedEmail = email.toLowerCase();
  const attemptKey = `verify_attempt:${normalizedEmail}`;

  if (!redisReady()) {
    const attemptEntry = memoryVerifyAttempts.get(attemptKey);
    if (attemptEntry && attemptEntry.expiresAt > Date.now()) {
      attemptEntry.count += 1;
      if (attemptEntry.count > 5) return false;
    } else {
      memoryVerifyAttempts.set(attemptKey, { count: 1, expiresAt: Date.now() + 300_000 });
    }

    const memoryCode = getMemoryCode(normalizedEmail);
    if (memoryCode && memoryCode === code) {
      memoryCodes.delete(normalizedEmail);
      query(
        `UPDATE email_codes SET used_at = now()
         WHERE lower(email) = $1 AND code = $2 AND used_at IS NULL AND expires_at > now()`,
        [normalizedEmail, code],
      ).catch(err => console.error('[auth] failed to mark code used:', err.message));
      return true;
    }
  } else {
    try {
      const attempts = await redis.incr(attemptKey);
      if (attempts === 1) await redis.expire(attemptKey, 300);
      if (attempts > 5) return false;
    } catch {
      const attemptEntry = memoryVerifyAttempts.get(attemptKey);
      if (attemptEntry && attemptEntry.expiresAt > Date.now()) {
        attemptEntry.count += 1;
        if (attemptEntry.count > 5) return false;
      } else {
        memoryVerifyAttempts.set(attemptKey, { count: 1, expiresAt: Date.now() + 300_000 });
      }
    }

    try {
      const cached = await redis.get(`code:${normalizedEmail}`);
      if (cached && cached === code) {
        await redis.del(`code:${normalizedEmail}`);
        query(
          `UPDATE email_codes SET used_at = now()
           WHERE lower(email) = $1 AND code = $2 AND used_at IS NULL AND expires_at > now()`,
          [normalizedEmail, code],
        ).catch(err => console.error('[auth] failed to mark code used:', err.message));
        return true;
      }
    } catch {
      const memoryCode = getMemoryCode(normalizedEmail);
      if (memoryCode && memoryCode === code) {
        memoryCodes.delete(normalizedEmail);
        return true;
      }
    }
  }

  const row = await queryOne<{ id: number }>(
    `SELECT id FROM email_codes
     WHERE lower(email) = $1 AND code = $2
       AND used_at IS NULL AND expires_at > now()
     LIMIT 1`,
    [normalizedEmail, code],
  );
  if (!row) return false;

  await query(`UPDATE email_codes SET used_at = now() WHERE id = $1`, [row.id]);
  return true;
}

export async function upsertUser(
  email: string,
  preferences: { locale?: string; timezone?: string } = {},
): Promise<UserRecord> {
  const normalizedEmail = email.toLowerCase();
  return transaction(async (client: PoolClient) => {
    const existing = await client.query<UserRecord>(
      `SELECT * FROM users WHERE lower(email) = $1 LIMIT 1`,
      [normalizedEmail],
    );
    if (existing.rows.length > 0) {
      await client.query(
        `UPDATE users SET last_login_at = now() WHERE id = $1`,
        [existing.rows[0].id],
      );
      return existing.rows[0];
    }

    const locale = preferences.locale ?? 'zh-CN';
    const timezone = preferences.timezone ?? 'Asia/Shanghai';
    const { rows } = await client.query<UserRecord>(
      `INSERT INTO users (email, last_login_at, locale, timezone, extra)
       VALUES (lower($1), now(), $2, $3, $4::jsonb)
       RETURNING *`,
      [
        normalizedEmail,
        locale,
        timezone,
        JSON.stringify({
          subscription: {
            status: 'draft',
            started_at: null,
            last_synced_at: null,
            last_sync_reason: null,
          },
        }),
      ],
    );

    await client.query(
      `INSERT INTO user_account (user_id, total_capital, currency)
       VALUES ($1, 0, 'USD') ON CONFLICT DO NOTHING`,
      [rows[0].id],
    );

    return rows[0];
  });
}

export async function createSession(
  userId: string,
  deviceInfo: Record<string, unknown> = {},
): Promise<string> {
  const expiresAt = new Date(Date.now() + config.JWT_EXPIRES_IN * 1000);
  const payload = { sub: userId, iat: Math.floor(Date.now() / 1000) };
  const token = jwt.sign(payload, config.JWT_SECRET, {
    expiresIn: config.JWT_EXPIRES_IN,
  });

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await query(
    `INSERT INTO sessions (token_hash, user_id, device_info, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [tokenHash, userId, JSON.stringify(deviceInfo), expiresAt.toISOString()],
  );

  return token;
}

export async function verifySession(token: string): Promise<string> {
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(token, config.JWT_SECRET) as jwt.JwtPayload;
  } catch {
    throw new Error('TOKEN_INVALID');
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const session = await queryOne(
    `SELECT user_id FROM sessions
     WHERE token_hash = $1 AND expires_at > now()
     LIMIT 1`,
    [tokenHash],
  );
  if (!session) throw new Error('TOKEN_REVOKED');

  return payload.sub as string;
}

export async function revokeSession(token: string): Promise<void> {
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await query(`DELETE FROM sessions WHERE token_hash = $1`, [tokenHash]);
}

export async function consumeCodeRateLimit(email: string): Promise<CodeRateLimitStatus> {
  const key = `code_limit:${email.toLowerCase()}`;
  const now = Date.now();

  if (!redisReady()) {
    const expiresAt = memoryCodeLimits.get(key);
    if (expiresAt && expiresAt > now) {
      return {
        limited: true,
        retryAfter: Math.max(1, Math.ceil((expiresAt - now) / 1000)),
      };
    }
    memoryCodeLimits.set(key, now + 60_000);
    return { limited: false, retryAfter: 60 };
  }

  try {
    const ttl = await redis.ttl(key);
    if (ttl > 0) {
      return { limited: true, retryAfter: ttl };
    }
    await redis.setex(key, 60, '1');
    return { limited: false, retryAfter: 60 };
  } catch {
    const expiresAt = memoryCodeLimits.get(key);
    if (expiresAt && expiresAt > now) {
      return {
        limited: true,
        retryAfter: Math.max(1, Math.ceil((expiresAt - now) / 1000)),
      };
    }
    memoryCodeLimits.set(key, now + 60_000);
    return { limited: false, retryAfter: 60 };
  }
}
