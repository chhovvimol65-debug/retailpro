import type { Locale } from '@/src/types/domain';

export class ApiClientError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

let onSessionRevokedHandler: (() => void) | null = null;

export function registerSessionRevokedHandler(handler: () => void): () => void {
  onSessionRevokedHandler = handler;
  return () => {
    if (onSessionRevokedHandler === handler) {
      onSessionRevokedHandler = null;
    }
  };
}

export const DEFAULT_API_TIMEOUT_MS = 20_000;
export const DEFAULT_GET_CACHE_TTL_MS = 10_000;
const DEFAULT_RETRY_DELAY_MS = 400;
const MAX_GET_CACHE_ENTRIES = 150;

const networkRetryListeners = new Set<(retrying: boolean) => void>();
let activeRetryCount = 0;

function notifyRetryChange(delta: number): void {
  const wasRetrying = activeRetryCount > 0;
  activeRetryCount = Math.max(0, activeRetryCount + delta);
  const isRetrying = activeRetryCount > 0;
  if (wasRetrying !== isRetrying) {
    for (const listener of networkRetryListeners) {
      try {
        listener(isRetrying);
      } catch {
        // Ignore subscriber callback errors
      }
    }
  }
}

export function subscribeNetworkRetryStatus(
  listener: (retrying: boolean) => void,
): () => void {
  networkRetryListeners.add(listener);
  listener(activeRetryCount > 0);
  return () => {
    networkRetryListeners.delete(listener);
  };
}

interface CacheEntry {
  value: unknown;
  expiresAtMs: number;
}

const getResponseCache = new Map<string, CacheEntry>();
const inflightGetRequests = new Map<string, Promise<unknown>>();

export function invalidateApiCache(): void {
  getResponseCache.clear();
}

export function resetApiClientStateForTests(): void {
  getResponseCache.clear();
  inflightGetRequests.clear();
  activeRetryCount = 0;
}

function buildGetCacheKey(path: string, accessToken?: string | null, locale?: Locale): string {
  return `${accessToken ?? ''}::${locale ?? 'km'}::${path}`;
}

function setBoundedCacheEntry(key: string, value: unknown, ttlMs: number): void {
  if (ttlMs <= 0) return;
  if (getResponseCache.size >= MAX_GET_CACHE_ENTRIES) {
    const firstKey = getResponseCache.keys().next().value;
    if (firstKey !== undefined) {
      getResponseCache.delete(firstKey);
    }
  }
  getResponseCache.set(key, {
    value,
    expiresAtMs: Date.now() + ttlMs,
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function performSingleFetch<T>(
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  options?: {
    accessToken?: string | null;
    locale?: Locale;
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  },
): Promise<T> {
  const headers: Record<string, string> = {
    'x-locale': options?.locale ?? 'km',
  };
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options?.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onExternalAbort = () => {
    controller.abort(options?.signal?.reason);
  };

  if (options?.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      const timeoutMsg =
        options?.locale === 'en'
          ? 'Request timed out. Please check your internet connection and try again.'
          : 'សំណើទៅកាន់ម៉ាស៊ីនមេផុតកំណត់ពេលវេលា។ សូមពិនិត្យអ៊ីនធឺណិត ហើយព្យាយាមម្តងទៀត។';
      throw new ApiClientError('REQUEST_TIMEOUT', timeoutMsg, 408);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (options?.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }

  const rawText = await response.text();
  let json:
    | T
    | { ok: false; error?: { code?: string; message?: string } }
    | null = null;

  if (rawText.trim().length > 0) {
    try {
      json = JSON.parse(rawText) as
        | T
        | { ok: false; error?: { code?: string; message?: string } };
    } catch {
      const fallbackMsg =
        options?.locale === 'en'
          ? `Unexpected non-JSON response from server (HTTP ${response.status})`
          : `ម៉ាស៊ីនមេបានផ្ញើទិន្នន័យមិនមែនជា JSON (HTTP ${response.status})`;
      throw new ApiClientError('INTERNAL_ERROR', fallbackMsg, response.status);
    }
  }

  if (!response.ok) {
    const errPayload = (json ?? {}) as { error?: { code?: string; message?: string } };
    const code = errPayload.error?.code ?? 'INTERNAL_ERROR';
    const message = errPayload.error?.message ?? `Request failed (${response.status})`;
    if (response.status === 401 && code === 'AUTH_SESSION_REVOKED' && onSessionRevokedHandler) {
      onSessionRevokedHandler();
    }
    throw new ApiClientError(code, message, response.status);
  }

  return (json ?? {}) as T;
}

export async function apiFetch<T>(
  path: string,
  options?: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    accessToken?: string | null;
    locale?: Locale;
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
    cacheTtlMs?: number;
    noCache?: boolean;
    retryDelayMs?: number;
  },
): Promise<T> {
  const method = options?.method ?? 'GET';
  const isIdempotentGet = method === 'GET';
  const useCache = isIdempotentGet && !options?.noCache;
  const cacheTtlMs = options?.cacheTtlMs ?? DEFAULT_GET_CACHE_TTL_MS;
  const cacheKey = buildGetCacheKey(path, options?.accessToken, options?.locale);

  if (!isIdempotentGet) {
    invalidateApiCache();
    try {
      return await performSingleFetch<T>(path, method, options);
    } finally {
      invalidateApiCache();
    }
  }

  if (useCache && !options?.signal?.aborted) {
    const cached = getResponseCache.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.value as T;
    }
    if (cached) {
      getResponseCache.delete(cacheKey);
    }
  }

  // Deduplicate identical in-flight GETs unless an exclusive AbortSignal is supplied
  if (!options?.signal && useCache) {
    const existingInflight = inflightGetRequests.get(cacheKey);
    if (existingInflight) {
      return existingInflight as Promise<T>;
    }
  }

  const executeWithSingleGetRetry = async (): Promise<T> => {
    try {
      const data = await performSingleFetch<T>(path, 'GET', options);
      if (useCache) {
        setBoundedCacheEntry(cacheKey, data, cacheTtlMs);
      }
      return data;
    } catch (err) {
      const callerAborted = Boolean(options?.signal?.aborted);
      const shouldRetry =
        !callerAborted &&
        (!(err instanceof ApiClientError) ||
          err.code === 'REQUEST_TIMEOUT' ||
          isRetryableStatus(err.status));

      if (!shouldRetry) {
        throw err;
      }

      notifyRetryChange(1);
      try {
        await sleepMs(options?.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS, options?.signal);
        const retriedData = await performSingleFetch<T>(path, 'GET', options);
        if (useCache) {
          setBoundedCacheEntry(cacheKey, retriedData, cacheTtlMs);
        }
        return retriedData;
      } finally {
        notifyRetryChange(-1);
      }
    }
  };

  if (!options?.signal && useCache) {
    const promise = executeWithSingleGetRetry().finally(() => {
      inflightGetRequests.delete(cacheKey);
    });
    inflightGetRequests.set(cacheKey, promise);
    return promise;
  }

  return executeWithSingleGetRetry();
}
