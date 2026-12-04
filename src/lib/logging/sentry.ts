import crypto from 'node:crypto';

export interface ParsedSentryDsn {
  endpoint: string;
  publicKey: string;
  projectId: string;
}

const SENSITIVE_HEADER_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-bootstrap-token',
  'x-api-key',
  'proxy-authorization',
]);

export function parseSentryDsn(rawDsn: string | undefined): ParsedSentryDsn | null {
  const trimmed = rawDsn?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\/+/, '').split('/')[0];
    if (!publicKey || !projectId || !url.host) return null;
    const portPart = url.port ? `:${url.port}` : '';
    const endpoint = `${url.protocol}//${url.hostname}${portPart}/api/${projectId}/store/`;
    return {
      endpoint,
      publicKey,
      projectId,
    };
  } catch {
    return null;
  }
}

export function isSentryConfigured(): boolean {
  return parseSentryDsn(process.env.SENTRY_DSN) !== null;
}

export function scrubSensitiveText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]');
}

export function sanitizeSentryHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.toLowerCase();
    if (
      SENSITIVE_HEADER_KEYS.has(key) ||
      key.includes('token') ||
      key.includes('secret') ||
      key.includes('password') ||
      key.includes('service_role')
    ) {
      sanitized[key] = '[REDACTED]';
      continue;
    }
    if (Array.isArray(rawVal)) {
      sanitized[key] = scrubSensitiveText(rawVal.join(', '));
    } else if (typeof rawVal === 'string') {
      sanitized[key] = scrubSensitiveText(rawVal);
    }
  }
  return sanitized;
}

export interface SentryErrorContext {
  path?: string;
  method?: string;
  status?: number;
  code?: string;
  headers?: Record<string, string | string[] | undefined>;
  allowInTests?: boolean;
}

export async function captureServerException(
  err: unknown,
  context: SentryErrorContext = {},
): Promise<boolean> {
  if (process.env.VITEST === 'true' && !context.allowInTests) {
    return false;
  }

  const parsed = parseSentryDsn(process.env.SENTRY_DSN);
  if (!parsed) return false;

  const errorObj = err instanceof Error ? err : new Error(String(err ?? 'Unknown error'));
  const eventId = crypto.randomUUID().replace(/-/g, '');
  const timestamp = Math.floor(Date.now() / 1000);

  const payload = {
    event_id: eventId,
    timestamp,
    level: 'error',
    platform: 'node',
    environment: process.env.NODE_ENV ?? 'development',
    tags: {
      service: 'retailpro-api',
      ...(context.code ? { error_code: context.code } : {}),
      ...(context.status !== undefined ? { http_status: String(context.status) } : {}),
    },
    exception: {
      values: [
        {
          type: errorObj.name || 'Error',
          value: scrubSensitiveText(errorObj.message || 'Server error'),
          ...(errorObj.stack
            ? {
                stacktrace: {
                  frames: scrubSensitiveText(errorObj.stack)
                    .split('\n')
                    .slice(1, 15)
                    .map((line) => ({ filename: line.trim() })),
                },
              }
            : {}),
        },
      ],
    },
    request: {
      ...(context.method ? { method: context.method } : {}),
      ...(context.path ? { url: context.path } : {}),
      ...(context.headers ? { headers: sanitizeSentryHeaders(context.headers) } : {}),
    },
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(parsed.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=retailpro/1.0`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    return res.ok;
  } catch {
    return false;
  }
}
