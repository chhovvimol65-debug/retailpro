import crypto from 'crypto';
import { z } from 'zod';
import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { parseWithAppError } from '@/src/lib/validation/schemas';
import { formatSupabaseAuthError } from '@/src/modules/auth/recovery-url';
import { buildImmutableAuditRecord } from '@/src/services/audit-service';

const uuidParamSchema = z.string().uuid();

export function requireUuidParam(value: string | undefined): string {
  return parseWithAppError(uuidParamSchema, value);
}

let activeAdminCache: { count: number; expiresAtMs: number } | null = null;

export function invalidateActiveAdminsCache(): void {
  activeAdminCache = null;
}

export async function countActiveAdmins(): Promise<number> {
  const now = Date.now();
  if (process.env.VITEST !== 'true' && activeAdminCache && activeAdminCache.expiresAtMs > now) {
    return activeAdminCache.count;
  }

  const adminClient = createServerAdminSupabaseClient();
  const { data: adminRole } = await adminClient
    .from('roles')
    .select('id')
    .eq('role_key', 'admin')
    .single();

  if (!adminRole) {
    return 0;
  }

  const { count, error } = await adminClient
    .from('user_profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role_id', adminRole.id)
    .eq('is_active', true)
    .is('deleted_at', null);

  if (error) {
    throw new AppError('INTERNAL_ERROR', { cause: error });
  }
  const resolved = count ?? 0;
  if (process.env.VITEST !== 'true') {
    activeAdminCache = { count: resolved, expiresAtMs: Date.now() + 10_000 };
  }
  return resolved;
}

export async function writeAuthAuditLog(
  params: Parameters<typeof buildImmutableAuditRecord>[0],
): Promise<void> {
  const adminClient = createServerAdminSupabaseClient();
  const record = buildImmutableAuditRecord(params);
  const { error } = await adminClient.from('audit_logs').insert(record);
  if (error) {
    logger.error('audit', 'insert_failed', { module: params.module, action: params.action });
  }
}

export function maskEmailForAudit(email: string): string {
  const [local = '', domain = ''] = email.toLowerCase().split('@');
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export function maskUsernameForAudit(username: string): string {
  const normalized = username.trim().toLowerCase();
  const prefix = normalized.slice(0, Math.min(2, normalized.length));
  return `${prefix}***`;
}

export function buildInternalAuthEmail(): string {
  return `noemail_${crypto.randomUUID()}@internal.retailpro.local`;
}

export function normalizeOptionalEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim().toLowerCase() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

export function isMissingUsernameColumnError(
  err: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!err) return false;
  return (
    err.code === '42703' ||
    Boolean(
      err.message?.toLowerCase().includes('username') &&
        err.message?.toLowerCase().includes('column'),
    )
  );
}

export function isInternalPlaceholderEmail(email: string | null | undefined): boolean {
  return Boolean(email && email.trim().toLowerCase().endsWith('@internal.retailpro.local'));
}

export function mapSupabasePasswordResetError(err: {
  message?: string;
  status?: number;
  code?: string;
}): AppError {
  const rawMessage = err.message ?? '';
  const code = err.code ?? '';
  const lower = `${code} ${rawMessage}`.toLowerCase();

  if (
    err.status === 429 ||
    lower.includes('rate limit') ||
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('security purposes, you can only request this after') ||
    lower.includes('too many requests')
  ) {
    return new AppError('RATE_LIMITED', {
      messages: {
        en: formatSupabaseAuthError(rawMessage, 'en', code),
        km: formatSupabaseAuthError(rawMessage, 'km', code),
      },
      cause: err,
    });
  }

  if (
    lower.includes('redirect') &&
    (lower.includes('not allowed') || lower.includes('invalid') || lower.includes('url'))
  ) {
    return new AppError('VALIDATION_FAILED', {
      messages: {
        en: formatSupabaseAuthError(rawMessage, 'en', code),
        km: formatSupabaseAuthError(rawMessage, 'km', code),
      },
      cause: err,
    });
  }

  return new AppError('CONFIG_MISSING', {
    messages: {
      en: 'Unable to send password reset email via Supabase. Please verify Supabase Redirect URLs / SMTP settings or ask an Admin to reset your password.',
      km: 'មិនអាចផ្ញើអ៊ីមែលកំណត់ពាក្យសម្ងាត់តាម Supabase បានទេ។ សូមពិនិត្យ Redirect URLs / SMTP ក្នុង Supabase ឬទាក់ទង Admin ដើម្បីកំណត់ពាក្យសម្ងាត់ថ្មី។',
    },
    cause: err,
  });
}

export const passwordChangedSchema = z.object({
  source: z.enum(['profile', 'recovery']).default('profile'),
});

export function timingSafeTokenMatch(provided: string, expected: string): boolean {
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

let bootstrapAdminQueue: Promise<void> = Promise.resolve();

export async function withBootstrapMutex<T>(fn: () => Promise<T>): Promise<T> {
  const prev = bootstrapAdminQueue;
  let release!: () => void;
  bootstrapAdminQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}
