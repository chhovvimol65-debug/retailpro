import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import {
  allocateCostDeterministically,
  computePostReceiptAdjustmentImpact,
  evaluateCostVariance,
  matchCostVarianceRule,
  round4,
} from '@/src/lib/utils/purchasing';
import {
  parseWithAppError,
  poDecisionSchema,
  postCostAdjustmentCreateSchema,
  purchaseReceiptCreateSchema,
  purchaseReturnCreateSchema,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  isAdminMfaEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  assertFinancialPeriodOpen,
  assertNoActiveModeALock,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
} from '@/src/modules/inventory/shared';
import type { CostVarianceRuleRecord } from '@/src/types/domain';
import { allocateDocumentNumber, writePurchasingAudit } from './routes-shared';

export function registerPurchasingReceivingRoutes(router: Router): void {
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
        await assertFinancialPeriodOpen(adminClient);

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
        await assertFinancialPeriodOpen(adminClient);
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
        await assertFinancialPeriodOpen(adminClient);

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
        await assertFinancialPeriodOpen(adminClient);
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
        await assertFinancialPeriodOpen(adminClient);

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
}
