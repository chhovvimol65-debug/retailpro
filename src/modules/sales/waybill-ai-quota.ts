import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { mapPostgresError } from '@/src/modules/inventory/shared';

export const DEFAULT_WAYBILL_AI_DAILY_USER_LIMIT = 200;
export const DEFAULT_WAYBILL_AI_DAILY_GLOBAL_LIMIT = 1000;

export interface WaybillAiDailyQuotaStatus {
  allowed: boolean;
  limitScope: 'GLOBAL' | 'USER' | null;
  usageDate: string;
  userUsed: number;
  userLimit: number;
  globalUsed: number;
  globalLimit: number;
}

export interface WaybillAiDailyUsageSnapshot {
  usageDate: string;
  userUsed?: number;
  userLimit: number;
  globalUsed: number;
  globalLimit: number;
}

/**
 * Returns the current business date in Cambodia timezone (Asia/Phnom_Penh, UTC+7)
 * formatted strictly as `YYYY-MM-DD`.
 */
export function getWaybillAiUsageDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Phnom_Penh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Computes approximate seconds remaining until the next midnight in Asia/Phnom_Penh (UTC+7).
 */
export function getSecondsUntilNextPhnomPenhMidnight(now: Date = new Date()): number {
  const utcPlus7Ms = now.getTime() + 7 * 60 * 60 * 1000;
  const msIntoDay = ((utcPlus7Ms % 86_400_000) + 86_400_000) % 86_400_000;
  const remainingMs = 86_400_000 - msIntoDay;
  return Math.max(60, Math.ceil(remainingMs / 1000));
}

function isMissingDailyQuotaSchemaError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    error.code === '42883' ||
    error.code === '42P01' ||
    error.code === 'PGRST202' ||
    error.code === 'PGRST205' ||
    Boolean(error.message?.includes('consume_waybill_ai_daily_quota')) ||
    Boolean(error.message?.includes('waybill_ai_daily_usage'))
  );
}

/**
 * Atomically reserves one Gemini waybill extraction slot for `(usageDate, userId)`
 * and `(usageDate, 'GLOBAL')` inside PostgreSQL (`FOR UPDATE` row locks).
 */
export async function reserveWaybillAiDailyQuota(params: {
  actorUserId: string;
  usageDate?: string;
}): Promise<WaybillAiDailyQuotaStatus> {
  const adminClient = createServerAdminSupabaseClient();
  const usageDate = params.usageDate ?? getWaybillAiUsageDate();

  const { data, error } = await adminClient.rpc('consume_waybill_ai_daily_quota', {
    p_user_id: params.actorUserId,
    p_usage_date: usageDate,
  });

  if (error) {
    if (isMissingDailyQuotaSchemaError(error)) {
      throw new AppError('CONFIG_MISSING', {
        cause: error,
        messages: {
          en: 'Database migration 0028_waybill_ai_daily_caps.sql has not been applied yet.',
          km: 'មិនទាន់បានដំណើរការ SQL Migration 0028_waybill_ai_daily_caps.sql នៅឡើយទេ។',
        },
      });
    }
    logger.error('waybill_ai', 'quota_reserve_failed', {
      code: error.code ?? null,
      message: error.message ?? null,
    });
    const mapped = mapPostgresError(error);
    if (mapped.code !== 'INTERNAL_ERROR') {
      throw mapped;
    }
    throw new AppError('INTERNAL_ERROR', {
      cause: error,
      messages: {
        en: `Failed to verify daily AI waybill extraction quota (${error.code ?? 'DB_ERROR'}).`,
        km: `មិនអាចផ្ទៀងផ្ទាត់ដែនកំណត់ប្រចាំថ្ងៃសម្រាប់ការស្កេន AI បានទេ (${error.code ?? 'DB_ERROR'})។`,
      },
    });
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        allowed?: boolean;
        limit_scope?: string | null;
        usage_date?: string | null;
        user_used?: number | string | null;
        user_limit?: number | string | null;
        global_used?: number | string | null;
        global_limit?: number | string | null;
      }
    | null
    | undefined;

  if (!row || typeof row.allowed !== 'boolean') {
    throw new AppError('INTERNAL_ERROR', {
      messages: {
        en: 'Failed to verify daily AI waybill extraction quota.',
        km: 'មិនអាចផ្ទៀងផ្ទាត់ដែនកំណត់ប្រចាំថ្ងៃសម្រាប់ AI Waybill បានទេ។',
      },
    });
  }

  const status: WaybillAiDailyQuotaStatus = {
    allowed: row.allowed,
    limitScope:
      row.limit_scope === 'GLOBAL' || row.limit_scope === 'USER' ? row.limit_scope : null,
    usageDate: String(row.usage_date ?? usageDate),
    userUsed: Math.max(0, Number(row.user_used ?? 0)),
    userLimit: Math.max(0, Number(row.user_limit ?? DEFAULT_WAYBILL_AI_DAILY_USER_LIMIT)),
    globalUsed: Math.max(0, Number(row.global_used ?? 0)),
    globalLimit: Math.max(0, Number(row.global_limit ?? DEFAULT_WAYBILL_AI_DAILY_GLOBAL_LIMIT)),
  };

  return status;
}

/**
 * Releases a reserved slot if Gemini extraction failed before returning a result,
 * ensuring only successful Gemini calls remain counted against the daily budget.
 */
export async function releaseWaybillAiDailyQuota(params: {
  actorUserId: string;
  usageDate: string;
}): Promise<void> {
  try {
    const adminClient = createServerAdminSupabaseClient();
    const { error } = await adminClient.rpc('release_waybill_ai_daily_quota', {
      p_user_id: params.actorUserId,
      p_usage_date: params.usageDate,
    });
    if (error && !isMissingDailyQuotaSchemaError(error)) {
      logger.warn('waybill_ai', 'quota_release_failed', {
        userId: params.actorUserId,
        usageDate: params.usageDate,
        error: error.message,
      });
    }
  } catch (err) {
    logger.warn('waybill_ai', 'quota_release_exception', {
      userId: params.actorUserId,
      usageDate: params.usageDate,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function buildDailyQuotaExceededError(status: WaybillAiDailyQuotaStatus): AppError {
  if (status.limitScope === 'GLOBAL') {
    return new AppError('RATE_LIMITED', {
      messages: {
        en: `Daily AI waybill extraction limit reached for the store (${status.globalUsed}/${status.globalLimit} on ${status.usageDate}). An administrator can raise the cap in System Settings.`,
        km: `បានដល់ដែនកំណត់ប្រចាំថ្ងៃសម្រាប់ការស្កេន Waybill ដោយ AI របស់ហាង (${status.globalUsed}/${status.globalLimit} នៅថ្ងៃ ${status.usageDate})។ អ្នកគ្រប់គ្រងអាចបង្កើនដែនកំណត់ក្នុង System Settings។`,
      },
    });
  }

  return new AppError('RATE_LIMITED', {
    messages: {
      en: `Your daily AI waybill extraction limit has been reached (${status.userUsed}/${status.userLimit} on ${status.usageDate}). Please enter the AWB manually or ask an administrator to raise the limit.`,
      km: `អ្នកបានដល់ដែនកំណត់ប្រចាំថ្ងៃសម្រាប់ការស្កេន Waybill ដោយ AI ហើយ (${status.userUsed}/${status.userLimit} នៅថ្ងៃ ${status.usageDate})។ សូមវាយលេខ AWB ដោយដៃ ឬស្នើសុំអ្នកគ្រប់គ្រងបង្កើនដែនកំណត់។`,
    },
  });
}

/**
 * Fetches today's AI waybill extraction counters and limits for admin diagnostics & settings screens.
 * Fails gracefully if migration 0028 has not yet been applied in a staged/mock environment.
 */
export async function readWaybillAiDailyUsageSnapshot(params?: {
  actorUserId?: string;
  usageDate?: string;
}): Promise<WaybillAiDailyUsageSnapshot | null> {
  try {
    const adminClient = createServerAdminSupabaseClient();
    const usageDate = params?.usageDate ?? getWaybillAiUsageDate();
    const userScope = params?.actorUserId ? `USER:${params.actorUserId}` : null;
    const scopeKeys = userScope ? ['GLOBAL', userScope] : ['GLOBAL'];

    const [{ data: settingsRow }, { data: usageRows, error: usageErr }] = await Promise.all([
      adminClient
        .from('system_settings')
        .select('waybill_ai_daily_user_limit, waybill_ai_daily_global_limit')
        .eq('id', 1)
        .maybeSingle(),
      adminClient
        .from('waybill_ai_daily_usage')
        .select('scope_key, request_count')
        .eq('usage_date', usageDate)
        .in('scope_key', scopeKeys),
    ]);

    if (usageErr) {
      if (isMissingDailyQuotaSchemaError(usageErr)) {
        return null;
      }
      return null;
    }

    const rows = Array.isArray(usageRows) ? usageRows : [];
    const globalRow = rows.find((r) => (r as { scope_key?: unknown }).scope_key === 'GLOBAL') as
      | { request_count?: unknown }
      | undefined;
    const userRow = userScope
      ? (rows.find((r) => (r as { scope_key?: unknown }).scope_key === userScope) as
          | { request_count?: unknown }
          | undefined)
      : undefined;

    const typedSettings = settingsRow as
      | { waybill_ai_daily_user_limit?: unknown; waybill_ai_daily_global_limit?: unknown }
      | null
      | undefined;

    const userLimit = Math.max(
      0,
      Number(typedSettings?.waybill_ai_daily_user_limit ?? DEFAULT_WAYBILL_AI_DAILY_USER_LIMIT),
    );
    const globalLimit = Math.max(
      0,
      Number(typedSettings?.waybill_ai_daily_global_limit ?? DEFAULT_WAYBILL_AI_DAILY_GLOBAL_LIMIT),
    );

    return {
      usageDate,
      ...(userScope ? { userUsed: Math.max(0, Number(userRow?.request_count ?? 0)) } : {}),
      userLimit,
      globalUsed: Math.max(0, Number(globalRow?.request_count ?? 0)),
      globalLimit,
    };
  } catch {
    return null;
  }
}
