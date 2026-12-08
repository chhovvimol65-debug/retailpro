import { z } from 'zod';
import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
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

const STORE_SETTINGS_CACHE_TTL_MS = 15_000;
let cachedStoreSettings: {
  warehouseId: string;
  fxRateUsdToKhr: number;
  selfApprovalThresholdUsd: number | null;
  autoTransitOnWaybillAttach: boolean;
  waybillAiMinConfidence: number;
  expiresAtMs: number;
} | null = null;
let inflightStoreSettingsLoad: Promise<{
  warehouseId: string;
  fxRateUsdToKhr: number;
  selfApprovalThresholdUsd: number | null;
  autoTransitOnWaybillAttach: boolean;
  waybillAiMinConfidence: number;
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
    };
  }

  if (cacheEnabled && inflightStoreSettingsLoad) {
    return inflightStoreSettingsLoad;
  }

  const loader = (async () => {
    const adminClient = createServerAdminSupabaseClient();
    const [{ data: wh, error: whErr }, { data: settings }] = await Promise.all([
      adminClient.from('warehouses').select('id').eq('code', 'WH-MAIN').single(),
      adminClient
        .from('system_settings')
        .select(
          'exchange_rate_usd_to_khr, self_approval_threshold_usd, auto_transit_on_waybill_attach, waybill_ai_min_confidence',
        )
        .eq('id', 1)
        .maybeSingle(),
    ]);

    if (whErr || !wh) {
      throw new AppError('CONFIG_MISSING', {
        message: 'WH-MAIN warehouse is not configured.',
      });
    }

    const rawThreshold = (settings as { self_approval_threshold_usd?: number | string | null } | null)
      ?.self_approval_threshold_usd;
    const rawAutoTransit = (settings as { auto_transit_on_waybill_attach?: boolean | null } | null)
      ?.auto_transit_on_waybill_attach;
    const rawMinConf = (settings as { waybill_ai_min_confidence?: number | string | null } | null)
      ?.waybill_ai_min_confidence;
    const parsedMinConf =
      rawMinConf !== null && rawMinConf !== undefined && rawMinConf !== ''
        ? Number(rawMinConf)
        : 0.7;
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
