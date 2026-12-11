import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { round2, round4 } from '@/src/lib/utils/purchasing';
import { writePhase3Audit } from '@/src/modules/inventory/shared';
import type { AuditAction } from '@/src/services/audit-service';
import type { CurrencyCode } from '@/src/types/domain';

export async function writePurchasingAudit(params: {
  actorUserId: string;
  actorEmail: string;
  action: string;
  module: string;
  recordId: string;
  beforeValue?: unknown;
  afterValue?: unknown;
}): Promise<void> {
  const actionMap: Record<string, AuditAction> = {
    SUPPLIER_CREATED: 'CREATE',
    SUPPLIER_UPDATED: 'UPDATE',
    PURCHASE_BUDGET_CREATED: 'CREATE',
    PURCHASE_BUDGET_UPDATED: 'UPDATE',
    COST_VARIANCE_RULE_CREATED: 'SETTINGS_CHANGE',
    PURCHASE_ORDER_CREATED: 'PURCHASE',
    PURCHASE_ORDER_DRAFT_UPDATED: 'UPDATE',
    PURCHASE_ORDER_NONFINANCIAL_UPDATED: 'UPDATE',
    PURCHASE_ORDER_SUBMITTED: 'PURCHASE',
    PURCHASE_ORDER_APPROVED: 'PURCHASE',
    PURCHASE_ORDER_REJECTED: 'PURCHASE',
    PURCHASE_ORDER_CLOSED_EARLY: 'PURCHASE',
    PURCHASE_ORDER_CANCELLED: 'PURCHASE',
    PO_REVISION_REQUESTED: 'UPDATE',
    PO_REVISION_APPROVED: 'PURCHASE',
    PURCHASE_SHIPMENT_CREATED: 'PURCHASE',
    SHIPPING_PAYMENT_RECORDED: 'PAYMENT',
    ADDITIONAL_CHARGE_CREATED: 'PURCHASE',
    PURCHASE_RECEIPT_VARIANCE_HOLD: 'PURCHASE',
    PURCHASE_RECEIPT_CONFIRMED: 'PURCHASE',
    PURCHASE_RECEIPT_VARIANCE_APPROVED: 'PURCHASE',
    POST_COST_ADJUSTMENT_REQUESTED: 'STOCK_ADJUSTMENT',
    POST_COST_ADJUSTMENT_APPROVED: 'STOCK_ADJUSTMENT',
    PURCHASE_RETURN_CREATED: 'PURCHASE',
  };
  await writePhase3Audit({
    actorUserId: params.actorUserId,
    action: actionMap[params.action] ?? 'PURCHASE',
    module: params.module,
    recordId: params.recordId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    metadata: { event: params.action, actorEmail: params.actorEmail },
  });
}

export async function allocateDocumentNumber(
  documentType: 'PURCHASE_ORDER' | 'PURCHASE_RETURN' | 'SUPPLIER_PAYMENT',
  prefixFallback: string,
): Promise<string> {
  const adminClient = createServerAdminSupabaseClient();
  const year = new Date().getUTCFullYear();
  const { data, error } = await adminClient.rpc('generate_next_document_number', {
    p_document_type: documentType,
    p_year: year,
  });
  if (!error && typeof data === 'string' && data.length > 0) {
    return data;
  }
  return `${prefixFallback}-${year}-${Date.now().toString().slice(-6)}`;
}

export function toUsdAndKhr(
  amount: number,
  currencyCode: CurrencyCode,
  fxRate: number,
): { usd: number; khr: number } {
  if (currencyCode === 'KHR') {
    return {
      usd: round4(amount / fxRate),
      khr: round2(amount),
    };
  }
  return {
    usd: round4(amount),
    khr: round2(amount * fxRate),
  };
}
