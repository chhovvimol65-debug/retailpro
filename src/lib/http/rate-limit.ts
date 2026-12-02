import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import {
  createServerAdminSupabaseClient,
  getServerSupabaseConfigStatus,
} from '@/src/lib/supabase/server';

export interface RateLimitOptions {
  keyPrefix: string;
  windowMs: number;
  maxRequests: number;
  keyGenerator?: (req: Request) => string;
  memoryOnly?: boolean;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface BucketEntry {
  timestamps: number[];
}

export const USERNAME_LOCKOUT_WINDOW_MS = 15 * 60_000;
export const USERNAME_LOCKOUT_MAX_ATTEMPTS = 8;

const stores = new Map<string, Map<string, BucketEntry>>();
let lastPruneAt = 0;

function isValidIpLiteral(value: string): boolean {
  return value.length >= 3 && value.length <= 64 && /^[0-9a-fA-F:.]+$/.test(value);
}

function firstValidHeaderIp(headerVal: string | string[] | undefined): string | null {
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const candidate = raw.split(',')[0]?.trim() ?? '';
  return isValidIpLiteral(candidate) ? candidate : null;
}

/**
 * Extract client IP without trusting spoofable forwarding headers on untrusted hops.
 * - On Vercel: trust `x-vercel-forwarded-for` (or `x-real-ip`), which Vercel edge sets/overwrites.
 * - Behind an explicit reverse proxy (`TRUST_PROXY=true`): trust `x-real-ip` / `x-forwarded-for`.
 * - Otherwise: use socket remoteAddress / Express `req.ip` only.
 */
export function extractClientIp(req: Request): string {
  const runningOnVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const trustProxy = process.env.TRUST_PROXY === 'true';

  if (runningOnVercel) {
    const vercelIp =
      firstValidHeaderIp(req.headers['x-vercel-forwarded-for']) ??
      firstValidHeaderIp(req.headers['x-real-ip']) ??
      firstValidHeaderIp(req.headers['x-forwarded-for']);
    if (vercelIp) return vercelIp;
  } else if (trustProxy) {
    const proxyIp =
      firstValidHeaderIp(req.headers['x-real-ip']) ??
      firstValidHeaderIp(req.headers['x-forwarded-for']);
    if (proxyIp) return proxyIp;
  }

  const socketIp = req.socket?.remoteAddress || req.ip || 'unknown';
  return socketIp;
}

function pruneExpiredBuckets(now: number, windowMs: number): void {
  if (now - lastPruneAt < 60_000) return;
  lastPruneAt = now;
  for (const store of stores.values()) {
    for (const [key, entry] of store.entries()) {
      const active = entry.timestamps.filter((ts) => now - ts < windowMs);
      if (active.length === 0) {
        store.delete(key);
      } else {
        entry.timestamps = active;
      }
    }
  }
}

export function resetRateLimitStore(keyPrefix?: string): void {
  if (keyPrefix) {
    stores.get(keyPrefix)?.clear();
    return;
  }
  for (const store of stores.values()) {
    store.clear();
  }
}

function getOrCreateMemoryStore(keyPrefix: string): Map<string, BucketEntry> {
  let store = stores.get(keyPrefix);
  if (!store) {
    store = new Map<string, BucketEntry>();
    stores.set(keyPrefix, store);
  }
  return store;
}

function checkMemoryBucket(params: {
  keyPrefix: string;
  clientKey: string;
  windowMs: number;
  maxRequests: number;
  increment: boolean;
}): RateLimitCheckResult {
  const now = Date.now();
  pruneExpiredBuckets(now, params.windowMs);

  const store = getOrCreateMemoryStore(params.keyPrefix);
  const entry = store.get(params.clientKey) ?? { timestamps: [] };
  entry.timestamps = entry.timestamps.filter((ts) => now - ts < params.windowMs);

  if (entry.timestamps.length >= params.maxRequests) {
    const oldest = entry.timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((params.windowMs - (now - oldest)) / 1000),
    );
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  if (params.increment) {
    entry.timestamps.push(now);
    store.set(params.clientKey, entry);
  }

  return {
    allowed: true,
    remaining: Math.max(0, params.maxRequests - entry.timestamps.length),
    retryAfterSeconds: 0,
  };
}

async function tryUpstashIncrement(params: {
  bucketKey: string;
  windowMs: number;
  maxRequests: number;
}): Promise<RateLimitCheckResult | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token || process.env.VITEST === 'true') return null;

  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', params.bucketKey],
        ['PEXPIRE', params.bucketKey, params.windowMs, 'NX'],
        ['PTTL', params.bucketKey],
      ]),
    });
    if (!res.ok) return null;
    const results = (await res.json()) as Array<{ result?: unknown }>;
    const count = Number(results?.[0]?.result ?? 0);
    const pttlMs = Math.max(1000, Number(results?.[2]?.result ?? params.windowMs));
    if (!Number.isFinite(count) || count <= 0) return null;
    return {
      allowed: count <= params.maxRequests,
      remaining: Math.max(0, params.maxRequests - count),
      retryAfterSeconds: Math.max(1, Math.ceil(pttlMs / 1000)),
    };
  } catch {
    return null;
  }
}

async function tryUpstashReadCount(params: {
  bucketKey: string;
  windowMs: number;
  maxRequests: number;
}): Promise<RateLimitCheckResult | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token || process.env.VITEST === 'true') return null;

  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['GET', params.bucketKey],
        ['PTTL', params.bucketKey],
      ]),
    });
    if (!res.ok) return null;
    const results = (await res.json()) as Array<{ result?: unknown }>;
    const count = Number(results?.[0]?.result ?? 0);
    const pttlMs = Math.max(0, Number(results?.[1]?.result ?? 0));
    if (!Number.isFinite(count) || count <= 0) {
      return { allowed: true, remaining: params.maxRequests, retryAfterSeconds: 0 };
    }
    return {
      allowed: count < params.maxRequests,
      remaining: Math.max(0, params.maxRequests - count),
      retryAfterSeconds: Math.max(1, Math.ceil(pttlMs / 1000)),
    };
  } catch {
    return null;
  }
}

async function tryPostgresIncrement(params: {
  bucketKey: string;
  windowMs: number;
  maxRequests: number;
}): Promise<RateLimitCheckResult | null> {
  if (process.env.VITEST === 'true') return null;
  const cfg = getServerSupabaseConfigStatus();
  if (!cfg.urlConfigured || !cfg.serviceRoleConfigured) return null;

  try {
    const adminClient = createServerAdminSupabaseClient();
    const { data, error } = await adminClient.rpc('check_rate_limit_atomic', {
      p_bucket_key: params.bucketKey,
      p_window_ms: params.windowMs,
      p_max_requests: params.maxRequests,
    });
    if (error || !data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object') return null;
    const typed = row as {
      allowed?: boolean;
      current_count?: number;
      retry_after_seconds?: number;
    };
    const count = Number(typed.current_count ?? 0);
    return {
      allowed: Boolean(typed.allowed),
      remaining: Math.max(0, params.maxRequests - count),
      retryAfterSeconds: Math.max(1, Number(typed.retry_after_seconds ?? 1)),
    };
  } catch {
    return null;
  }
}

async function tryPostgresStatus(params: {
  bucketKey: string;
  maxRequests: number;
}): Promise<RateLimitCheckResult | null> {
  if (process.env.VITEST === 'true') return null;
  const cfg = getServerSupabaseConfigStatus();
  if (!cfg.urlConfigured || !cfg.serviceRoleConfigured) return null;

  try {
    const adminClient = createServerAdminSupabaseClient();
    const { data, error } = await adminClient.rpc('get_rate_limit_status', {
      p_bucket_key: params.bucketKey,
    });
    if (error || !data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object') return null;
    const typed = row as { current_count?: number; retry_after_seconds?: number };
    const count = Number(typed.current_count ?? 0);
    const retry = Number(typed.retry_after_seconds ?? 0);
    return {
      allowed: count < params.maxRequests,
      remaining: Math.max(0, params.maxRequests - count),
      retryAfterSeconds: count >= params.maxRequests ? Math.max(1, retry) : 0,
    };
  } catch {
    return null;
  }
}

async function clearDistributedBucket(bucketKey: string): Promise<void> {
  if (process.env.VITEST === 'true') return;
  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (upstashUrl && upstashToken) {
    try {
      await fetch(`${upstashUrl.replace(/\/+$/, '')}/del/${encodeURIComponent(bucketKey)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${upstashToken}` },
      });
    } catch {
      // ignore cleanup failure
    }
  }
  const cfg = getServerSupabaseConfigStatus();
  if (cfg.urlConfigured && cfg.serviceRoleConfigured) {
    try {
      const adminClient = createServerAdminSupabaseClient();
      await adminClient.rpc('clear_rate_limit_bucket', { p_bucket_key: bucketKey });
    } catch {
      // ignore cleanup failure
    }
  }
}

export async function consumeRateLimit(params: {
  keyPrefix: string;
  clientKey: string;
  windowMs: number;
  maxRequests: number;
  memoryOnly?: boolean;
}): Promise<RateLimitCheckResult> {
  if (params.memoryOnly) {
    return checkMemoryBucket({
      keyPrefix: params.keyPrefix,
      clientKey: params.clientKey,
      windowMs: params.windowMs,
      maxRequests: params.maxRequests,
      increment: true,
    });
  }

  const bucketKey = `${params.keyPrefix}:${params.clientKey}`;
  const upstash = await tryUpstashIncrement({
    bucketKey,
    windowMs: params.windowMs,
    maxRequests: params.maxRequests,
  });
  if (upstash) return upstash;

  const pg = await tryPostgresIncrement({
    bucketKey,
    windowMs: params.windowMs,
    maxRequests: params.maxRequests,
  });
  if (pg) return pg;

  return checkMemoryBucket({
    keyPrefix: params.keyPrefix,
    clientKey: params.clientKey,
    windowMs: params.windowMs,
    maxRequests: params.maxRequests,
    increment: true,
  });
}

function usernameBucketDigest(username: string): string {
  return crypto
    .createHash('sha256')
    .update(username.trim().toLowerCase())
    .digest('hex');
}

export async function assertUsernameLoginAllowed(username: string): Promise<void> {
  const digest = usernameBucketDigest(username);
  const bucketKey = `auth:lockout:user:${digest}`;

  const upstash = await tryUpstashReadCount({
    bucketKey,
    windowMs: USERNAME_LOCKOUT_WINDOW_MS,
    maxRequests: USERNAME_LOCKOUT_MAX_ATTEMPTS,
  });
  if (upstash) {
    if (!upstash.allowed) {
      throw new AppError('RATE_LIMITED', {
        messages: {
          en: `Too many failed login attempts for this username. Please wait ${Math.ceil(upstash.retryAfterSeconds / 60)} minute(s) before trying again.`,
          km: `គណនីនេះត្រូវបានផ្អាកបណ្តោះអាសន្នដោយសារព្យាយាមចូលខុសច្រើនដង។ សូមរង់ចាំ ${Math.ceil(upstash.retryAfterSeconds / 60)} នាទីមុនព្យាយាមម្តងទៀត។`,
        },
      });
    }
    return;
  }

  const pg = await tryPostgresStatus({
    bucketKey,
    maxRequests: USERNAME_LOCKOUT_MAX_ATTEMPTS,
  });
  if (pg) {
    if (!pg.allowed) {
      throw new AppError('RATE_LIMITED', {
        messages: {
          en: `Too many failed login attempts for this username. Please wait ${Math.ceil(pg.retryAfterSeconds / 60)} minute(s) before trying again.`,
          km: `គណនីនេះត្រូវបានផ្អាកបណ្តោះអាសន្នដោយសារព្យាយាមចូលខុសច្រើនដង។ សូមរង់ចាំ ${Math.ceil(pg.retryAfterSeconds / 60)} នាទីមុនព្យាយាមម្តងទៀត។`,
        },
      });
    }
    return;
  }

  const mem = checkMemoryBucket({
    keyPrefix: 'auth:lockout:user',
    clientKey: digest,
    windowMs: USERNAME_LOCKOUT_WINDOW_MS,
    maxRequests: USERNAME_LOCKOUT_MAX_ATTEMPTS,
    increment: false,
  });
  if (!mem.allowed) {
    throw new AppError('RATE_LIMITED', {
      messages: {
        en: `Too many failed login attempts for this username. Please wait ${Math.ceil(mem.retryAfterSeconds / 60)} minute(s) before trying again.`,
        km: `គណនីនេះត្រូវបានផ្អាកបណ្តោះអាសន្នដោយសារព្យាយាមចូលខុសច្រើនដង។ សូមរង់ចាំ ${Math.ceil(mem.retryAfterSeconds / 60)} នាទីមុនព្យាយាមម្តងទៀត។`,
      },
    });
  }
}

export async function recordUsernameLoginFailure(username: string): Promise<void> {
  const digest = usernameBucketDigest(username);
  await consumeRateLimit({
    keyPrefix: 'auth:lockout:user',
    clientKey: digest,
    windowMs: USERNAME_LOCKOUT_WINDOW_MS,
    maxRequests: USERNAME_LOCKOUT_MAX_ATTEMPTS,
  });
}

export async function clearUsernameLoginFailures(username: string): Promise<void> {
  const digest = usernameBucketDigest(username);
  stores.get('auth:lockout:user')?.delete(digest);
  await clearDistributedBucket(`auth:lockout:user:${digest}`);
}

export function createRateLimiter(options: RateLimitOptions) {
  getOrCreateMemoryStore(options.keyPrefix);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const clientKey = options.keyGenerator
        ? options.keyGenerator(req)
        : extractClientIp(req);

      const result = await consumeRateLimit({
        keyPrefix: options.keyPrefix,
        clientKey,
        windowMs: options.windowMs,
        maxRequests: options.maxRequests,
        memoryOnly: options.memoryOnly,
      });

      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));

      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        next(new AppError('RATE_LIMITED'));
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
