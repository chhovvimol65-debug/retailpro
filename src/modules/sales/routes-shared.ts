import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { mapPostgresError, writePhase3Audit } from '@/src/modules/inventory/shared';
import type { AuditAction } from '@/src/services/audit-service';

export const PUBLIC_SALE_ITEM_COLUMNS =
  'id, sale_id, variant_id, location_id, sku_snapshot, product_name_en_snapshot, product_name_km_snapshot, quantity_pcs, returned_qty_pcs, price_type, unit_price_usd_snapshot, unit_price_khr_snapshot, line_total_usd, line_total_khr, created_at';

export const PUBLIC_SALES_RETURN_ITEM_COLUMNS =
  'id, sales_return_id, sale_item_id, variant_id, location_id, stock_condition, quantity_pcs, unit_price_usd_snapshot, refund_usd, debt_reduction_usd, created_at';

export function mapSalesAuditAction(event: string): AuditAction {
  if (event === 'CREDIT_LIMIT_CHANGE') return 'CREDIT_LIMIT_CHANGE';
  if (event === 'DISCOUNT_CHANGE') return 'DISCOUNT_CHANGE';
  if (event === 'SETTINGS_CHANGE') return 'SETTINGS_CHANGE';
  if (event === 'PAYMENT') return 'PAYMENT';
  if (event.startsWith('SALE')) return 'SALE';
  if (event.includes('UPDATE') || event.includes('CONFIRM')) return 'UPDATE';
  return 'CREATE';
}

export async function writeSalesAudit(params: {
  actorUserId: string;
  actorEmail: string;
  event: string;
  module: string;
  recordId: string;
  beforeValue?: unknown;
  afterValue?: unknown;
}): Promise<void> {
  await writePhase3Audit({
    actorUserId: params.actorUserId,
    action: mapSalesAuditAction(params.event),
    module: params.module,
    recordId: params.recordId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    metadata: { event: params.event, actorEmail: params.actorEmail },
  });
}

export function sanitizePostgrestSearchTerm(raw: string): string {
  return raw
    .trim()
    .replace(/[,()*\\]/g, ' ')
    .replace(/[%_]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim();
}

export function canViewSaleCostSnapshot(effectivePermissions: string[]): boolean {
  return (
    effectivePermissions.includes('reports.view') ||
    effectivePermissions.includes('purchases.view')
  );
}

export function stripCostSnapshotFromSale<T extends Record<string, unknown>>(
  sale: T,
  canViewCost: boolean,
): T {
  if (canViewCost || !sale) return sale;
  const clone: Record<string, unknown> = { ...sale };
  if (Array.isArray(clone.sale_items)) {
    clone.sale_items = clone.sale_items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const { cost_wac_usd_snapshot: _hidden, ...rest } = item as Record<string, unknown>;
      return rest;
    });
  }
  if (Array.isArray(clone.sales_return_items)) {
    clone.sales_return_items = clone.sales_return_items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const { original_cost_wac_usd_snapshot: _hidden, ...rest } = item as Record<string, unknown>;
      return rest;
    });
  }
  return clone as T;
}

export async function nextDocNumber(
  docType: 'SALES_INVOICE' | 'SALES_RETURN' | 'CUSTOMER_PAYMENT',
): Promise<string> {
  const adminClient = createServerAdminSupabaseClient();
  const { data, error } = await adminClient.rpc('generate_next_document_number', {
    p_document_type: docType,
    p_year: new Date().getUTCFullYear(),
  });
  if (error || !data) {
    throw mapPostgresError(error);
  }
  return String(data);
}
