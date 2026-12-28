import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import { computeBudgetAvailableUsd, round4 } from '@/src/lib/utils/purchasing';
import {
  parseWithAppError,
  poDecisionSchema,
  poRevisionCreateSchema,
  purchaseOrderCreateSchema,
  purchaseOrderDraftUpdateSchema,
  purchaseOrderNonFinancialUpdateSchema,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  isAdminMfaEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import { getActiveStoreSettings, mapPostgresError, requireUuid } from '@/src/modules/inventory/shared';
import type { CurrencyCode } from '@/src/types/domain';
import { allocateDocumentNumber, toUsdAndKhr, writePurchasingAudit } from './routes-shared';

export function registerPurchasingOrdersRoutes(router: Router): void {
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
            .select('*, product_variants(sku, product_id, products(name_en, name_km, barcode, category_id, weight_kg), colors(name_en, name_km), sizes(code))'),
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
}
