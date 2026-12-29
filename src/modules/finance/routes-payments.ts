import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import {
  assertCanReadPaymentScope,
  assertOwnedOpenCashSession,
  canDisburseSupplierPayment,
} from '@/src/lib/permissions/cash-session-guard';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { convertTenderToUsd, validatePaymentBalance } from '@/src/lib/utils/finance';
import {
  parseWithAppError,
  paymentReverseSchema,
  unifiedPaymentCreateSchema,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  assertFinancialPeriodOpen,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
} from '@/src/modules/inventory/shared';
import type { CurrencyCode } from '@/src/types/domain';
import {
  assertAnyPermission,
  nextFinancePaymentDoc,
  nextSequenceDoc,
  toIsoDate,
  writeFinanceAudit,
} from './routes-shared';

export function registerFinancePaymentsRoutes(router: Router): void {
  // --------------------------------------------------------------------------
  // 3. Unified Payments (Create, List, Reverse)
  // --------------------------------------------------------------------------
  router.get(
    '/payments',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const scope = typeof req.query.scope === 'string' ? req.query.scope : '';
        const status = typeof req.query.status === 'string' ? req.query.status : '';
        const allowedScopes = assertCanReadPaymentScope(req.auth!.effectivePermissions, scope);
        const adminClient = createServerAdminSupabaseClient();

        let query = adminClient
          .from('payments')
          .select(
            '*, customers(customer_code, name_en, name_km), suppliers(code, name_en, name_km), payment_tenders(*, payment_methods(name_en, name_km)), payment_allocations(*, sales(invoice_number), purchase_receipts(receipt_number), expenses(expense_number, title_en, title_km), purchase_shipments(tracking_number))',
          )
          .order('created_at', { ascending: false })
          .limit(100);

        if (allowedScopes.length === 1) {
          query = query.eq('payment_scope', allowedScopes[0]);
        } else {
          query = query.in('payment_scope', allowedScopes);
        }
        if (status) query = query.eq('status', status);

        const { data, error } = await query;
        if (error) throw mapPostgresError(error);

        res.json({ ok: true, payments: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/payments',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(unifiedPaymentCreateSchema, req.body);

        if (body.paymentScope === 'CUSTOMER_RECEIPT') {
          assertAnyPermission(req, ['pos.access']);
        } else if (body.paymentScope === 'SUPPLIER_PAYABLE' || body.paymentScope === 'SHIPPING_PAYMENT') {
          if (!canDisburseSupplierPayment(req.auth!.effectivePermissions)) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'Supplier and shipping disbursements require payments.supplier.create or approval authority.',
                km: 'ការទូទាត់ប្រាក់ទៅអ្នកផ្គត់ផ្គង់ ឬដឹកជញ្ជូន តម្រូវឱ្យមានសិទ្ធិ payments.supplier.create ឬសិទ្ធិអនុម័ត។',
              },
            });
          }
        } else {
          assertAnyPermission(req, ['expenses.approve', 'expenses.create', 'settings.manage']);
        }

        if (req.auth!.profile.roleKey === 'admin' && body.paymentScope !== 'CUSTOMER_RECEIPT') {
          assertAal2IfEnforced(req);
        }

        const direction = body.paymentScope === 'CUSTOMER_RECEIPT' ? 'INBOUND' : 'OUTBOUND';
        const customerId = body.customerId?.trim() ? body.customerId.trim() : null;
        const supplierId = body.supplierId?.trim() ? body.supplierId.trim() : null;
        const cashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;

        if (body.paymentScope === 'CUSTOMER_RECEIPT' && !customerId) {
          throw new AppError('VALIDATION_FAILED', {
            details: { customerId: ['Customer is required for customer debt payment.'] },
          });
        }
        if (body.paymentScope === 'SUPPLIER_PAYABLE' && !supplierId) {
          throw new AppError('VALIDATION_FAILED', {
            details: { supplierId: ['Supplier is required for supplier payable payment.'] },
          });
        }

        // Validate allocation targets match scope (no unvalidated polymorphic refs)
        for (const alloc of body.allocations) {
          const nonNullCount =
            (alloc.saleId ? 1 : 0) +
            (alloc.purchaseReceiptId ? 1 : 0) +
            (alloc.expenseId ? 1 : 0) +
            (alloc.shipmentId ? 1 : 0);
          if (nonNullCount !== 1) {
            throw new AppError('VALIDATION_FAILED', {
              message: 'Each allocation must target exactly one obligation.',
            });
          }
          if (body.paymentScope === 'CUSTOMER_RECEIPT' && !alloc.saleId) {
            throw new AppError('VALIDATION_FAILED');
          }
          if (body.paymentScope === 'SUPPLIER_PAYABLE' && !alloc.purchaseReceiptId) {
            throw new AppError('VALIDATION_FAILED');
          }
          if (body.paymentScope === 'EXPENSE_PAYMENT' && !alloc.expenseId) {
            throw new AppError('VALIDATION_FAILED');
          }
          if (body.paymentScope === 'SHIPPING_PAYMENT' && !alloc.shipmentId) {
            throw new AppError('VALIDATION_FAILED');
          }
        }

        const settings = await getActiveStoreSettings();
        const fx = settings.fxRateUsdToKhr;

        const computedTenders = body.tenders.map((t) => {
          const converted = convertTenderToUsd(
            { currencyCode: t.currencyCode as CurrencyCode, amountOriginal: t.amountOriginal },
            fx,
          );
          return {
            paymentMethodId: t.paymentMethodId,
            currencyCode: converted.currencyCode,
            amountOriginal: converted.amountOriginal,
            amountUsd: converted.amountUsd,
            referenceNo: t.referenceNo ?? '',
            notes: t.notes ?? '',
          };
        });

        const preCheck = validatePaymentBalance({
          tendersUsd: computedTenders.map((t) => t.amountUsd),
          allocations: body.allocations.map((a) => ({
            allocatedUsd: a.allocatedUsd,
            remainingBalanceUsd: 100_000_000,
          })),
        });
        if (!preCheck.ok) {
          throw new AppError(
            preCheck.reason === 'OVERPAYMENT' ? 'OVERPAYMENT_FORBIDDEN' : 'VALIDATION_FAILED',
            { message: 'Total payment tenders must match total allocated obligation amount.' },
          );
        }

        const adminClient = createServerAdminSupabaseClient();
        const methodIds = Array.from(new Set(body.tenders.map((t) => t.paymentMethodId)));
        const { data: methodRows, error: methodErr } = await adminClient
          .from('payment_methods')
          .select('id, affects_cash_session, is_active')
          .in('id', methodIds);
        if (methodErr) throw mapPostgresError(methodErr);

        const methodMap = new Map((methodRows ?? []).map((m) => [m.id, m]));
        let requiresCashSession = false;
        for (const t of body.tenders) {
          const method = methodMap.get(t.paymentMethodId);
          if (!method || !method.is_active) {
            throw new AppError('VALIDATION_FAILED', {
              details: { tenders: ['Invalid or inactive payment method selected.'] },
            });
          }
          if (method.affects_cash_session) {
            requiresCashSession = true;
          }
        }

        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId,
          actorUserId: req.auth!.userId,
          requireCashSession: requiresCashSession,
        });

        const paymentDateIso = toIsoDate(body.paymentDate);
        await assertFinancialPeriodOpen(adminClient, paymentDateIso);

        const paymentNumber =
          body.paymentScope === 'CUSTOMER_RECEIPT'
            ? await nextSequenceDoc('CUSTOMER_PAYMENT')
            : body.paymentScope === 'SUPPLIER_PAYABLE'
              ? await nextSequenceDoc('SUPPLIER_PAYMENT')
              : await nextFinancePaymentDoc('EPAY');

        const { data: paymentId, error } = await adminClient.rpc('create_unified_payment_atomic', {
          p_payment_number: paymentNumber,
          p_idempotency_key: body.idempotencyKey,
          p_payment_direction: direction,
          p_payment_scope: body.paymentScope,
          p_customer_id: customerId,
          p_supplier_id: supplierId,
          p_cash_session_id: cashSessionId,
          p_payment_date: paymentDateIso,
          p_currency_code: body.currencyCode,
          p_fx_rate_snapshot: fx,
          p_notes: body.notes ?? '',
          p_tenders: computedTenders,
          p_allocations: body.allocations,
          p_actor_user_id: req.auth!.userId,
        });

        if (error || !paymentId) {
          throw mapPostgresError(error);
        }

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PAYMENT',
          event: `UNIFIED_PAYMENT_${body.paymentScope}`,
          module: 'finance',
          recordId: String(paymentId),
          afterValue: {
            paymentNumber,
            scope: body.paymentScope,
            totalUsd: preCheck.totalTenderUsd,
            allocations: body.allocations.length,
          },
        });

        res.status(201).json({ ok: true, paymentId, paymentNumber });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/payments/:id/reverse',
    requireAuthAndPermission(undefined, { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['sales.void', 'expenses.approve', 'settings.manage']);
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(paymentReverseSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        await assertFinancialPeriodOpen(adminClient);

        const { data: revId, error } = await adminClient.rpc('reverse_unified_payment_atomic', {
          p_payment_id: id,
          p_reason: body.reason,
          p_actor_user_id: req.auth!.userId,
        });
        if (error) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'PAYMENT',
          event: 'UNIFIED_PAYMENT_REVERSED',
          module: 'finance',
          recordId: id,
          afterValue: { reversalJournalId: revId, reason: body.reason },
        });

        res.json({ ok: true, reversedPaymentId: id, reversalJournalId: revId });
      } catch (err) {
        next(err);
      }
    },
  );
}
