import type { Request, Response, NextFunction } from 'express';
import { redis } from '../core/cache.js';

const memoryRateBuckets = new Map<string, number[]>();
const memoryBlacklist = new Map<string, number>();

function redisReady(): boolean {
  return redis.status === 'ready';
}

function cleanupMemoryBucket(key: string, cutoff: number): number[] {
  const next = (memoryRateBuckets.get(key) ?? []).filter(timestamp => timestamp > cutoff);
  memoryRateBuckets.set(key, next);
  return next;
}

export function rateLimiter(limit: number, windowSec = 60) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const ip = (req.ip ?? req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
    const seg = req.path.replace(/\//g, ':');
    const key = `rl:${ip}${seg}`;
    const nowMs = Date.now();
    const windowMs = windowSec * 1000;

    if (!redisReady()) {
      const bucket = cleanupMemoryBucket(key, nowMs - windowMs);
      if (bucket.length >= limit) {
        return res.status(429).json({
          error: '请求过于频繁，请稍后再试',
          retryAfter: windowSec,
        });
      }
      bucket.push(nowMs);
      memoryRateBuckets.set(key, bucket);
      return next();
    }

    try {
      const results = await redis
        .pipeline()
        .zremrangebyscore(key, 0, nowMs - windowMs)
        .zcard(key)
        .zadd(key, nowMs, `${nowMs}-${Math.random()}`)
        .expire(key, windowSec + 5)
        .exec();

      const count = (results?.[1]?.[1] as number) ?? 0;
      if (count >= limit) {
        return res.status(429).json({
          error: '请求过于频繁，请稍后再试',
          retryAfter: windowSec,
        });
      }
    } catch (err) {
      console.warn('[rateLimiter] Redis unavailable, falling back to memory:', (err as Error).message);
      const bucket = cleanupMemoryBucket(key, nowMs - windowMs);
      if (bucket.length >= limit) {
        return res.status(429).json({
          error: '请求过于频繁，请稍后再试',
          retryAfter: windowSec,
        });
      }
      bucket.push(nowMs);
      memoryRateBuckets.set(key, bucket);
    }

    next();
  };
}

export async function checkBlacklist(ip: string): Promise<boolean> {
  if (!redisReady()) {
    const expiresAt = memoryBlacklist.get(ip);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      memoryBlacklist.delete(ip);
      return false;
    }
    return true;
  }

  try {
    const blocked = await redis.get(`blacklist:${ip}`);
    return blocked !== null;
  } catch {
    return false;
  }
}

export async function blacklistMiddleware(req: Request, res: Response, next: NextFunction) {
  const ip = (req.ip ?? req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
  if (await checkBlacklist(ip)) {
    return res.status(403).json({ error: '访问被拒绝' });
  }
  next();
}

export async function addToBlacklist(
  ip: string,
  reason = 'manual',
  ttlSec = 86_400 * 30,
): Promise<void> {
  if (!redisReady()) {
    memoryBlacklist.set(ip, Date.now() + ttlSec * 1000);
    return;
  }

  try {
    await redis.setex(`blacklist:${ip}`, ttlSec, reason);
  } catch (err) {
    console.error('[blacklist] add failed:', (err as Error).message);
    memoryBlacklist.set(ip, Date.now() + ttlSec * 1000);
  }
}

export async function removeFromBlacklist(ip: string): Promise<void> {
  memoryBlacklist.delete(ip);

  if (!redisReady()) {
    return;
  }

  try {
    await redis.del(`blacklist:${ip}`);
  } catch (err) {
    console.error('[blacklist] remove failed:', (err as Error).message);
  }
}

export async function getRateLimitStats(): Promise<{
  active_keys: number;
  window_seconds: number;
  default_limit: number;
}> {
  if (!redisReady()) {
    return {
      active_keys: memoryRateBuckets.size,
      window_seconds: 60,
      default_limit: 1000,
    };
  }

  try {
    let cursor = '0';
    let count = 0;
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', 'rl:*', 'COUNT', '1000');
      cursor = next;
      count += keys.length;
    } while (cursor !== '0');

    return { active_keys: count, window_seconds: 60, default_limit: 1000 };
  } catch {
    return { active_keys: memoryRateBuckets.size, window_seconds: 60, default_limit: 1000 };
  }
}
