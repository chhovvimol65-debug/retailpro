import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { assertOwnedOpenCashSession } from '@/src/lib/permissions/cash-session-guard';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import { evaluateVoidThreshold } from '@/src/lib/utils/sales';
import {
  parseWithAppError,
  salesReturnCreateSchema,
  saleVoidCreateSchema,
  saleVoidDecisionSchema,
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
import {
  canViewSaleCostSnapshot,
  nextDocNumber,
  PUBLIC_SALES_RETURN_ITEM_COLUMNS,
  stripCostSnapshotFromSale,
  writeSalesAudit,
} from './routes-shared';

export function registerSalesReturnsAndVoidRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // 6. Sales Returns
  // --------------------------------------------------------------------------
  router.get(
    '/sales-returns',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const canViewCost = canViewSaleCostSnapshot(req.auth!.effectivePermissions);
        const returnItemSelect = canViewCost ? '*' : PUBLIC_SALES_RETURN_ITEM_COLUMNS;
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('sales_returns')
          .select(`*, sales(invoice_number), customers(customer_code, name_en, name_km), sales_return_items(${returnItemSelect})`)
          .order('created_at', { ascending: false })
          .limit(100);
        if (error) throw mapPostgresError(error);

        const returns = (data ?? []).map((row) =>
          stripCostSnapshotFromSale(row as Record<string, unknown>, canViewCost),
        );

        res.json({ ok: true, returns });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sales-returns',
    requireAuthAndPermission('pos.access'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(salesReturnCreateSchema, req.body);
        await assertNoActiveModeALock();
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        await assertFinancialPeriodOpen(adminClient);

        const returnCashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        const hasCashRefund = body.items.some((it) => Number(it.refundUsd ?? 0) > 0);
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId: returnCashSessionId,
          actorUserId: req.auth!.profile.id,
          requireCashSession: hasCashRefund,
          missingSessionMessageEn:
            'An open cash session belonging to your account is required when issuing a cash refund.',
          missingSessionMessageKm:
            'តម្រូវឱ្យមានវគ្គសាច់ប្រាក់ដែលកំពុងបើករបស់គណនីអ្នកសម្រាប់ការសងប្រាក់វិញ។',
        });

        const baseReturnArgs = {
          p_sale_id: body.saleId,
          p_cash_session_id: returnCashSessionId,
          p_reason: body.reason,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_items: body.items,
          p_actor_user_id: req.auth!.profile.id,
        };

        let { data: returnId, error } = await adminClient.rpc('create_sales_return_atomic', {
          p_return_number: null,
          ...baseReturnArgs,
        });

        if (error && error.code === '23502' && error.message?.includes('return_number')) {
          const fallbackReturnNumber = await nextDocNumber('SALES_RETURN');
          const retry = await adminClient.rpc('create_sales_return_atomic', {
            p_return_number: fallbackReturnNumber,
            ...baseReturnArgs,
          });
          returnId = retry.data;
          error = retry.error;
        }

        if (error) throw mapPostgresError(error);

        // If a COD order had its remaining balance cleared by this return, align delivery_status -> RETURNED
        const { data: saleAfterReturn } = await adminClient
          .from('sales')
          .select('delivery_status, outstanding_usd')
          .eq('id', body.saleId)
          .maybeSingle();
        if (
          saleAfterReturn?.delivery_status &&
          saleAfterReturn.delivery_status !== 'COLLECTED' &&
          saleAfterReturn.delivery_status !== 'RETURNED' &&
          Number(saleAfterReturn.outstanding_usd ?? 0) <= 0.001
        ) {
          await adminClient
            .from('sales')
            .update({ delivery_status: 'RETURNED', updated_at: new Date().toISOString() })
            .eq('id', body.saleId);
        }

        const { data: createdReturn } = await adminClient
          .from('sales_returns')
          .select('return_number')
          .eq('id', returnId)
          .maybeSingle();
        const returnNumber = createdReturn?.return_number ?? null;

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'SALE_RETURN_CREATED',
          module: 'sales',
          recordId: String(returnId),
          afterValue: { returnNumber, ...body },
        });

        res.status(201).json({ ok: true, returnId, returnNumber });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 7. Sales Void Workflows (Threshold-based & Approval)
  // --------------------------------------------------------------------------
  router.get(
    '/sale-voids',
    requireAuthAndPermission('pos.access'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('sale_void_requests')
          .select('*, sales(invoice_number, total_usd, status)')
          .order('created_at', { ascending: false })
          .limit(100);
        if (error) throw mapPostgresError(error);

        res.json({ ok: true, voidRequests: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sales/:id/void-request',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const saleId = requireUuid(req.params.id);
        const body = parseWithAppError(saleVoidCreateSchema, req.body);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();
        await assertFinancialPeriodOpen(adminClient);
        await assertFinancialPeriodOpen(adminClient);

        const [{ data: sale, error: sErr }, { data: thresholds }] = await Promise.all([
          adminClient.from('sales').select('*').eq('id', saleId).maybeSingle(),
          adminClient
            .from('void_approval_thresholds')
            .select('*')
            .eq('transaction_type', 'SALE_VOID')
            .eq('is_active', true),
        ]);
        if (sErr) throw mapPostgresError(sErr);
        if (!sale) throw new AppError('NOT_FOUND');
        if (sale.status === 'VOIDED') throw new AppError('SALE_ALREADY_VOIDED');

        const roleThreshold =
          (thresholds ?? []).find((t) => t.role_id === req.auth!.profile.roleId) ??
          (thresholds ?? []).find((t) => t.role_id === null);

        const evaluation = evaluateVoidThreshold({
          saleTotalUsd: Number(sale.total_usd),
          autoApproveMaxUsd: Number(roleThreshold?.auto_approve_max_usd ?? 0),
          requiresAdminAboveUsd: Number(roleThreshold?.requires_admin_above_usd ?? 50),
          actorRoleKey: req.auth!.profile.roleKey,
        });

        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const adminExceedsSelfApprovalThreshold =
          req.auth!.profile.roleKey === 'admin' &&
          selfApprovalThresholdUsd !== null &&
          Number(sale.total_usd) > selfApprovalThresholdUsd + 0.0001;
        const adminNeedsMfaForAutoVoid =
          req.auth!.profile.roleKey === 'admin' &&
          isAdminMfaEnforced() &&
          req.auth!.aal !== 'aal2';
        const shouldAutoExecute =
          evaluation.canAutoExecute &&
          !adminExceedsSelfApprovalThreshold &&
          !adminNeedsMfaForAutoVoid;

        const voidNumber = `VOID-${new Date().getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const { data: voidReq, error: insErr } = await adminClient
          .from('sale_void_requests')
          .insert({
            void_number: voidNumber,
            sale_id: saleId,
            reason: body.reason,
            sale_total_usd: Number(sale.total_usd),
            status: 'PENDING_APPROVAL',
            requires_admin_approval: evaluation.requiresAdminApproval,
            requested_by: req.auth!.profile.id,
          })
          .select('*')
          .single();
        if (insErr) throw mapPostgresError(insErr);

        let autoExecuted = false;
        if (shouldAutoExecute) {
          const { error: execErr } = await adminClient.rpc('approve_or_execute_sale_void', {
            p_void_request_id: voidReq.id,
            p_actor_user_id: req.auth!.profile.id,
            p_allow_auto_execute: true,
          });
          if (execErr) throw mapPostgresError(execErr);
          autoExecuted = true;
        } else {
          await adminClient
            .from('sales')
            .update({ status: 'VOID_PENDING', updated_at: new Date().toISOString() })
            .eq('id', saleId);
        }

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: autoExecuted ? 'SALE_VOIDED' : 'SALE_VOID_REQUESTED',
          module: 'sales',
          recordId: voidReq.id,
          afterValue: { voidNumber, saleId, autoExecuted, ...evaluation },
        });

        res.status(201).json({
          ok: true,
          voidRequest: voidReq,
          autoExecuted,
          requiresAdminApproval: evaluation.requiresAdminApproval,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sale-voids/:id/approve',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();

        const { data: voidReq, error: exErr } = await adminClient
          .from('sale_void_requests')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!voidReq) throw new AppError('NOT_FOUND');

        if (voidReq.requires_admin_approval && req.auth!.profile.roleKey !== 'admin') {
          throw new AppError('AUTH_FORBIDDEN', {
            message: 'Over-threshold sale void requests require Admin approval.',
          });
        }

        if (voidReq.requested_by === req.auth!.profile.id && req.auth!.profile.roleKey === 'admin') {
          assertAal2IfEnforced(req);
        }
        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        assertSelfApprovalThresholdAllowed({
          requesterId: voidReq.requested_by,
          approverId: req.auth!.profile.id,
          approverRoleKey: req.auth!.profile.roleKey,
          amountUsd: Number(voidReq.sale_total_usd ?? 0),
          thresholdUsd: selfApprovalThresholdUsd,
        });

        const { error: rpcErr } = await adminClient.rpc('approve_or_execute_sale_void', {
          p_void_request_id: id,
          p_actor_user_id: req.auth!.profile.id,
          p_allow_auto_execute: false,
        });
        if (rpcErr) throw mapPostgresError(rpcErr);

        await writeSalesAudit({
          actorUserId: req.auth!.profile.id,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          event: 'SALE_VOID_APPROVED',
          module: 'sales',
          recordId: id,
          afterValue: { saleId: voidReq.sale_id },
        });

        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sale-voids/:id/reject',
    requireAuthAndPermission('sales.void'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleVoidDecisionSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient
          .from('sale_void_requests')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');
        if (existing.requested_by === req.auth!.profile.id && req.auth!.profile.roleKey !== 'admin') {
          throw new AppError('SELF_APPROVAL_FORBIDDEN');
        }

        const { error: upErr } = await adminClient
          .from('sale_void_requests')
          .update({
            status: 'REJECTED',
            approved_by: req.auth!.profile.id,
            approved_at: new Date().toISOString(),
            rejection_reason: body.reason || null,
          })
          .eq('id', id)
          .eq('status', 'PENDING_APPROVAL');
        if (upErr) throw mapPostgresError(upErr);

        const { data: sale } = await adminClient
          .from('sales')
          .select('paid_usd, outstanding_usd, delivery_status')
          .eq('id', existing.sale_id)
          .single();

        const restoredStatus =
          Number(sale?.outstanding_usd ?? 0) <= 0.001
            ? 'COMPLETED'
            : sale?.delivery_status
              ? 'COD'
              : Number(sale?.paid_usd ?? 0) > 0
                ? 'PARTIAL_PAID'
                : 'UNPAID';

        await adminClient
          .from('sales')
          .update({ status: restoredStatus, updated_at: new Date().toISOString() })
          .eq('id', existing.sale_id);

        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );
}
