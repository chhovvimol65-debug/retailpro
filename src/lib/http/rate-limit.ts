import type { NextFunction, Request, Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';

export interface RateLimitOptions {
  keyPrefix: string;
  windowMs: number;
  maxRequests: number;
  keyGenerator?: (req: Request) => string;
}

interface BucketEntry {
  timestamps: number[];
}

const stores = new Map<string, Map<string, BucketEntry>>();
let lastPruneAt = 0;

export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || req.ip || 'unknown';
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

export function createRateLimiter(options: RateLimitOptions) {
  let store = stores.get(options.keyPrefix);
  if (!store) {
    store = new Map<string, BucketEntry>();
    stores.set(options.keyPrefix, store);
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    pruneExpiredBuckets(now, options.windowMs);

    const clientKey = options.keyGenerator ? options.keyGenerator(req) : extractClientIp(req);
    const entry = store.get(clientKey) ?? { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((ts) => now - ts < options.windowMs);

    if (entry.timestamps.length >= options.maxRequests) {
      const oldest = entry.timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((options.windowMs - (now - oldest)) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      next(new AppError('RATE_LIMITED'));
      return;
    }

    entry.timestamps.push(now);
    store.set(clientKey, entry);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - entry.timestamps.length)));
    next();
  };
}
