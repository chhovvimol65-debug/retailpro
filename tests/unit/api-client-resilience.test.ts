import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  apiFetch,
  DEFAULT_API_TIMEOUT_MS,
  invalidateApiCache,
  resetApiClientStateForTests,
  subscribeNetworkRetryStatus,
} from '@/src/lib/api/client';

describe('apiFetch Frontend Resilience (Timeout, GET Retry, Dedupe, Cache)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetApiClientStateForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('defaults timeout to 20s and aborts hung requests with REQUEST_TIMEOUT', async () => {
    expect(DEFAULT_API_TIMEOUT_MS).toBe(20_000);

    globalThis.fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'));
        });
      });
    }) as typeof fetch;

    await expect(
      apiFetch('/api/slow-endpoint', {
        method: 'POST',
        timeoutMs: 25,
      }),
    ).rejects.toMatchObject({
      name: 'Error',
      code: 'REQUEST_TIMEOUT',
      status: 408,
    });
  });

  it('automatically retries idempotent GET once on 503/network error and notifies retry subscribers', async () => {
    const statuses: boolean[] = [];
    const unsub = subscribeNetworkRetryStatus((retrying) => statuses.push(retrying));

    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Upstream busy' } }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, items: [1, 2] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const data = await apiFetch<{ ok: true; items: number[] }>('/api/products', {
      accessToken: 'tok-1',
      locale: 'en',
      retryDelayMs: 1,
    });

    unsub();
    expect(data.items).toEqual([1, 2]);
    expect(calls).toBe(2);
    expect(statuses).toEqual([false, true, false]);
  });

  it('never retries non-idempotent POST/PATCH/DELETE mutations', async () => {
    let postCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      postCalls += 1;
      return new Response(JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Gateway down' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await expect(
      apiFetch('/api/sales/checkout', {
        method: 'POST',
        accessToken: 'tok-1',
        body: { idempotencyKey: 'abc' },
        retryDelayMs: 1,
      }),
    ).rejects.toBeInstanceOf(ApiClientError);

    expect(postCalls).toBe(1);
  });

  it('deduplicates concurrent identical GETs, caches responses briefly, and invalidates on mutations', async () => {
    let fetchCount = 0;
    globalThis.fetch = vi.fn(async (_input, init) => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, seq: fetchCount }), { status: 200 });
    }) as typeof fetch;

    // Two simultaneous identical GETs -> single underlying fetch
    const [a, b] = await Promise.all([
      apiFetch<{ ok: true; seq: number }>('/api/categories', { accessToken: 'u1', locale: 'en' }),
      apiFetch<{ ok: true; seq: number }>('/api/categories', { accessToken: 'u1', locale: 'en' }),
    ]);
    expect(a.seq).toBe(1);
    expect(b.seq).toBe(1);
    expect(fetchCount).toBe(1);

    // Subsequent GET within TTL uses cache
    const c = await apiFetch<{ ok: true; seq: number }>('/api/categories', { accessToken: 'u1', locale: 'en' });
    expect(c.seq).toBe(1);
    expect(fetchCount).toBe(1);

    // Different locale bypasses u1/en cache key
    const d = await apiFetch<{ ok: true; seq: number }>('/api/categories', { accessToken: 'u1', locale: 'km' });
    expect(d.seq).toBe(2);
    expect(fetchCount).toBe(2);

    // Mutation automatically invalidates cache
    await apiFetch('/api/categories', {
      method: 'POST',
      accessToken: 'u1',
      body: { nameEn: 'New' },
    });
    expect(fetchCount).toBe(3);

    const e = await apiFetch<{ ok: true; seq: number }>('/api/categories', { accessToken: 'u1', locale: 'en' });
    expect(e.seq).toBe(4);
    expect(fetchCount).toBe(4);

    invalidateApiCache();
  });
});
