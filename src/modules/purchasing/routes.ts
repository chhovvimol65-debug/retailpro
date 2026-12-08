import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { canDisburseSupplierPayment } from '@/src/lib/permissions/cash-session-guard';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import {
  computeBudgetAvailableUsd,
  computePostReceiptAdjustmentImpact,
  computeShippingResponsibility,
  allocateCostDeterministically,
  evaluateCostVariance,
  matchCostVarianceRule,
  round2,
  round4,
} from '@/src/lib/utils/purchasing';
import {
  additionalChargeCreateSchema,
  costVarianceRuleCreateSchema,
  parseWithAppError,
  poDecisionSchema,
  poRevisionCreateSchema,
  postCostAdjustmentCreateSchema,
  purchaseBudgetCreateSchema,
  purchaseBudgetUpdateSchema,
  purchaseOrderCreateSchema,
  purchaseOrderDraftUpdateSchema,
  purchaseOrderNonFinancialUpdateSchema,
  purchaseReceiptCreateSchema,
  purchaseReturnCreateSchema,
  purchaseShipmentCreateSchema,
  shipmentStatusUpdateSchema,
  shippingPaymentCreateSchema,
  shippingProviderCreateSchema,
  supplierCreateSchema,
  supplierUpdateSchema,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  isAdminMfaEnforced,
  requireAuthAndPermission,
  type AuthenticatedRequest,
} from '@/src/modules/auth/server-guard';
import {
  assertNoActiveModeALock,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import type { AuditAction } from '@/src/services/audit-service';
import type { CostVarianceRuleRecord, CurrencyCode } from '@/src/types/domain';

async function writePurchasingAudit(params: {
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

async function allocateDocumentNumber(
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

function toUsdAndKhr(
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

export function createPhase4PurchasingRouter(): Router {
  const router = Router();

  // --------------------------------------------------------------------------
  // Suppliers & Supplier Details / Payable Balance / Payment History
  // --------------------------------------------------------------------------
  router.get(
    '/suppliers',
    requireAuthAndPermission('purchases.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: suppliers, error }, { data: ledger }] = await Promise.all([
          adminClient.from('suppliers').select('*').order('name_en', { ascending: true }),
          adminClient.from('supplier_ledger_entries').select('supplier_id, entry_type, amount_usd'),
        ]);
        if (error) throw mapPostgresError(error);

        const balanceMap = new Map<string, number>();
        const purchasedMap = new Map<string, number>();
        for (const row of ledger ?? []) {
          const sid = row.supplier_id as string;
          const amt = Number(row.amount_usd ?? 0);
          balanceMap.set(sid, round4((balanceMap.get(sid) ?? 0) + amt));
          if (row.entry_type === 'RECEIPT_PAYABLE') {
            purchasedMap.set(sid, round4((purchasedMap.get(sid) ?? 0) + amt));
          }
        }

        const mapped = (suppliers ?? [])
          .map((s) => ({
            id: s.id,
            code: s.code,
            nameEn: s.name_en,
            nameKm: s.name_km,
            contactName: s.contact_name,
            phone: s.phone,
            email: s.email,
            addressEn: s.address_en,
            addressKm: s.address_km,
            paymentTermsDays: Number(s.payment_terms_days ?? 0),
            notes: s.notes,
            isActive: Boolean(s.is_active),
            payableBalanceUsd: balanceMap.get(s.id) ?? 0,
            totalPurchasedUsd: purchasedMap.get(s.id) ?? 0,
            createdAt: s.created_at,
          }))
          .filter((s) => {
            if (!search) return true;
            return (
              s.code.toLowerCase().includes(search) ||
              s.nameEn.toLowerCase().includes(search) ||
              s.nameKm.toLowerCase().includes(search) ||
              (s.phone ?? '').toLowerCase().includes(search)
            );
          });

        res.json({ ok: true, suppliers: mapped });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/suppliers/:id',
    requireAuthAndPermission('purchases.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: supplier, error },
          { data: orders },
          { data: ledger },
        ] = await Promise.all([
          adminClient.from('suppliers').select('*').eq('id', id).maybeSingle(),
          adminClient
            .from('purchase_orders')
            .select('id, po_number, status, currency_code, subtotal_usd, created_at')
            .eq('supplier_id', id)
            .order('created_at', { ascending: false })
            .limit(50),
          adminClient
            .from('supplier_ledger_entries')
            .select('*')
            .eq('supplier_id', id)
            .order('created_at', { ascending: false })
            .limit(100),
        ]);
        if (error) throw mapPostgresError(error);
        if (!supplier) throw new AppError('NOT_FOUND');

        const payableBalanceUsd = round4(
          (ledger ?? []).reduce((sum, entry) => sum + Number(entry.amount_usd ?? 0), 0),
        );

        res.json({
          ok: true,
          supplier: {
            id: supplier.id,
            code: supplier.code,
            nameEn: supplier.name_en,
            nameKm: supplier.name_km,
            contactName: supplier.contact_name,
            phone: supplier.phone,
            email: supplier.email,
            addressEn: supplier.address_en,
            addressKm: supplier.address_km,
            paymentTermsDays: Number(supplier.payment_terms_days ?? 0),
            notes: supplier.notes,
            isActive: Boolean(supplier.is_active),
            payableBalanceUsd,
          },
          purchaseHistory: orders ?? [],
          ledgerHistory: ledger ?? [],
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/suppliers',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(supplierCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('suppliers')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            contact_name: body.contactName || null,
            phone: body.phone || null,
            email: body.email || null,
            address_en: body.addressEn || null,
            address_km: body.addressKm || null,
            payment_terms_days: body.paymentTermsDays,
            notes: body.notes || null,
            is_active: body.isActive,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SUPPLIER_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, supplier: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/suppliers/:id',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(supplierUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: before } = await adminClient.from('suppliers').select('*').eq('id', id).maybeSingle();
        if (!before) throw new AppError('NOT_FOUND');

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (body.code !== undefined) patch.code = body.code.toUpperCase();
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.contactName !== undefined) patch.contact_name = body.contactName || null;
        if (body.phone !== undefined) patch.phone = body.phone || null;
        if (body.email !== undefined) patch.email = body.email || null;
        if (body.addressEn !== undefined) patch.address_en = body.addressEn || null;
        if (body.addressKm !== undefined) patch.address_km = body.addressKm || null;
        if (body.paymentTermsDays !== undefined) patch.payment_terms_days = body.paymentTermsDays;
        if (body.notes !== undefined) patch.notes = body.notes || null;
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { data, error } = await adminClient.from('suppliers').update(patch).eq('id', id).select('*').single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SUPPLIER_UPDATED',
          module: 'purchasing',
          recordId: id,
          beforeValue: before,
          afterValue: data,
        });

        res.json({ ok: true, supplier: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Purchase Budgets (Monthly / Quarterly / Annual, Category or Total)
  // --------------------------------------------------------------------------
  router.get(
    '/purchase-budgets',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_budgets')
          .select('*, categories(name_en, name_km)')
          .order('period_year', { ascending: false })
          .order('period_number', { ascending: false });
        if (error) throw mapPostgresError(error);

        const budgets = (data ?? []).map((b) => {
          const cat = b.categories as { name_en?: string; name_km?: string } | null;
          const total = Number(b.total_budget_usd ?? 0);
          const reserved = Number(b.reserved_amount_usd ?? 0);
          const actual = Number(b.actual_spend_usd ?? 0);
          return {
            id: b.id,
            nameEn: b.name_en,
            nameKm: b.name_km,
            periodType: b.period_type,
            periodYear: b.period_year,
            periodNumber: b.period_number,
            categoryId: b.category_id,
            categoryNameEn: cat?.name_en ?? null,
            categoryNameKm: cat?.name_km ?? null,
            totalBudgetUsd: total,
            reservedAmountUsd: reserved,
            actualSpendUsd: actual,
            availableBudgetUsd: computeBudgetAvailableUsd(total, actual, reserved),
            isActive: Boolean(b.is_active),
          };
        });

        res.json({ ok: true, budgets });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-budgets',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(purchaseBudgetCreateSchema, req.body);
        if (body.periodType === 'ANNUAL' && body.periodNumber !== 1) {
          throw new AppError('VALIDATION_FAILED', {
            details: { periodNumber: ['Annual budgets must use periodNumber = 1'] },
          });
        }
        if (body.periodType === 'QUARTERLY' && body.periodNumber > 4) {
          throw new AppError('VALIDATION_FAILED', {
            details: { periodNumber: ['Quarterly budgets must use periodNumber 1..4'] },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_budgets')
          .insert({
            name_en: body.nameEn,
            name_km: body.nameKm,
            period_type: body.periodType,
            period_year: body.periodYear,
            period_number: body.periodNumber,
            category_id: body.categoryId || null,
            total_budget_usd: round4(body.totalBudgetUsd),
            is_active: body.isActive,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_BUDGET_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, budget: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/purchase-budgets/:id',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(purchaseBudgetUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: before } = await adminClient.from('purchase_budgets').select('*').eq('id', id).maybeSingle();
        if (!before) throw new AppError('NOT_FOUND');

        if (
          body.totalBudgetUsd !== undefined &&
          body.totalBudgetUsd < Number(before.actual_spend_usd) + Number(before.reserved_amount_usd)
        ) {
          throw new AppError('BUDGET_EXCEEDED');
        }

        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (body.nameEn !== undefined) patch.name_en = body.nameEn;
        if (body.nameKm !== undefined) patch.name_km = body.nameKm;
        if (body.totalBudgetUsd !== undefined) patch.total_budget_usd = round4(body.totalBudgetUsd);
        if (body.isActive !== undefined) patch.is_active = body.isActive;

        const { data, error } = await adminClient
          .from('purchase_budgets')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_BUDGET_UPDATED',
          module: 'purchasing',
          recordId: id,
          beforeValue: before,
          afterValue: data,
        });

        res.json({ ok: true, budget: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Cost Variance Rules
  // --------------------------------------------------------------------------
  router.get(
    '/cost-variance-rules',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('cost_variance_rules')
          .select('*')
          .order('priority', { ascending: true });
        if (error) throw mapPostgresError(error);

        const rules: CostVarianceRuleRecord[] = (data ?? []).map((r) => ({
          id: r.id,
          nameEn: r.name_en,
          nameKm: r.name_km,
          scopeType: r.scope_type,
          supplierId: r.supplier_id,
          categoryId: r.category_id,
          productId: r.product_id,
          pctThreshold: Number(r.pct_threshold),
          fixedUsdThreshold: Number(r.fixed_usd_threshold),
          priority: Number(r.priority),
          isDefault: Boolean(r.is_default),
          isActive: Boolean(r.is_active),
        }));

        res.json({ ok: true, rules });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/cost-variance-rules',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(costVarianceRuleCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('cost_variance_rules')
          .insert({
            name_en: body.nameEn,
            name_km: body.nameKm,
            scope_type: body.scopeType,
            supplier_id: body.supplierId || null,
            category_id: body.categoryId || null,
            product_id: body.productId || null,
            pct_threshold: body.pctThreshold,
            fixed_usd_threshold: body.fixedUsdThreshold,
            priority: body.priority,
            is_default: body.isDefault,
            is_active: body.isActive,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'COST_VARIANCE_RULE_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, rule: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Purchase Orders (List, Create, Draft/Non-Financial Edit, Workflow, Revisions)
  // --------------------------------------------------------------------------
  router.get(
    '/purchase-orders',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: orders, error },
          { data: items },
          { data: revisions },
        ] = await Promise.all([
          adminClient
            .from('purchase_orders')
            .select(
              '*, suppliers(code, name_en, name_km), purchase_budgets(name_en, name_km), creator:user_profiles!purchase_orders_created_by_fkey(email, full_name_en), buyer:user_profiles!purchase_orders_assigned_buyer_id_fkey(email, full_name_en)',
            )
            .order('created_at', { ascending: false })
            .limit(100),
          adminClient
            .from('purchase_order_items')
            .select('*, product_variants(sku, product_id, products(name_en, name_km, category_id, weight_kg), colors(name_en, name_km), sizes(code))'),
          adminClient
            .from('purchase_order_revisions')
            .select('*')
            .order('revision_number', { ascending: false }),
        ]);
        if (error) throw mapPostgresError(error);

        const itemsByPo = new Map<string, unknown[]>();
        for (const item of items ?? []) {
          const list = itemsByPo.get(item.purchase_order_id) ?? [];
          list.push(item);
          itemsByPo.set(item.purchase_order_id, list);
        }

        const revisionsByPo = new Map<string, unknown[]>();
        for (const rev of revisions ?? []) {
          const list = revisionsByPo.get(rev.purchase_order_id) ?? [];
          list.push(rev);
          revisionsByPo.set(rev.purchase_order_id, list);
        }

        const enriched = (orders ?? []).map((o) => ({
          ...o,
          items: itemsByPo.get(o.id) ?? [],
          revisions: revisionsByPo.get(o.id) ?? [],
        }));

        res.json({ ok: true, purchaseOrders: enriched });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-orders',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(purchaseOrderCreateSchema, req.body);
        const { warehouseId, fxRateUsdToKhr, selfApprovalThresholdUsd } =
          await getActiveStoreSettings();
        const poNumber = await allocateDocumentNumber('PURCHASE_ORDER', 'PO');
        const adminClient = createServerAdminSupabaseClient();

        const normalizedItems = body.items.map((item) => {
          const { usd, khr } = toUsdAndKhr(item.unitCost, body.currencyCode, fxRateUsdToKhr);
          const lineTotalUsd = round4(usd * item.orderedQtyPcs);
          return {
            variant_id: item.variantId,
            ordered_qty_pcs: item.orderedQtyPcs,
            unit_cost_usd: usd,
            unit_cost_khr: khr,
            line_total_usd: lineTotalUsd,
            notes: item.notes || null,
          };
        });

        const subtotalUsd = round4(
          normalizedItems.reduce((sum, item) => sum + item.line_total_usd, 0),
        );

        const initialStatus = body.submitImmediately ? 'SUBMITTED' : 'DRAFT';
        const nowIso = new Date().toISOString();

        const { data: po, error: poErr } = await adminClient
          .from('purchase_orders')
          .insert({
            po_number: poNumber,
            supplier_id: body.supplierId,
            assigned_buyer_id: body.assignedBuyerId || null,
            budget_id: body.budgetId || null,
            warehouse_id: warehouseId,
            status: initialStatus,
            currency_code: body.currencyCode,
            fx_rate_snapshot: fxRateUsdToKhr,
            subtotal_usd: subtotalUsd,
            expected_delivery_date: body.expectedDeliveryDate || null,
            notes: body.notes || null,
            attachment_url: body.attachmentUrl || null,
            created_by: req.auth!.profile.id,
            submitted_by: body.submitImmediately ? req.auth!.profile.id : null,
            submitted_at: body.submitImmediately ? nowIso : null,
          })
          .select('*')
          .single();
        if (poErr) throw mapPostgresError(poErr);

        const { error: itemsErr } = await adminClient.from('purchase_order_items').insert(
          normalizedItems.map((it) => ({
            purchase_order_id: po.id,
            ...it,
          })),
        );
        if (itemsErr) throw mapPostgresError(itemsErr);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_ORDER_CREATED',
          module: 'purchasing',
          recordId: po.id,
          afterValue: { po, items: normalizedItems },
        });

        let finalPo = po;
        let autoApproved = false;
        const withinAdminSelfApprovalLimit =
          selfApprovalThresholdUsd === null ||
          subtotalUsd <= selfApprovalThresholdUsd + 0.0001;
        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        if (
          body.submitImmediately &&
          req.auth!.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          const { data: appData, error: appErr } = await adminClient.rpc('approve_purchase_order', {
            p_po_id: po.id,
            p_actor_user_id: req.auth!.profile.id,
          });
          if (appErr) {
            await adminClient.from('purchase_order_items').delete().eq('purchase_order_id', po.id);
            await adminClient.from('purchase_orders').delete().eq('id', po.id);
            throw mapPostgresError(appErr);
          }
          const { data: refreshedPo } = await adminClient
            .from('purchase_orders')
            .select('*')
            .eq('id', po.id)
            .maybeSingle();
          finalPo = refreshedPo ?? { ...po, status: 'APPROVED' };
          autoApproved = true;

          await writePurchasingAudit({
            actorUserId: req.auth!.profile.id,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'PURCHASE_ORDER_APPROVED',
            module: 'purchasing',
            recordId: po.id,
            afterValue: { approval: appData, adminAutoApproved: true },
          });
        }

        res.status(201).json({ ok: true, purchaseOrder: finalPo, autoApproved });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/purchase-orders/:id',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing, error: exErr } = await adminClient
          .from('purchase_orders')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!existing) throw new AppError('NOT_FOUND');

        if (existing.status === 'DRAFT' || existing.status === 'REJECTED') {
          const body = parseWithAppError(purchaseOrderDraftUpdateSchema, req.body);
          const { fxRateUsdToKhr } = await getActiveStoreSettings();
          const currency = body.currencyCode ?? (existing.currency_code as CurrencyCode);

          const patch: Record<string, unknown> = {
            updated_at: new Date().toISOString(),
            currency_code: currency,
          };
          if (body.supplierId !== undefined) patch.supplier_id = body.supplierId;
          if (body.assignedBuyerId !== undefined) patch.assigned_buyer_id = body.assignedBuyerId || null;
          if (body.budgetId !== undefined) patch.budget_id = body.budgetId || null;
          if (body.expectedDeliveryDate !== undefined) patch.expected_delivery_date = body.expectedDeliveryDate || null;
          if (body.notes !== undefined) patch.notes = body.notes || null;
          if (body.attachmentUrl !== undefined) patch.attachment_url = body.attachmentUrl || null;

          if (body.items) {
            const normalizedItems = body.items.map((item) => {
              const { usd, khr } = toUsdAndKhr(item.unitCost, currency, fxRateUsdToKhr);
              return {
                purchase_order_id: id,
                variant_id: item.variantId,
                ordered_qty_pcs: item.orderedQtyPcs,
                unit_cost_usd: usd,
                unit_cost_khr: khr,
                line_total_usd: round4(usd * item.orderedQtyPcs),
                notes: item.notes || null,
              };
            });
            patch.subtotal_usd = round4(
              normalizedItems.reduce((sum, item) => sum + item.line_total_usd, 0),
            );
            await adminClient.from('purchase_order_items').delete().eq('purchase_order_id', id);
            const { error: insErr } = await adminClient.from('purchase_order_items').insert(normalizedItems);
            if (insErr) throw mapPostgresError(insErr);
          }

          const { data: updated, error: upErr } = await adminClient
            .from('purchase_orders')
            .update(patch)
            .eq('id', id)
            .select('*')
            .single();
          if (upErr) throw mapPostgresError(upErr);

          await writePurchasingAudit({
            actorUserId: req.auth!.profile.id,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'PURCHASE_ORDER_DRAFT_UPDATED',
            module: 'purchasing',
            recordId: id,
            beforeValue: existing,
            afterValue: updated,
          });

          res.json({ ok: true, purchaseOrder: updated });
          return;
        }

        // Approved/Active POs: only nonfinancial edits permitted directly; financial edits require revision workflow
        const nonFinBody = parseWithAppError(purchaseOrderNonFinancialUpdateSchema, req.body);
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (nonFinBody.assignedBuyerId !== undefined) patch.assigned_buyer_id = nonFinBody.assignedBuyerId || null;
        if (nonFinBody.expectedDeliveryDate !== undefined) patch.expected_delivery_date = nonFinBody.expectedDeliveryDate || null;
        if (nonFinBody.notes !== undefined) patch.notes = nonFinBody.notes || null;
        if (nonFinBody.attachmentUrl !== undefined) patch.attachment_url = nonFinBody.attachmentUrl || null;

        const { data: updated, error: upErr } = await adminClient
          .from('purchase_orders')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (upErr) throw mapPostgresError(upErr);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_ORDER_NONFINANCIAL_UPDATED',
          module: 'purchasing',
          recordId: id,
          beforeValue: existing,
          afterValue: updated,
        });

        res.json({ ok: true, purchaseOrder: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-orders/:id/submit',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: po, error } = await adminClient
          .from('purchase_orders')
          .update({
            status: 'SUBMITTED',
            submitted_by: req.auth!.profile.id,
            submitted_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .in('status', ['DRAFT', 'REJECTED'])
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!po) throw new AppError('NOT_FOUND');

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_ORDER_SUBMITTED',
          module: 'purchasing',
          recordId: id,
          afterValue: { status: po.status },
        });

        let finalPo = po;
        let autoApproved = false;
        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const withinAdminSelfApprovalLimit =
          selfApprovalThresholdUsd === null ||
          Number(po.subtotal_usd ?? 0) <= selfApprovalThresholdUsd + 0.0001;
        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        if (
          req.auth!.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          const { data: appData, error: appErr } = await adminClient.rpc('approve_purchase_order', {
            p_po_id: id,
            p_actor_user_id: req.auth!.profile.id,
          });
          if (appErr) throw mapPostgresError(appErr);
          const { data: refreshedPo } = await adminClient
            .from('purchase_orders')
            .select('*')
            .eq('id', id)
            .maybeSingle();
          finalPo = refreshedPo ?? { ...po, status: 'APPROVED' };
          autoApproved = true;

          await writePurchasingAudit({
            actorUserId: req.auth!.profile.id,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'PURCHASE_ORDER_APPROVED',
            module: 'purchasing',
            recordId: id,
            afterValue: { approval: appData, adminAutoApproved: true },
          });
        }

        res.json({ ok: true, purchaseOrder: finalPo, autoApproved });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-orders/:id/approve',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: po }, { selfApprovalThresholdUsd }] = await Promise.all([
          adminClient
            .from('purchase_orders')
            .select('id, created_by, subtotal_usd')
            .eq('id', id)
            .maybeSingle(),
          getActiveStoreSettings(),
        ]);
        if (po) {
          if (po.created_by === req.auth!.profile.id && req.auth!.profile.roleKey === 'admin') {
            assertAal2IfEnforced(req);
          }
          assertSelfApprovalThresholdAllowed({
            requesterId: po.created_by,
            approverId: req.auth!.profile.id,
            approverRoleKey: req.auth!.profile.roleKey,
            amountUsd: Number(po.subtotal_usd ?? 0),
            thresholdUsd: selfApprovalThresholdUsd,
          });
        }
        const { data, error } = await adminClient.rpc('approve_purchase_order', {
          p_po_id: id,
          p_actor_user_id: req.auth!.profile.id,
        });
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_ORDER_APPROVED',
          module: 'purchasing',
          recordId: id,
          afterValue: data,
        });

        res.json({ ok: true, approval: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-orders/:id/reject',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(poDecisionSchema, req.body ?? {});
        const adminClient = createServerAdminSupabaseClient();
        const { data: po, error } = await adminClient
          .from('purchase_orders')
          .update({
            status: 'REJECTED',
            rejected_by: req.auth!.profile.id,
            rejected_at: new Date().toISOString(),
            rejection_reason: body.reason || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .eq('status', 'SUBMITTED')
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!po) throw new AppError('NOT_FOUND');

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_ORDER_REJECTED',
          module: 'purchasing',
          recordId: id,
          afterValue: { rejectionReason: body.reason || null },
        });

        res.json({ ok: true, purchaseOrder: po });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-orders/:id/close-early',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.rpc('close_or_cancel_purchase_order', {
          p_po_id: id,
          p_target_status: 'CLOSED_EARLY',
          p_actor_user_id: req.auth!.profile.id,
        });
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_ORDER_CLOSED_EARLY',
          module: 'purchasing',
          recordId: id,
          afterValue: data,
        });

        res.json({ ok: true, result: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-orders/:id/cancel',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.rpc('close_or_cancel_purchase_order', {
          p_po_id: id,
          p_target_status: 'CANCELLED',
          p_actor_user_id: req.auth!.profile.id,
        });
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_ORDER_CANCELLED',
          module: 'purchasing',
          recordId: id,
          afterValue: data,
        });

        res.json({ ok: true, result: data });
      } catch (err) {
        next(err);
      }
    },
  );

  async function approvePoRevisionById(params: {
    revId: string;
    actorUserId: string;
    actorEmail: string;
    approverRoleKey: string;
    adminAutoApproved?: boolean;
    onAdminSelfApproval?: () => void;
  }) {
    const adminClient = createServerAdminSupabaseClient();
    const [{ data: rev }, { selfApprovalThresholdUsd }] = await Promise.all([
      adminClient
        .from('purchase_order_revisions')
        .select('*')
        .eq('id', params.revId)
        .maybeSingle(),
      getActiveStoreSettings(),
    ]);
    if (!rev) throw new AppError('NOT_FOUND');
    if (rev.status !== 'PENDING_APPROVAL') throw new AppError('CONFLICT_DUPLICATE');
    if (rev.requested_by === params.actorUserId && params.approverRoleKey !== 'admin') {
      throw new AppError('SELF_APPROVAL_FORBIDDEN');
    }
    if (rev.requested_by === params.actorUserId && params.approverRoleKey === 'admin') {
      params.onAdminSelfApproval?.();
    }
    assertSelfApprovalThresholdAllowed({
      requesterId: rev.requested_by,
      approverId: params.actorUserId,
      approverRoleKey: params.approverRoleKey,
      amountUsd: Math.max(
        Number(rev.proposed_subtotal_usd ?? 0),
        Math.abs(Number(rev.proposed_subtotal_usd ?? 0) - Number(rev.previous_subtotal_usd ?? 0)),
      ),
      thresholdUsd: selfApprovalThresholdUsd,
    });

    const { data: po } = await adminClient
      .from('purchase_orders')
      .select('*')
      .eq('id', rev.purchase_order_id)
      .single();

    const { data: existingItems } = await adminClient
      .from('purchase_order_items')
      .select('*')
      .eq('purchase_order_id', po.id);

    const existingMap = new Map((existingItems ?? []).map((it) => [it.variant_id, it]));
    const proposed = rev.proposed_items as Array<{
      variantId: string;
      orderedQtyPcs: number;
      unitCostUsd: number;
      unitCostKhr: number;
      lineTotalUsd: number;
      notes: string | null;
    }>;

    // Check budget delta if PO linked to budget
    const subtotalDelta = round4(Number(rev.proposed_subtotal_usd) - Number(po.subtotal_usd));
    if (po.budget_id && subtotalDelta > 0) {
      const { data: budget } = await adminClient
        .from('purchase_budgets')
        .select('*')
        .eq('id', po.budget_id)
        .single();
      const available = computeBudgetAvailableUsd(
        Number(budget.total_budget_usd),
        Number(budget.actual_spend_usd),
        Number(budget.reserved_amount_usd),
      );
      if (available + 0.0001 < subtotalDelta) {
        throw new AppError('BUDGET_EXCEEDED');
      }
      await adminClient
        .from('purchase_budgets')
        .update({
          reserved_amount_usd: round4(Number(budget.reserved_amount_usd) + subtotalDelta),
          updated_at: new Date().toISOString(),
        })
        .eq('id', budget.id);
    } else if (po.budget_id && subtotalDelta < 0) {
      const { data: budget } = await adminClient
        .from('purchase_budgets')
        .select('*')
        .eq('id', po.budget_id)
        .single();
      const release = Math.min(Number(po.reserved_budget_usd), Math.abs(subtotalDelta));
      await adminClient
        .from('purchase_budgets')
        .update({
          reserved_amount_usd: Math.max(0, round4(Number(budget.reserved_amount_usd) - release)),
          updated_at: new Date().toISOString(),
        })
        .eq('id', budget.id);
    }

    for (const pItem of proposed) {
      const prev = existingMap.get(pItem.variantId);
      if (prev) {
        await adminClient
          .from('purchase_order_items')
          .update({
            ordered_qty_pcs: pItem.orderedQtyPcs,
            unit_cost_usd: pItem.unitCostUsd,
            unit_cost_khr: pItem.unitCostKhr,
            line_total_usd: pItem.lineTotalUsd,
            notes: pItem.notes,
            updated_at: new Date().toISOString(),
          })
          .eq('id', prev.id);
      } else {
        await adminClient.from('purchase_order_items').insert({
          purchase_order_id: po.id,
          variant_id: pItem.variantId,
          ordered_qty_pcs: pItem.orderedQtyPcs,
          unit_cost_usd: pItem.unitCostUsd,
          unit_cost_khr: pItem.unitCostKhr,
          line_total_usd: pItem.lineTotalUsd,
          notes: pItem.notes,
        });
      }
    }

    await adminClient
      .from('purchase_orders')
      .update({
        subtotal_usd: Number(rev.proposed_subtotal_usd),
        reserved_budget_usd: po.budget_id
          ? Math.max(0, round4(Number(po.reserved_budget_usd) + subtotalDelta))
          : 0,
        revision_number: rev.revision_number,
        updated_at: new Date().toISOString(),
      })
      .eq('id', po.id);

    const { data: updatedRev } = await adminClient
      .from('purchase_order_revisions')
      .update({
        status: 'APPROVED',
        approved_by: params.actorUserId,
        approved_at: new Date().toISOString(),
      })
      .eq('id', params.revId)
      .select('*')
      .single();

    await writePurchasingAudit({
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      action: 'PO_REVISION_APPROVED',
      module: 'purchasing',
      recordId: params.revId,
      afterValue: {
        revision: updatedRev,
        ...(params.adminAutoApproved ? { adminAutoApproved: true } : {}),
      },
    });

    return updatedRev;
  }

  // PO Material Revisions (Pending revisions must NOT overwrite approved PO until re-approved)
  router.post(
    '/purchase-orders/:id/revisions',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const poId = requireUuid(req.params.id);
        const body = parseWithAppError(poRevisionCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: po }, { data: currentItems }, { count: pendingCount }] = await Promise.all([
          adminClient.from('purchase_orders').select('*').eq('id', poId).maybeSingle(),
          adminClient.from('purchase_order_items').select('*').eq('purchase_order_id', poId),
          adminClient
            .from('purchase_order_revisions')
            .select('id', { count: 'exact', head: true })
            .eq('purchase_order_id', poId)
            .eq('status', 'PENDING_APPROVAL'),
        ]);

        if (!po) throw new AppError('NOT_FOUND');
        if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status)) {
          throw new AppError('VALIDATION_FAILED');
        }
        if ((pendingCount ?? 0) > 0) {
          throw new AppError('REVISION_PENDING_CONFLICT');
        }

        const fx = Number(po.fx_rate_snapshot ?? 4100);
        const currency = po.currency_code as CurrencyCode;

        // Validate revised ordered quantities are not less than already received quantities
        const receivedByVariant = new Map<string, number>();
        for (const row of currentItems ?? []) {
          receivedByVariant.set(row.variant_id, Number(row.received_qty_pcs ?? 0));
        }

        const proposedItems = body.items.map((item) => {
          const alreadyReceived = receivedByVariant.get(item.variantId) ?? 0;
          if (item.orderedQtyPcs < alreadyReceived) {
            throw new AppError('VALIDATION_FAILED', {
              details: {
                items: [`Revised quantity cannot be less than already received (${alreadyReceived} PCS).`],
              },
            });
          }
          const { usd, khr } = toUsdAndKhr(item.unitCost, currency, fx);
          return {
            variantId: item.variantId,
            orderedQtyPcs: item.orderedQtyPcs,
            unitCostUsd: usd,
            unitCostKhr: khr,
            lineTotalUsd: round4(usd * item.orderedQtyPcs),
            notes: item.notes || null,
          };
        });

        const proposedSubtotalUsd = round4(
          proposedItems.reduce((sum, it) => sum + it.lineTotalUsd, 0),
        );

        const { data: rev, error: revErr } = await adminClient
          .from('purchase_order_revisions')
          .insert({
            purchase_order_id: poId,
            revision_number: Number(po.revision_number ?? 1) + 1,
            status: 'PENDING_APPROVAL',
            reason: body.reason,
            previous_items: currentItems ?? [],
            proposed_items: proposedItems,
            previous_subtotal_usd: Number(po.subtotal_usd),
            proposed_subtotal_usd: proposedSubtotalUsd,
            requested_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (revErr) {
          if (revErr.code === '23505') throw new AppError('REVISION_PENDING_CONFLICT');
          throw mapPostgresError(revErr);
        }

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PO_REVISION_REQUESTED',
          module: 'purchasing',
          recordId: rev.id,
          afterValue: rev,
        });

        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const revAmountUsd = Math.max(
          proposedSubtotalUsd,
          Math.abs(proposedSubtotalUsd - Number(po.subtotal_usd ?? 0)),
        );
        const withinAdminSelfApprovalLimit =
          selfApprovalThresholdUsd === null || revAmountUsd <= selfApprovalThresholdUsd + 0.0001;

        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        let finalRevision = rev;
        let autoApproved = false;
        if (
          req.auth!.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          try {
            finalRevision = await approvePoRevisionById({
              revId: rev.id,
              actorUserId: req.auth!.profile.id,
              actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
              approverRoleKey: req.auth!.profile.roleKey,
              adminAutoApproved: true,
              onAdminSelfApproval: () => assertAal2IfEnforced(req),
            });
            autoApproved = true;
          } catch (appErr) {
            await adminClient.from('purchase_order_revisions').delete().eq('id', rev.id);
            throw appErr;
          }
        }

        res.status(201).json({ ok: true, revision: finalRevision, autoApproved });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-order-revisions/:id/approve',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const revId = requireUuid(req.params.id);
        const updatedRev = await approvePoRevisionById({
          revId,
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          approverRoleKey: req.auth!.profile.roleKey,
          onAdminSelfApproval: () => assertAal2IfEnforced(req),
        });
        res.json({ ok: true, revision: updatedRev });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-order-revisions/:id/reject',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const revId = requireUuid(req.params.id);
        const body = parseWithAppError(poDecisionSchema, req.body ?? {});
        const adminClient = createServerAdminSupabaseClient();
        const { data: updated, error } = await adminClient
          .from('purchase_order_revisions')
          .update({
            status: 'REJECTED',
            approved_by: req.auth!.profile.id,
            approved_at: new Date().toISOString(),
            rejection_reason: body.reason || null,
          })
          .eq('id', revId)
          .eq('status', 'PENDING_APPROVAL')
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!updated) throw new AppError('NOT_FOUND');

        res.json({ ok: true, revision: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Shipping Providers, Shipments, Payments & Additional Charges
  // --------------------------------------------------------------------------
  router.get(
    '/shipping-providers',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('shipping_providers')
          .select('*')
          .order('name_en', { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, providers: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/shipping-providers',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(shippingProviderCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('shipping_providers')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            phone: body.phone || null,
            email: body.email || null,
            awb_pattern: body.awbPattern?.trim() || null,
            notes: body.notes || null,
            is_active: body.isActive,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);
        res.status(201).json({ ok: true, provider: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/purchase-shipments',
    requireAuthAndPermission('purchases.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const poId = typeof req.query.purchaseOrderId === 'string' ? req.query.purchaseOrderId : null;
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient
          .from('purchase_shipments')
          .select('*, shipping_providers(code, name_en, name_km), purchase_orders(po_number), shipping_payments(*)')
          .order('created_at', { ascending: false });
        if (poId) {
          query = query.eq('purchase_order_id', requireUuid(poId));
        }
        const { data, error } = await query.limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, shipments: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-shipments',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(purchaseShipmentCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: totalChargeUsd } = toUsdAndKhr(body.totalCharge, body.currencyCode, fxRateUsdToKhr);
        const split = computeShippingResponsibility({
          totalChargeUsd,
          responsibility: body.responsibility,
          shopSharePct: body.shopSharePct,
          shopShareUsd: body.shopShareUsd,
        });

        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_shipments')
          .insert({
            purchase_order_id: body.purchaseOrderId,
            shipping_provider_id: body.shippingProviderId,
            tracking_number: body.trackingNumber || null,
            expected_arrival_date: body.expectedArrivalDate || null,
            delivery_status: body.deliveryStatus,
            currency_code: body.currencyCode,
            fx_rate_snapshot: fxRateUsdToKhr,
            total_charge_original: body.totalCharge,
            total_charge_usd: totalChargeUsd,
            responsibility: body.responsibility,
            shop_share_pct: split.shopSharePct,
            shop_share_usd: split.shopShareUsd,
            supplier_share_usd: split.supplierShareUsd,
            allocation_method: body.allocationMethod,
            notes: body.notes || null,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_SHIPMENT_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, shipment: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/purchase-shipments/:id',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(shipmentStatusUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_shipments')
          .update({
            delivery_status: body.deliveryStatus,
            tracking_number: body.trackingNumber ?? undefined,
            expected_arrival_date: body.expectedArrivalDate ?? undefined,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');
        res.json({ ok: true, shipment: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-shipments/:id/payments',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        if (!canDisburseSupplierPayment(req.auth!.effectivePermissions)) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Shipping disbursements require payments.supplier.create or approval authority.',
              km: 'ការទូទាត់ថ្លៃដឹកជញ្ជូន តម្រូវឱ្យមានសិទ្ធិ payments.supplier.create ឬសិទ្ធិអនុម័ត។',
            },
          });
        }
        const shipmentId = requireUuid(req.params.id);
        const body = parseWithAppError(shippingPaymentCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: amountUsd } = toUsdAndKhr(body.amount, body.currencyCode, fxRateUsdToKhr);

        const adminClient = createServerAdminSupabaseClient();
        const { data: shipment } = await adminClient
          .from('purchase_shipments')
          .select('*')
          .eq('id', shipmentId)
          .maybeSingle();
        if (!shipment) throw new AppError('NOT_FOUND');

        const remainingUsd = round4(Number(shipment.shop_share_usd) - Number(shipment.paid_usd));
        if (amountUsd > remainingUsd + 0.001) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              amount: [`Payment exceeds remaining shop shipping balance ($${remainingUsd.toFixed(2)}).`],
            },
          });
        }

        const payNo = await allocateDocumentNumber('SUPPLIER_PAYMENT', 'SHIPPAY');
        const { data: payment, error: payErr } = await adminClient
          .from('shipping_payments')
          .insert({
            shipment_id: shipmentId,
            payment_number: payNo,
            currency_code: body.currencyCode,
            fx_rate_snapshot: fxRateUsdToKhr,
            amount_original: body.amount,
            amount_usd: amountUsd,
            payment_method: body.paymentMethod,
            reference_no: body.referenceNo || null,
            notes: body.notes || null,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (payErr) throw mapPostgresError(payErr);

        const newPaid = round4(Number(shipment.paid_usd) + amountUsd);
        await adminClient
          .from('purchase_shipments')
          .update({ paid_usd: newPaid, updated_at: new Date().toISOString() })
          .eq('id', shipmentId);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SHIPPING_PAYMENT_RECORDED',
          module: 'purchasing',
          recordId: payment.id,
          afterValue: { payment, paidUsd: newPaid },
        });

        res.status(201).json({ ok: true, payment, paidUsd: newPaid });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/purchase-additional-charges',
    requireAuthAndPermission('purchases.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const poId = typeof req.query.purchaseOrderId === 'string' ? req.query.purchaseOrderId : null;
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient
          .from('purchase_additional_charges')
          .select('*, purchase_orders(po_number)')
          .order('created_at', { ascending: false });
        if (poId) {
          query = query.eq('purchase_order_id', requireUuid(poId));
        }
        const { data, error } = await query.limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, charges: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-additional-charges',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(additionalChargeCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: amountUsd } = toUsdAndKhr(body.amount, body.currencyCode, fxRateUsdToKhr);
        const dedupeKey = `${body.chargeType}:${body.description.trim().toLowerCase()}:${amountUsd.toFixed(4)}`;

        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_additional_charges')
          .insert({
            purchase_order_id: body.purchaseOrderId,
            charge_type: body.chargeType,
            description: body.description,
            currency_code: body.currencyCode,
            fx_rate_snapshot: fxRateUsdToKhr,
            amount_original: body.amount,
            amount_usd: amountUsd,
            include_in_inventory_cost: body.includeInInventoryCost,
            allocation_method: body.allocationMethod,
            dedupe_key: dedupeKey,
            created_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'ADDITIONAL_CHARGE_CREATED',
          module: 'purchasing',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, charge: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Purchase Receiving (Full / Partial / Variance Rules / Deterministic Allocation / WAC)
  // --------------------------------------------------------------------------
  router.get(
    '/purchase-receipts',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: receipts, error }, { data: items }, { data: allocations }] = await Promise.all([
          adminClient
            .from('purchase_receipts')
            .select('*, purchase_orders(po_number, supplier_id, suppliers(name_en, name_km)), receiver:user_profiles!purchase_receipts_received_by_fkey(email, full_name_en)')
            .order('created_at', { ascending: false })
            .limit(100),
          adminClient
            .from('purchase_receipt_items')
            .select('*, product_variants(sku, products(name_en, name_km)), warehouse_locations(location_code)'),
          adminClient
            .from('landed_cost_allocations')
            .select('*'),
        ]);
        if (error) throw mapPostgresError(error);

        const itemsByReceipt = new Map<string, unknown[]>();
        for (const it of items ?? []) {
          const list = itemsByReceipt.get(it.receipt_id) ?? [];
          list.push(it);
          itemsByReceipt.set(it.receipt_id, list);
        }

        const allocByReceipt = new Map<string, unknown[]>();
        for (const al of allocations ?? []) {
          const list = allocByReceipt.get(al.receipt_id) ?? [];
          list.push(al);
          allocByReceipt.set(al.receipt_id, list);
        }

        res.json({
          ok: true,
          receipts: (receipts ?? []).map((r) => ({
            ...r,
            items: itemsByReceipt.get(r.id) ?? [],
            allocations: allocByReceipt.get(r.id) ?? [],
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-receipts',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const body = parseWithAppError(purchaseReceiptCreateSchema, req.body);
        const { warehouseId, fxRateUsdToKhr } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();

        const [
          { data: po },
          { data: poItems },
          { data: varianceRulesRaw },
          { data: shipments },
          { data: addCharges },
        ] = await Promise.all([
          adminClient.from('purchase_orders').select('*').eq('id', body.purchaseOrderId).maybeSingle(),
          adminClient
            .from('purchase_order_items')
            .select('*, product_variants(id, weight_kg_override, products(id, category_id, weight_kg))')
            .eq('purchase_order_id', body.purchaseOrderId),
          adminClient.from('cost_variance_rules').select('*').eq('is_active', true),
          body.shipmentIds.length > 0
            ? adminClient.from('purchase_shipments').select('*').in('id', body.shipmentIds).eq('purchase_order_id', body.purchaseOrderId)
            : Promise.resolve({ data: [] }),
          body.additionalChargeIds.length > 0
            ? adminClient.from('purchase_additional_charges').select('*').in('id', body.additionalChargeIds).eq('purchase_order_id', body.purchaseOrderId)
            : Promise.resolve({ data: [] }),
        ]);

        if (!po) throw new AppError('NOT_FOUND');
        if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status)) {
          throw new AppError('VALIDATION_FAILED');
        }

        const poItemMap = new Map((poItems ?? []).map((it) => [it.id, it]));
        const rules: CostVarianceRuleRecord[] = (varianceRulesRaw ?? []).map((r) => ({
          id: r.id,
          nameEn: r.name_en,
          nameKm: r.name_km,
          scopeType: r.scope_type,
          supplierId: r.supplier_id,
          categoryId: r.category_id,
          productId: r.product_id,
          pctThreshold: Number(r.pct_threshold),
          fixedUsdThreshold: Number(r.fixed_usd_threshold),
          priority: Number(r.priority),
          isDefault: Boolean(r.is_default),
          isActive: Boolean(r.is_active),
        }));

        // 1. Validate quantities (prevent over-receiving) and evaluate Cost Variance rules
        let hasAboveThreshold = false;
        const totalPoOrderedQty = Math.max(
          1,
          (poItems ?? []).reduce((sum, it) => sum + Number(it.ordered_qty_pcs ?? 0), 0),
        );

        const preparedLines = body.items.map((line) => {
          const poItem = poItemMap.get(line.purchaseOrderItemId);
          if (!poItem) throw new AppError('NOT_FOUND');
          const remaining = Number(poItem.ordered_qty_pcs) - Number(poItem.received_qty_pcs);
          if (line.receivedQtyPcs > remaining) {
            throw new AppError('OVER_RECEIVING_FORBIDDEN');
          }

          const pv = poItem.product_variants as {
            id: string;
            weight_kg_override?: number | null;
            products?: { id: string; category_id: string | null; weight_kg?: number | null };
          };
          const unitWeight = Number(pv?.weight_kg_override ?? pv?.products?.weight_kg ?? 0.5);
          const productId = pv?.products?.id ?? '';
          const categoryId = pv?.products?.category_id ?? null;

          const matchedRule = matchCostVarianceRule(
            { supplierId: po.supplier_id, categoryId, productId },
            rules,
          );
          const variance = evaluateCostVariance({
            orderedUnitCostUsd: Number(poItem.unit_cost_usd),
            receivedUnitCostUsd: line.receivedUnitCostUsd,
            rule: matchedRule,
          });
          if (variance.exceedsThreshold) {
            hasAboveThreshold = true;
          }

          return {
            purchaseOrderItemId: poItem.id,
            variantId: poItem.variant_id as string,
            locationId: line.locationId,
            receivedQtyPcs: line.receivedQtyPcs,
            poUnitCostUsd: Number(poItem.unit_cost_usd),
            receivedUnitCostUsd: round4(line.receivedUnitCostUsd),
            purchaseValueUsd: round4(line.receivedQtyPcs * line.receivedUnitCostUsd),
            totalWeightKg: round4(line.receivedQtyPcs * unitWeight),
            variance,
            matchedRule,
            allocatedShippingUsd: 0,
            allocatedAdditionalUsd: 0,
          };
        });

        // 2. Deterministic shipping & additional cost allocation (shop share only, partial-receiving proportional)
        const batchQtySum = preparedLines.reduce((sum, l) => sum + l.receivedQtyPcs, 0);
        const partialBatchRatio = Math.min(1, batchQtySum / totalPoOrderedQty);
        const allocationDetails: Array<{
          sourceType: 'SHIPPING' | 'ADDITIONAL_CHARGE';
          sourceId: string;
          variantId: string;
          allocationMethod: 'BY_QTY' | 'BY_VALUE' | 'BY_WEIGHT';
          allocatedAmountUsd: number;
        }> = [];

        const lineInputForAlloc = preparedLines.map((l) => ({
          id: l.purchaseOrderItemId,
          variantId: l.variantId,
          qtyPcs: l.receivedQtyPcs,
          purchaseValueUsd: l.purchaseValueUsd,
          totalWeightKg: l.totalWeightKg,
        }));

        for (const sh of shipments ?? []) {
          const remainingShopShare = Math.max(
            0,
            round4(Number(sh.shop_share_usd) - Number(sh.allocated_to_receipts_usd ?? 0)),
          );
          if (remainingShopShare <= 0) continue;
          const amountForBatch =
            batchQtySum >= totalPoOrderedQty
              ? remainingShopShare
              : Math.min(remainingShopShare, round4(Number(sh.shop_share_usd) * partialBatchRatio));
          if (amountForBatch <= 0) continue;

          const allocs = allocateCostDeterministically(
            amountForBatch,
            lineInputForAlloc,
            sh.allocation_method,
          );
          for (let i = 0; i < preparedLines.length; i += 1) {
            const target = preparedLines[i];
            const alloc = allocs[i];
            if (!target || !alloc) continue;
            target.allocatedShippingUsd = round4(
              target.allocatedShippingUsd + alloc.allocatedUsd,
            );
            if (alloc.allocatedUsd > 0) {
              allocationDetails.push({
                sourceType: 'SHIPPING',
                sourceId: sh.id,
                variantId: target.variantId,
                allocationMethod: sh.allocation_method,
                allocatedAmountUsd: alloc.allocatedUsd,
              });
            }
          }

          await adminClient
            .from('purchase_shipments')
            .update({
              allocated_to_receipts_usd: round4(Number(sh.allocated_to_receipts_usd ?? 0) + amountForBatch),
            })
            .eq('id', sh.id);
        }

        for (const ch of addCharges ?? []) {
          if (!ch.include_in_inventory_cost) continue;
          const remainingCharge = Math.max(
            0,
            round4(Number(ch.amount_usd) - Number(ch.allocated_to_receipts_usd ?? 0)),
          );
          if (remainingCharge <= 0) continue;
          const amountForBatch =
            batchQtySum >= totalPoOrderedQty
              ? remainingCharge
              : Math.min(remainingCharge, round4(Number(ch.amount_usd) * partialBatchRatio));
          if (amountForBatch <= 0) continue;

          const allocs = allocateCostDeterministically(
            amountForBatch,
            lineInputForAlloc,
            ch.allocation_method,
          );
          for (let i = 0; i < preparedLines.length; i += 1) {
            const target = preparedLines[i];
            const alloc = allocs[i];
            if (!target || !alloc) continue;
            target.allocatedAdditionalUsd = round4(
              target.allocatedAdditionalUsd + alloc.allocatedUsd,
            );
            if (alloc.allocatedUsd > 0) {
              allocationDetails.push({
                sourceType: 'ADDITIONAL_CHARGE',
                sourceId: ch.id,
                variantId: target.variantId,
                allocationMethod: ch.allocation_method,
                allocatedAmountUsd: alloc.allocatedUsd,
              });
            }
          }

          await adminClient
            .from('purchase_additional_charges')
            .update({
              allocated_to_receipts_usd: round4(Number(ch.allocated_to_receipts_usd ?? 0) + amountForBatch),
            })
            .eq('id', ch.id);
        }

        const receiptNumber = `RCV-${new Date().getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const { data: receipt, error: recErr } = await adminClient
          .from('purchase_receipts')
          .insert({
            receipt_number: receiptNumber,
            purchase_order_id: po.id,
            warehouse_id: warehouseId,
            fx_rate_snapshot: fxRateUsdToKhr,
            status: hasAboveThreshold ? 'PENDING_VARIANCE_APPROVAL' : 'CONFIRMED',
            has_above_threshold_variance: hasAboveThreshold,
            notes: body.notes || null,
            received_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (recErr) throw mapPostgresError(recErr);

        const { error: recItemsErr } = await adminClient.from('purchase_receipt_items').insert(
          preparedLines.map((l) => ({
            receipt_id: receipt.id,
            purchase_order_item_id: l.purchaseOrderItemId,
            variant_id: l.variantId,
            location_id: l.locationId,
            received_qty_pcs: l.receivedQtyPcs,
            po_unit_cost_usd: l.poUnitCostUsd,
            received_unit_cost_usd: l.receivedUnitCostUsd,
            allocated_shipping_usd: l.allocatedShippingUsd,
            allocated_additional_usd: l.allocatedAdditionalUsd,
            landed_unit_cost_usd: round4(
              (l.purchaseValueUsd + l.allocatedShippingUsd + l.allocatedAdditionalUsd) /
                l.receivedQtyPcs,
            ),
            variance_pct: l.variance.diffPct,
            variance_usd: l.variance.diffUsd,
            exceeds_threshold: l.variance.exceedsThreshold,
            applied_rule_snapshot: l.matchedRule,
          })),
        );
        if (recItemsErr) throw mapPostgresError(recItemsErr);

        if (allocationDetails.length > 0) {
          await adminClient.from('landed_cost_allocations').insert(
            allocationDetails.map((a) => ({
              receipt_id: receipt.id,
              source_type: a.sourceType,
              source_id: a.sourceId,
              variant_id: a.variantId,
              allocation_method: a.allocationMethod,
              allocated_amount_usd: a.allocatedAmountUsd,
            })),
          );
        }

        const isAdmin = req.auth!.profile.roleKey === 'admin';
        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const receiptValueUsd = round4(
          preparedLines.reduce(
            (s, l) => s + l.purchaseValueUsd + l.allocatedShippingUsd + l.allocatedAdditionalUsd,
            0,
          ),
        );
        const withinAdminSelfApprovalLimit =
          selfApprovalThresholdUsd === null ||
          receiptValueUsd <= selfApprovalThresholdUsd + 0.0001;
        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        const shouldAutoConfirm =
          !hasAboveThreshold ||
          (isAdmin && withinAdminSelfApprovalLimit && canAutoApproveWithMfa);
        const autoApprovedVariance =
          hasAboveThreshold && isAdmin && withinAdminSelfApprovalLimit && canAutoApproveWithMfa;

        if (shouldAutoConfirm) {
          // Ensure status is PENDING_VARIANCE_APPROVAL so confirm_purchase_receipt posts atomically
          if (receipt.status !== 'PENDING_VARIANCE_APPROVAL') {
            await adminClient
              .from('purchase_receipts')
              .update({ status: 'PENDING_VARIANCE_APPROVAL' })
              .eq('id', receipt.id);
          }

          const { error: confErr } = await adminClient.rpc('confirm_purchase_receipt', {
            p_receipt_id: receipt.id,
            p_actor_user_id: req.auth!.profile.id,
            p_is_variance_approval: autoApprovedVariance,
          });
          if (confErr) throw mapPostgresError(confErr);
        }

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: shouldAutoConfirm ? 'PURCHASE_RECEIPT_CONFIRMED' : 'PURCHASE_RECEIPT_VARIANCE_HOLD',
          module: 'purchasing',
          recordId: receipt.id,
          afterValue: {
            receiptNumber,
            hasAboveThreshold,
            ...(autoApprovedVariance ? { adminAutoApproved: true } : {}),
          },
        });

        res.status(201).json({
          ok: true,
          receipt: shouldAutoConfirm ? { ...receipt, status: 'CONFIRMED' } : receipt,
          hasAboveThreshold,
          autoApprovedVariance,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-receipts/:id/approve-variance',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const receiptId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: rcv, error: rcvErr }, { selfApprovalThresholdUsd }] = await Promise.all([
          adminClient
            .from('purchase_receipts')
            .select(
              'id, received_by, purchase_receipt_items(received_qty_pcs, landed_unit_cost_usd, received_unit_cost_usd)',
            )
            .eq('id', receiptId)
            .maybeSingle(),
          getActiveStoreSettings(),
        ]);
        if (rcvErr) throw mapPostgresError(rcvErr);
        if (rcv) {
          const receiptItems = Array.isArray(rcv.purchase_receipt_items)
            ? (rcv.purchase_receipt_items as Array<{
                received_qty_pcs?: number | null;
                landed_unit_cost_usd?: number | null;
                received_unit_cost_usd?: number | null;
              }>)
            : [];
          const receiptAmountUsd = round4(
            receiptItems.reduce(
              (sum, item) =>
                sum +
                Number(item.received_qty_pcs ?? 0) *
                  Number(item.landed_unit_cost_usd ?? item.received_unit_cost_usd ?? 0),
              0,
            ),
          );
          if (rcv.received_by === req.auth!.profile.id && req.auth!.profile.roleKey === 'admin') {
            assertAal2IfEnforced(req);
          }
          assertSelfApprovalThresholdAllowed({
            requesterId: rcv.received_by,
            approverId: req.auth!.profile.id,
            approverRoleKey: req.auth!.profile.roleKey,
            amountUsd: receiptAmountUsd,
            thresholdUsd: selfApprovalThresholdUsd,
          });
        }
        const { data, error } = await adminClient.rpc('confirm_purchase_receipt', {
          p_receipt_id: receiptId,
          p_actor_user_id: req.auth!.profile.id,
          p_is_variance_approval: true,
        });
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_RECEIPT_VARIANCE_APPROVED',
          module: 'purchasing',
          recordId: receiptId,
          afterValue: data,
        });

        res.json({ ok: true, result: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-receipts/:id/reject-variance',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const receiptId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_receipts')
          .update({
            status: 'REJECTED',
            approved_by: req.auth!.profile.id,
            approved_at: new Date().toISOString(),
          })
          .eq('id', receiptId)
          .eq('status', 'PENDING_VARIANCE_APPROVAL')
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');

        res.json({ ok: true, receipt: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // WAC History & Post-Receipt Cost Adjustments
  // --------------------------------------------------------------------------
  router.get(
    '/wac-history',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('variant_wac_history')
          .select('*, product_variants(sku, products(name_en, name_km)), purchase_receipts(receipt_number)')
          .order('created_at', { ascending: false })
          .limit(120);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, history: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/post-cost-adjustments',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('post_receipt_cost_adjustments')
          .select('*, product_variants(sku, products(name_en, name_km)), requester:user_profiles!post_receipt_cost_adjustments_requested_by_fkey(email)')
          .order('created_at', { ascending: false })
          .limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, adjustments: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/post-cost-adjustments',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(postCostAdjustmentCreateSchema, req.body);
        const { warehouseId, selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();

        const { data: recItem } = await adminClient
          .from('purchase_receipt_items')
          .select('*, purchase_receipts!inner(status, warehouse_id)')
          .eq('id', body.receiptItemId)
          .maybeSingle();
        if (!recItem) throw new AppError('NOT_FOUND');
        if ((recItem.purchase_receipts as { status: string }).status !== 'CONFIRMED') {
          throw new AppError('VALIDATION_FAILED');
        }

        const { data: balances } = await adminClient
          .from('inventory_balances')
          .select('quantity_pcs')
          .eq('variant_id', recItem.variant_id)
          .eq('warehouse_id', warehouseId)
          .eq('stock_condition', 'AVAILABLE');

        const remainingQty = (balances ?? []).reduce((s, b) => s + Number(b.quantity_pcs ?? 0), 0);
        const impact = computePostReceiptAdjustmentImpact({
          receivedQtyPcs: Number(recItem.received_qty_pcs),
          currentRemainingQtyPcs: remainingQty,
          oldUnitCostUsd: Number(recItem.received_unit_cost_usd),
          newUnitCostUsd: body.newUnitCostUsd,
        });

        const adjNum = `CADJ-${new Date().getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const { data, error } = await adminClient
          .from('post_receipt_cost_adjustments')
          .insert({
            adjustment_number: adjNum,
            receipt_item_id: recItem.id,
            variant_id: recItem.variant_id,
            old_unit_cost_usd: Number(recItem.received_unit_cost_usd),
            new_unit_cost_usd: round4(body.newUnitCostUsd),
            received_qty_pcs: Number(recItem.received_qty_pcs),
            remaining_qty_snapshot_pcs: impact.effectiveRemainingQtyPcs,
            remaining_inventory_impact_usd: impact.remainingInventoryImpactUsd,
            sold_cogs_impact_usd: impact.soldCogsImpactUsd,
            reason: body.reason,
            requested_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        let finalAdj = data;
        let autoApproved = false;
        const postAdjImpactUsd = Math.abs(
          impact.remainingInventoryImpactUsd + impact.soldCogsImpactUsd,
        );
        const withinAdminSelfApprovalLimit =
          selfApprovalThresholdUsd === null ||
          postAdjImpactUsd <= selfApprovalThresholdUsd + 0.0001;

        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        if (
          req.auth!.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          const { data: appData, error: appErr } = await adminClient.rpc(
            'approve_post_receipt_cost_adjustment',
            {
              p_adjustment_id: data.id,
              p_actor_user_id: req.auth!.profile.id,
            },
          );
          if (appErr) {
            await adminClient.from('post_receipt_cost_adjustments').delete().eq('id', data.id);
            throw mapPostgresError(appErr);
          }
          const { data: refreshedAdj } = await adminClient
            .from('post_receipt_cost_adjustments')
            .select('*')
            .eq('id', data.id)
            .maybeSingle();
          finalAdj = refreshedAdj ?? { ...data, status: 'APPROVED' };
          autoApproved = true;

          await writePurchasingAudit({
            actorUserId: req.auth!.profile.id,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'POST_COST_ADJUSTMENT_APPROVED',
            module: 'purchasing',
            recordId: data.id,
            afterValue: { approval: appData, adminAutoApproved: true },
          });
        } else {
          await writePurchasingAudit({
            actorUserId: req.auth!.profile.id,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'POST_COST_ADJUSTMENT_REQUESTED',
            module: 'purchasing',
            recordId: data.id,
            afterValue: data,
          });
        }

        res.status(201).json({ ok: true, adjustment: finalAdj, autoApproved });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/post-cost-adjustments/:id/approve',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: adj }, { selfApprovalThresholdUsd }] = await Promise.all([
          adminClient
            .from('post_receipt_cost_adjustments')
            .select('id, requested_by, remaining_inventory_impact_usd, sold_cogs_impact_usd')
            .eq('id', id)
            .maybeSingle(),
          getActiveStoreSettings(),
        ]);
        if (adj) {
          if (adj.requested_by === req.auth!.profile.id && req.auth!.profile.roleKey === 'admin') {
            assertAal2IfEnforced(req);
          }
          assertSelfApprovalThresholdAllowed({
            requesterId: adj.requested_by,
            approverId: req.auth!.profile.id,
            approverRoleKey: req.auth!.profile.roleKey,
            amountUsd: Math.abs(
              Number(adj.remaining_inventory_impact_usd ?? 0) +
                Number(adj.sold_cogs_impact_usd ?? 0),
            ),
            thresholdUsd: selfApprovalThresholdUsd,
          });
        }
        const { data, error } = await adminClient.rpc('approve_post_receipt_cost_adjustment', {
          p_adjustment_id: id,
          p_actor_user_id: req.auth!.profile.id,
        });
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'POST_COST_ADJUSTMENT_APPROVED',
          module: 'purchasing',
          recordId: id,
          afterValue: data,
        });

        res.json({ ok: true, result: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/post-cost-adjustments/:id/reject',
    requireAuthAndPermission('purchases.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(poDecisionSchema, req.body ?? {});
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('post_receipt_cost_adjustments')
          .update({
            status: 'REJECTED',
            approved_by: req.auth!.profile.id,
            approved_at: new Date().toISOString(),
            rejection_reason: body.reason || null,
          })
          .eq('id', id)
          .eq('status', 'PENDING_APPROVAL')
          .select('*')
          .maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError('NOT_FOUND');
        res.json({ ok: true, adjustment: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Purchase Returns
  // --------------------------------------------------------------------------
  router.get(
    '/purchase-returns',
    requireAuthAndPermission('purchases.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: returns, error }, { data: items }] = await Promise.all([
          adminClient
            .from('purchase_returns')
            .select('*, purchase_orders(po_number), purchase_receipts(receipt_number), suppliers(name_en, name_km)')
            .order('created_at', { ascending: false })
            .limit(100),
          adminClient
            .from('purchase_return_items')
            .select('*, product_variants(sku, products(name_en, name_km)), warehouse_locations(location_code)'),
        ]);
        if (error) throw mapPostgresError(error);

        const itemsByReturn = new Map<string, unknown[]>();
        for (const it of items ?? []) {
          const list = itemsByReturn.get(it.purchase_return_id) ?? [];
          list.push(it);
          itemsByReturn.set(it.purchase_return_id, list);
        }

        res.json({
          ok: true,
          returns: (returns ?? []).map((r) => ({
            ...r,
            items: itemsByReturn.get(r.id) ?? [],
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/purchase-returns',
    requireAuthAndPermission('purchases.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const body = parseWithAppError(purchaseReturnCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const returnNumber = await allocateDocumentNumber('PURCHASE_RETURN', 'PR');
        const adminClient = createServerAdminSupabaseClient();

        const { data: returnId, error } = await adminClient.rpc('create_purchase_return_atomic', {
          p_return_number: returnNumber,
          p_receipt_id: body.receiptId,
          p_reason: body.reason,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_items: body.items,
          p_actor_user_id: req.auth!.profile.id,
        });
        if (error) throw mapPostgresError(error);

        await writePurchasingAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PURCHASE_RETURN_CREATED',
          module: 'purchasing',
          recordId: returnId as string,
          afterValue: { returnNumber, receiptId: body.receiptId, items: body.items },
        });

        res.status(201).json({ ok: true, returnId, returnNumber });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
