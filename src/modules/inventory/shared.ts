import { z } from 'zod';
import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { parseWithAppError } from '@/src/lib/validation/schemas';
import { buildImmutableAuditRecord } from '@/src/services/audit-service';

const uuidParamSchema = z.string().uuid();

export function requireUuid(value: string | undefined): string {
  return parseWithAppError(uuidParamSchema, value);
}

export async function writePhase3Audit(
  params: Parameters<typeof buildImmutableAuditRecord>[0],
): Promise<void> {
  const adminClient = createServerAdminSupabaseClient();
  const record = buildImmutableAuditRecord(params);
  const { error } = await adminClient.from('audit_logs').insert(record);
  if (error) {
    logger.error('audit', 'phase3_insert_failed', {
      module: params.module,
      action: params.action,
    });
  }
}

export function mapPostgresError(error: { code?: string; message?: string } | null | undefined): AppError {
  const msg = error?.message ?? '';
  if (msg.includes('STOCK_INSUFFICIENT')) {
    return new AppError('STOCK_INSUFFICIENT', { cause: error });
  }
  if (msg.includes('SELF_APPROVAL_FORBIDDEN')) {
    return new AppError('SELF_APPROVAL_FORBIDDEN', { cause: error });
  }
  if (msg.includes('COUNT_SESSION_LOCKED')) {
    return new AppError('COUNT_SESSION_LOCKED', { cause: error });
  }
  if (msg.includes('BUDGET_EXCEEDED')) {
    return new AppError('BUDGET_EXCEEDED', { cause: error });
  }
  if (msg.includes('OVER_RECEIVING_FORBIDDEN')) {
    return new AppError('OVER_RECEIVING_FORBIDDEN', { cause: error });
  }
  if (msg.includes('OVER_RETURN_FORBIDDEN')) {
    return new AppError('OVER_RETURN_FORBIDDEN', { cause: error });
  }
  if (msg.includes('CREDIT_LIMIT_EXCEEDED')) {
    return new AppError('CREDIT_LIMIT_EXCEEDED', { cause: error });
  }
  if (msg.includes('WALK_IN_CREDIT_FORBIDDEN')) {
    return new AppError('WALK_IN_CREDIT_FORBIDDEN', { cause: error });
  }
  if (msg.includes('DISCOUNT_LIMIT_EXCEEDED')) {
    return new AppError('DISCOUNT_LIMIT_EXCEEDED', { cause: error });
  }
  if (msg.includes('CASH_SESSION_ALREADY_OPEN')) {
    return new AppError('CASH_SESSION_ALREADY_OPEN', { cause: error });
  }
  if (msg.includes('CASH_SESSION_CLOSED')) {
    return new AppError('CASH_SESSION_CLOSED', { cause: error });
  }
  if (msg.includes('SALE_ALREADY_VOIDED')) {
    return new AppError('SALE_ALREADY_VOIDED', { cause: error });
  }
  if (msg.includes('OVERPAYMENT_FORBIDDEN')) {
    return new AppError('OVERPAYMENT_FORBIDDEN', { cause: error });
  }
  if (msg.includes('PAYMENT_REVERSED')) {
    return new AppError('PAYMENT_REVERSED', { cause: error });
  }
  if (msg.includes('UNBALANCED_JOURNAL_ENTRY')) {
    return new AppError('UNBALANCED_JOURNAL_ENTRY', { cause: error });
  }
  if (msg.includes('FINANCIAL_PERIOD_CLOSED')) {
    return new AppError('FINANCIAL_PERIOD_CLOSED', { cause: error });
  }
  if (msg.includes('DUPLICATE_LEDGER_POSTING')) {
    return new AppError('DUPLICATE_LEDGER_POSTING', { cause: error });
  }
  if (msg.includes('NOT_FOUND')) {
    return new AppError('NOT_FOUND', { cause: error });
  }
  if (msg.includes('VALIDATION_FAILED')) {
    return new AppError('VALIDATION_FAILED', { cause: error });
  }
  if (msg.includes('CONFLICT_DUPLICATE') || error?.code === '23505') {
    return new AppError('CONFLICT_DUPLICATE', { cause: error });
  }
  if (error?.code === '23503') {
    return new AppError('REFERENCED_RECORD_PROTECTED', { cause: error });
  }
  return new AppError('INTERNAL_ERROR', { cause: error });
}

export async function assertNoActiveModeALock(): Promise<void> {
  const adminClient = createServerAdminSupabaseClient();
  const { count, error } = await adminClient
    .from('stock_count_sessions')
    .select('id', { count: 'exact', head: true })
    .eq('concurrency_mode', 'BLOCK_OPERATIONS')
    .in('status', ['COUNTING', 'RECOUNT_REQUIRED', 'PENDING_APPROVAL']);

  if (error) {
    throw mapPostgresError(error);
  }
  if ((count ?? 0) > 0) {
    throw new AppError('COUNT_SESSION_LOCKED');
  }
}

export async function getActiveStoreSettings(): Promise<{
  warehouseId: string;
  fxRateUsdToKhr: number;
}> {
  const adminClient = createServerAdminSupabaseClient();
  const [{ data: wh, error: whErr }, { data: settings }] = await Promise.all([
    adminClient.from('warehouses').select('id').eq('code', 'WH-MAIN').single(),
    adminClient.from('system_settings').select('exchange_rate_usd_to_khr').eq('id', 1).maybeSingle(),
  ]);

  if (whErr || !wh) {
    throw new AppError('CONFIG_MISSING', {
      message: 'WH-MAIN warehouse is not configured.',
    });
  }

  return {
    warehouseId: wh.id,
    fxRateUsdToKhr: Number(settings?.exchange_rate_usd_to_khr ?? 4100),
  };
}
