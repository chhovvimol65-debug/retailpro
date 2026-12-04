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

export async function apiFetch<T>(
  path: string,
  options?: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    accessToken?: string | null;
    locale?: Locale;
    body?: unknown;
    signal?: AbortSignal;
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

  const response = await fetch(path, {
    method: options?.method ?? 'GET',
    headers,
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options?.signal ? { signal: options.signal } : {}),
  });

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
