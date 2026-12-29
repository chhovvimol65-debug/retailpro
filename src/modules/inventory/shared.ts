import { z } from 'zod';
import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { toPhnomPenhDateStr } from '@/src/lib/utils/analytics';
import {
  assertNotSelfApproval,
  assertSelfApprovalThresholdAllowed,
} from '@/src/lib/utils/inventory';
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

export function mapPostgresError(
  error: { code?: string; message?: string; details?: string; hint?: string } | null | undefined,
): AppError {
  const msg = error?.message ?? '';
  if (msg.includes('STOCK_INSUFFICIENT')) {
    return new AppError('STOCK_INSUFFICIENT', { cause: error });
  }
  if (msg.includes('AUTH_FORBIDDEN')) {
    return new AppError('AUTH_FORBIDDEN', { cause: error });
  }
  if (msg.includes('SELF_APPROVAL_THRESHOLD_EXCEEDED')) {
    return new AppError('SELF_APPROVAL_THRESHOLD_EXCEEDED', { cause: error });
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
  if (msg.includes('CONFIG_MISSING')) {
    return new AppError('CONFIG_MISSING', { cause: error });
  }
  if (msg.includes('CONFLICT_DUPLICATE') || error?.code === '23505') {
    return new AppError('CONFLICT_DUPLICATE', { cause: error });
  }
  if (error?.code === '23503') {
    const tableMatch = msg.match(/on table "([^"]+)"/i);
    const constraintMatch = msg.match(/constraint "([^"]+)"/i);
    const detailText = typeof error?.details === 'string' ? error.details : '';
    const refTableMatch = detailText.match(/is not present in table "([^"]+)"/i);
    const keyColMatch = detailText.match(/Key \(([^)]+)\)=/i);

    if (msg.toLowerCase().includes('insert or update on table')) {
      logger.error('db', 'foreign_key_reference_missing', {
        code: error.code,
        table: tableMatch?.[1] ?? null,
        column: keyColMatch?.[1] ?? null,
        referencedTable: refTableMatch?.[1] ?? null,
        constraint: constraintMatch?.[1] ?? null,
        message: msg,
      });

      const diagParts = [
        tableMatch?.[1] ? `table: ${tableMatch[1]}` : null,
        keyColMatch?.[1] ? `field: ${keyColMatch[1]}` : null,
        refTableMatch?.[1] ? `missing_in: ${refTableMatch[1]}` : null,
        constraintMatch?.[1] ? `constraint: ${constraintMatch[1]}` : null,
      ].filter(Boolean);
      const diagSuffix = diagParts.length > 0 ? ` [${diagParts.join(', ')}]` : '';

      const isPosLocationBug =
        constraintMatch?.[1] === 'inventory_balances_location_id_fkey' ||
        constraintMatch?.[1] === 'sale_items_location_id_fkey' ||
        constraintMatch?.[1] === 'stock_movements_location_id_fkey';

      if (isPosLocationBug) {
        return new AppError('VALIDATION_FAILED', {
          cause: error,
          messages: {
            en: `Referenced warehouse location was not found${diagSuffix}. If this occurred during POS checkout, please run SQL migration 0015_fix_pos_checkout_location_lookup.sql in Supabase SQL Editor.`,
            km: `រកមិនឃើញទីតាំងឃ្លាំងយោងទេ${diagSuffix}។ ប្រសិនបើបញ្ហានេះកើតឡើងពេលបង្កើតការលក់ POS សូមដំណើរការ SQL Migration 0015_fix_pos_checkout_location_lookup.sql ក្នុង Supabase SQL Editor ជាមុនសិន។`,
          },
        });
      }

      return new AppError('VALIDATION_FAILED', {
        cause: error,
        messages: {
          en: `Referenced record was not found or is invalid${diagSuffix}. Please refresh and try again.`,
          km: `រកមិនឃើញទិន្នន័យយោងដែលបានជ្រើសរើស ឬទិន្នន័យមិនត្រឹមត្រូវទេ${diagSuffix}។ សូម Refresh ហើយព្យាយាមម្តងទៀត។`,
        },
      });
    }
    return new AppError('REFERENCED_RECORD_PROTECTED', { cause: error });
  }
  if (error?.code === 'PGRST203') {
    return new AppError('CONFIG_MISSING', {
      cause: error,
      messages: {
        en: 'Database RPC overload conflict detected. Please run SQL migration 0015_fix_pos_checkout_location_lookup.sql in Supabase SQL Editor.',
        km: 'រកឃើញការត្រួតគ្នានៃ Function ក្នុងមូលដ្ឋានទិន្នន័យ។ សូមដំណើរការ SQL Migration 0015_fix_pos_checkout_location_lookup.sql ក្នុង Supabase SQL Editor។',
      },
    });
  }
  if (error?.code === '23514') {
    const isSelfApprovalConstraint =
      msg.includes('no_self_approve') ||
      msg.includes('approved_by') ||
      msg.includes('stock_count_sessions_check') ||
      msg.includes('stock_adjustments_check') ||
      msg.includes('repair_requests_check') ||
      msg.includes('lost_stock_recoveries_check');
    if (isSelfApprovalConstraint) {
      return new AppError('SELF_APPROVAL_FORBIDDEN', {
        cause: error,
        messages: {
          en: 'Database self-approval constraint blocked this action. Please run SQL migration 0014_admin_approval_bypass.sql in Supabase SQL Editor.',
          km: 'លក្ខខណ្ឌការពារការអនុម័តដោយខ្លួនឯងនៅក្នុងមូលដ្ឋានទិន្នន័យបានរារាំងសកម្មភាពនេះ។ សូមដំណើរការ SQL Migration 0014_admin_approval_bypass.sql ក្នុង Supabase SQL Editor ជាមុនសិន។',
        },
      });
    }
  }
  logger.error('db', 'unmapped_postgres_error', {
    code: error?.code ?? null,
    message: msg,
  });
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

export async function assertFinancialPeriodOpen(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  targetDate?: string | Date | null,
): Promise<void> {
  const dateStr =
    typeof targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetDate.trim())
      ? targetDate.trim()
      : toPhnomPenhDateStr(targetDate ?? new Date());

  const queryRes = await adminClient
    .from('financial_periods')
    .select('id, period_code, start_date, end_date, status')
    .eq('status', 'CLOSED');

  if (queryRes.error) {
    if (queryRes.error.code === '42P01' || queryRes.error.code === 'PGRST205') {
      return;
    }
    throw mapPostgresError(queryRes.error);
  }

  const rows = Array.isArray(queryRes.data)
    ? queryRes.data
    : queryRes.data
      ? [queryRes.data]
      : [];
  const closedPeriod = rows.find((rawRow) => {
    if (!rawRow || typeof rawRow !== 'object') return false;
    const row = rawRow as { status?: unknown; start_date?: unknown; end_date?: unknown };
    if (row.status !== 'CLOSED') return false;
    const startOk = typeof row.start_date !== 'string' || row.start_date <= dateStr;
    const endOk = typeof row.end_date !== 'string' || row.end_date >= dateStr;
    return startOk && endOk;
  }) as { period_code?: string; start_date?: string; end_date?: string } | undefined;

  if (closedPeriod) {
    throw new AppError('FINANCIAL_PERIOD_CLOSED', {
      messages: {
        en: `Financial period ${closedPeriod.period_code ?? dateStr} (${closedPeriod.start_date ?? ''} to ${closedPeriod.end_date ?? ''}) is closed and locked against new operational postings.`,
        km: `គ្រាគណនេយ្យ ${closedPeriod.period_code ?? dateStr} (${closedPeriod.start_date ?? ''} ដល់ ${closedPeriod.end_date ?? ''}) ត្រូវបានបិទ និងចាក់សោមិនឱ្យកត់ត្រាប្រតិបត្តិការថ្មីឡើយ។`,
      },
    });
  }
}

const STORE_SETTINGS_CACHE_TTL_MS = 15_000;
let cachedStoreSettings: {
  warehouseId: string;
  fxRateUsdToKhr: number;
  selfApprovalThresholdUsd: number | null;
  autoTransitOnWaybillAttach: boolean;
  waybillAiMinConfidence: number;
  waybillAiDailyUserLimit: number;
  waybillAiDailyGlobalLimit: number;
  courierVarianceWriteoffAccountCode: string | null;
  courierStaleVarianceDays: number;
  payoutBatchMaxRows: number;
  payoutAutoSettleWithinTolerance: boolean;
  codDeliveredUnpaidOverdueDays: number;
  codInTransitOverdueDays: number;
  codRequireWaybillBeforeDispatch: boolean;
  codNoWaybillOverdueHours: number;
  courierPayoutReconciliationEnabled: boolean;
  waybillAutoLinkProviderCodes: string[];
  expiresAtMs: number;
} | null = null;
let inflightStoreSettingsLoad: Promise<{
  warehouseId: string;
  fxRateUsdToKhr: number;
  selfApprovalThresholdUsd: number | null;
  autoTransitOnWaybillAttach: boolean;
  waybillAiMinConfidence: number;
  waybillAiDailyUserLimit: number;
  waybillAiDailyGlobalLimit: number;
  courierVarianceWriteoffAccountCode: string | null;
  courierStaleVarianceDays: number;
  payoutBatchMaxRows: number;
  payoutAutoSettleWithinTolerance: boolean;
  codDeliveredUnpaidOverdueDays: number;
  codInTransitOverdueDays: number;
  codRequireWaybillBeforeDispatch: boolean;
  codNoWaybillOverdueHours: number;
  courierPayoutReconciliationEnabled: boolean;
  waybillAutoLinkProviderCodes: string[];
}> | null = null;

export function invalidateStoreSettingsCache(): void {
  cachedStoreSettings = null;
}

export async function getActiveStoreSettings(): Promise<{
  warehouseId: string;
  fxRateUsdToKhr: number;
  selfApprovalThresholdUsd: number | null;
  autoTransitOnWaybillAttach: boolean;
  waybillAiMinConfidence: number;
  waybillAiDailyUserLimit: number;
  waybillAiDailyGlobalLimit: number;
  courierVarianceWriteoffAccountCode: string | null;
  courierStaleVarianceDays: number;
  payoutBatchMaxRows: number;
  payoutAutoSettleWithinTolerance: boolean;
  codDeliveredUnpaidOverdueDays: number;
  codInTransitOverdueDays: number;
  codRequireWaybillBeforeDispatch: boolean;
  codNoWaybillOverdueHours: number;
  courierPayoutReconciliationEnabled: boolean;
  waybillAutoLinkProviderCodes: string[];
}> {
  const cacheEnabled = process.env.VITEST !== 'true';
  const now = Date.now();
  if (cacheEnabled && cachedStoreSettings && cachedStoreSettings.expiresAtMs > now) {
    return {
      warehouseId: cachedStoreSettings.warehouseId,
      fxRateUsdToKhr: cachedStoreSettings.fxRateUsdToKhr,
      selfApprovalThresholdUsd: cachedStoreSettings.selfApprovalThresholdUsd,
      autoTransitOnWaybillAttach: cachedStoreSettings.autoTransitOnWaybillAttach,
      waybillAiMinConfidence: cachedStoreSettings.waybillAiMinConfidence,
      waybillAiDailyUserLimit: cachedStoreSettings.waybillAiDailyUserLimit,
      waybillAiDailyGlobalLimit: cachedStoreSettings.waybillAiDailyGlobalLimit,
      courierVarianceWriteoffAccountCode: cachedStoreSettings.courierVarianceWriteoffAccountCode,
      courierStaleVarianceDays: cachedStoreSettings.courierStaleVarianceDays,
      payoutBatchMaxRows: cachedStoreSettings.payoutBatchMaxRows,
      payoutAutoSettleWithinTolerance: cachedStoreSettings.payoutAutoSettleWithinTolerance,
      codDeliveredUnpaidOverdueDays: cachedStoreSettings.codDeliveredUnpaidOverdueDays,
      codInTransitOverdueDays: cachedStoreSettings.codInTransitOverdueDays,
      codRequireWaybillBeforeDispatch: cachedStoreSettings.codRequireWaybillBeforeDispatch,
      codNoWaybillOverdueHours: cachedStoreSettings.codNoWaybillOverdueHours,
      courierPayoutReconciliationEnabled: cachedStoreSettings.courierPayoutReconciliationEnabled,
      waybillAutoLinkProviderCodes: [...cachedStoreSettings.waybillAutoLinkProviderCodes],
    };
  }

  if (cacheEnabled && inflightStoreSettingsLoad) {
    return inflightStoreSettingsLoad;
  }

  const loader = (async () => {
    const adminClient = createServerAdminSupabaseClient();
    const [{ data: wh, error: whErr }, settingsRes] = await Promise.all([
      adminClient.from('warehouses').select('id').eq('code', 'WH-MAIN').single(),
      adminClient
        .from('system_settings')
        .select('*')
        .eq('id', 1)
        .maybeSingle(),
    ]);

    if (whErr || !wh) {
      throw new AppError('CONFIG_MISSING', {
        message: 'WH-MAIN warehouse is not configured.',
      });
    }

    const settings = settingsRes.data;
    const typedSettings = settings as {
      self_approval_threshold_usd?: number | string | null;
      auto_transit_on_waybill_attach?: boolean | null;
      waybill_ai_min_confidence?: number | string | null;
      waybill_ai_daily_user_limit?: number | string | null;
      waybill_ai_daily_global_limit?: number | string | null;
      courier_variance_writeoff_account_code?: string | null;
      courier_stale_variance_days?: number | string | null;
      payout_batch_max_rows?: number | string | null;
      payout_auto_settle_within_tolerance?: boolean | null;
      cod_delivered_unpaid_overdue_days?: number | string | null;
      cod_in_transit_overdue_days?: number | string | null;
      cod_require_waybill_before_dispatch?: boolean | null;
      cod_no_waybill_overdue_hours?: number | string | null;
      courier_payout_reconciliation_enabled?: boolean | null;
      waybill_auto_link_provider_codes?: unknown;
    } | null;

    const rawThreshold = typedSettings?.self_approval_threshold_usd;
    const rawAutoTransit = typedSettings?.auto_transit_on_waybill_attach;
    const rawMinConf = typedSettings?.waybill_ai_min_confidence;
    const parsedMinConf =
      rawMinConf !== null && rawMinConf !== undefined && rawMinConf !== ''
        ? Number(rawMinConf)
        : 0.7;
    const rawUserDaily = typedSettings?.waybill_ai_daily_user_limit;
    const parsedUserDaily =
      rawUserDaily !== null && rawUserDaily !== undefined && rawUserDaily !== ''
        ? Math.floor(Number(rawUserDaily))
        : 200;
    const rawGlobalDaily = typedSettings?.waybill_ai_daily_global_limit;
    const parsedGlobalDaily =
      rawGlobalDaily !== null && rawGlobalDaily !== undefined && rawGlobalDaily !== ''
        ? Math.floor(Number(rawGlobalDaily))
        : 1000;
    const rawWriteoffCode = typedSettings?.courier_variance_writeoff_account_code;
    const resolvedWriteoffCode =
      rawWriteoffCode === undefined
        ? '6030'
        : rawWriteoffCode && rawWriteoffCode.trim().length > 0
          ? rawWriteoffCode.trim()
          : null;
    const rawStaleVarianceDays = typedSettings?.courier_stale_variance_days;
    const parsedStaleVarianceDays =
      rawStaleVarianceDays !== null &&
      rawStaleVarianceDays !== undefined &&
      rawStaleVarianceDays !== ''
        ? Math.trunc(Number(rawStaleVarianceDays))
        : 14;
    const rawBatchMaxRows = typedSettings?.payout_batch_max_rows;
    const parsedBatchMaxRows =
      rawBatchMaxRows !== null &&
      rawBatchMaxRows !== undefined &&
      rawBatchMaxRows !== ''
        ? Math.trunc(Number(rawBatchMaxRows))
        : 500;
    const rawAutoSettleWithinTolerance = typedSettings?.payout_auto_settle_within_tolerance;
    const rawDeliveredUnpaidDays = typedSettings?.cod_delivered_unpaid_overdue_days;
    const parsedDeliveredUnpaidDays =
      rawDeliveredUnpaidDays !== null &&
      rawDeliveredUnpaidDays !== undefined &&
      rawDeliveredUnpaidDays !== ''
        ? Math.trunc(Number(rawDeliveredUnpaidDays))
        : 7;
    const rawInTransitDays = typedSettings?.cod_in_transit_overdue_days;
    const parsedInTransitDays =
      rawInTransitDays !== null &&
      rawInTransitDays !== undefined &&
      rawInTransitDays !== ''
        ? Math.trunc(Number(rawInTransitDays))
        : 7;
    const rawRequireWaybill = typedSettings?.cod_require_waybill_before_dispatch;
    const rawNoWaybillOverdueHours = typedSettings?.cod_no_waybill_overdue_hours;
    const parsedNoWaybillOverdueHours =
      rawNoWaybillOverdueHours !== null &&
      rawNoWaybillOverdueHours !== undefined &&
      rawNoWaybillOverdueHours !== ''
        ? Math.trunc(Number(rawNoWaybillOverdueHours))
        : 24;
    const rawPayoutReconEnabled = typedSettings?.courier_payout_reconciliation_enabled;
    const rawAutoLinkCodes = typedSettings?.waybill_auto_link_provider_codes;
    const normalizedAutoLinkCodes = Array.isArray(rawAutoLinkCodes)
      ? Array.from(
          new Set(
            rawAutoLinkCodes
              .map((c) => String(c ?? '').trim().toUpperCase())
              .filter((c) => c.length > 0),
          ),
        )
      : ['JTE'];

    const resolved = {
      warehouseId: wh.id,
      fxRateUsdToKhr: Number(settings?.exchange_rate_usd_to_khr ?? 4100),
      selfApprovalThresholdUsd:
        rawThreshold !== null && rawThreshold !== undefined && rawThreshold !== ''
          ? Number(rawThreshold)
          : null,
      autoTransitOnWaybillAttach:
        typeof rawAutoTransit === 'boolean' ? rawAutoTransit : true,
      waybillAiMinConfidence:
        Number.isFinite(parsedMinConf) && parsedMinConf >= 0 && parsedMinConf <= 1
          ? parsedMinConf
          : 0.7,
      waybillAiDailyUserLimit:
        Number.isFinite(parsedUserDaily) && parsedUserDaily >= 0 ? parsedUserDaily : 200,
      waybillAiDailyGlobalLimit:
        Number.isFinite(parsedGlobalDaily) && parsedGlobalDaily >= 0 ? parsedGlobalDaily : 1000,
      courierVarianceWriteoffAccountCode: resolvedWriteoffCode,
      courierStaleVarianceDays:
        Number.isFinite(parsedStaleVarianceDays) &&
        parsedStaleVarianceDays >= 1 &&
        parsedStaleVarianceDays <= 365
          ? parsedStaleVarianceDays
          : 14,
      payoutBatchMaxRows:
        Number.isFinite(parsedBatchMaxRows) &&
        parsedBatchMaxRows >= 1 &&
        parsedBatchMaxRows <= 5000
          ? parsedBatchMaxRows
          : 500,
      payoutAutoSettleWithinTolerance:
        typeof rawAutoSettleWithinTolerance === 'boolean'
          ? rawAutoSettleWithinTolerance
          : false,
      codDeliveredUnpaidOverdueDays:
        Number.isFinite(parsedDeliveredUnpaidDays) &&
        parsedDeliveredUnpaidDays >= 1 &&
        parsedDeliveredUnpaidDays <= 365
          ? parsedDeliveredUnpaidDays
          : 7,
      codInTransitOverdueDays:
        Number.isFinite(parsedInTransitDays) &&
        parsedInTransitDays >= 1 &&
        parsedInTransitDays <= 365
          ? parsedInTransitDays
          : 7,
      codRequireWaybillBeforeDispatch:
        typeof rawRequireWaybill === 'boolean' ? rawRequireWaybill : true,
      codNoWaybillOverdueHours:
        Number.isFinite(parsedNoWaybillOverdueHours) &&
        parsedNoWaybillOverdueHours >= 1 &&
        parsedNoWaybillOverdueHours <= 720
          ? parsedNoWaybillOverdueHours
          : 24,
      courierPayoutReconciliationEnabled:
        typeof rawPayoutReconEnabled === 'boolean' ? rawPayoutReconEnabled : false,
      waybillAutoLinkProviderCodes: normalizedAutoLinkCodes,
    };

    if (cacheEnabled) {
      cachedStoreSettings = {
        ...resolved,
        expiresAtMs: Date.now() + STORE_SETTINGS_CACHE_TTL_MS,
      };
    }

    return resolved;
  })().finally(() => {
    inflightStoreSettingsLoad = null;
  });

  if (cacheEnabled) {
    inflightStoreSettingsLoad = loader;
  }

  return loader;
}

export async function approveStockAdjustmentById(params: {
  adjustmentId: string;
  approverUserId: string;
  approverRoleKey?: string;
  via?: string;
  onAdminSelfApproval?: () => void;
}): Promise<{ adjustmentNumber: string }> {
  await assertNoActiveModeALock();

  const adminClient = createServerAdminSupabaseClient();
  await assertFinancialPeriodOpen(adminClient);
  const { warehouseId, selfApprovalThresholdUsd } = await getActiveStoreSettings();

  const { data: adj, error: findErr } = await adminClient
    .from('stock_adjustments')
    .select('*, stock_adjustment_items(*)')
    .eq('id', params.adjustmentId)
    .single();

  if (findErr || !adj) throw new AppError('NOT_FOUND');

  if (adj.posted_at || adj.status === 'APPROVED') {
    throw new AppError('CONFLICT_DUPLICATE', {
      messages: {
        en: 'This stock adjustment has already been approved and posted.',
        km: 'ការកែតម្រូវស្តុកនេះត្រូវបានអនុម័ត និងកត់ត្រារួចហើយ។',
      },
    });
  }

  // Strict separation of duties for non-admin roles; active admin can self-approve up to configured threshold
  assertNotSelfApproval(adj.requested_by, params.approverUserId, {
    approverRoleKey: params.approverRoleKey,
  });
  if (adj.requested_by === params.approverUserId && params.approverRoleKey === 'admin') {
    params.onAdminSelfApproval?.();
  }
  assertSelfApprovalThresholdAllowed({
    requesterId: adj.requested_by,
    approverId: params.approverUserId,
    approverRoleKey: params.approverRoleKey,
    amountUsd: Math.max(Number(adj.total_shortage_usd ?? 0), Number(adj.total_surplus_usd ?? 0)),
    thresholdUsd: selfApprovalThresholdUsd,
  });

  const items = (adj.stock_adjustment_items ?? []) as Array<{
    variant_id: string;
    location_id: string;
    stock_condition: 'AVAILABLE' | 'DAMAGED' | 'LOST';
    quantity_delta_pcs: number;
    unit_cost_usd_snapshot: number;
    reason_id: string | null;
    reason_snapshot: Record<string, unknown> | null;
  }>;

  for (const item of items) {
    const movementType =
      adj.adjustment_kind === 'OPENING_STOCK'
        ? 'OPENING_STOCK'
        : item.quantity_delta_pcs > 0
          ? 'ADJUSTMENT_IN'
          : 'ADJUSTMENT_OUT';

    const { error: movErr } = await adminClient.rpc('apply_stock_movement', {
      p_variant_id: item.variant_id,
      p_warehouse_id: warehouseId,
      p_location_id: item.location_id,
      p_stock_condition: item.stock_condition,
      p_movement_type: movementType,
      p_quantity_delta_pcs: item.quantity_delta_pcs,
      p_unit_cost_usd_snapshot: Number(item.unit_cost_usd_snapshot),
      p_fx_rate_snapshot: Number(adj.fx_rate_snapshot),
      p_reference_type: 'STOCK_ADJUSTMENT',
      p_reference_id: adj.id,
      p_reference_number: adj.adjustment_number,
      p_reason_id: item.reason_id,
      p_reason_snapshot: item.reason_snapshot ?? adj.reason_snapshot,
      p_notes: adj.notes,
      p_actor_user_id: params.approverUserId,
    });
    if (movErr) throw mapPostgresError(movErr);
  }

  const nowIso = new Date().toISOString();
  const { error: updErr } = await adminClient
    .from('stock_adjustments')
    .update({
      status: 'APPROVED',
      approved_by: params.approverUserId,
      approved_at: nowIso,
      posted_at: nowIso,
    })
    .eq('id', adj.id);
  if (updErr) throw mapPostgresError(updErr);

  await writePhase3Audit({
    actorUserId: params.approverUserId,
    action: 'STOCK_ADJUSTMENT',
    module: 'stock_adjustments',
    recordId: adj.id,
    afterValue: {
      adjustmentNumber: adj.adjustment_number,
      status: 'APPROVED',
      totalShortageUsd: adj.total_shortage_usd,
      totalSurplusUsd: adj.total_surplus_usd,
      ...(params.via ? { via: params.via } : {}),
    },
  });

  return { adjustmentNumber: String(adj.adjustment_number) };
}
