import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import {
  assertCanReadPaymentScope,
  assertOwnedOpenCashSession,
  canDisburseSupplierPayment,
} from '@/src/lib/permissions/cash-session-guard';
import {
  fetchAllPaginated,
  fetchInChunks,
  normalizeDateRangeFilter,
} from '@/src/lib/supabase/query-helpers';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { assertSelfApprovalThresholdAllowed } from '@/src/lib/utils/inventory';
import {
  computeDebtAgingBuckets,
  computeProfitAndLoss,
  convertTenderToUsd,
  round4,
  validateJournalBalance,
  validatePaymentBalance,
} from '@/src/lib/utils/finance';
import {
  expenseCategoryCreateSchema,
  expenseCreateSchema,
  expenseRejectSchema,
  financialPeriodStatusSchema,
  ledgerAccountCreateSchema,
  manualJournalCreateSchema,
  parseWithAppError,
  paymentMethodCreateSchema,
  paymentMethodUpdateSchema,
  paymentReverseSchema,
  unifiedPaymentCreateSchema,
} from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  isAdminMfaEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import type { AuditAction } from '@/src/services/audit-service';
import type { CurrencyCode, PermissionKey } from '@/src/types/domain';

function assertAnyPermission(req: AuthenticatedRequest, allowed: PermissionKey[]): void {
  const perms = req.auth?.effectivePermissions ?? [];
  if (!allowed.some((p) => perms.includes(p))) {
    throw new AppError('AUTH_FORBIDDEN');
  }
}

async function writeFinanceAudit(params: {
  actorUserId: string;
  actorEmail: string;
  action: AuditAction;
  event: string;
  module: string;
  recordId: string;
  beforeValue?: unknown;
  afterValue?: unknown;
}): Promise<void> {
  await writePhase3Audit({
    actorUserId: params.actorUserId,
    action: params.action,
    module: params.module,
    recordId: params.recordId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    metadata: { event: params.event, actorEmail: params.actorEmail },
  });
}

async function nextSequenceDoc(
  docType: 'CUSTOMER_PAYMENT' | 'SUPPLIER_PAYMENT' | 'EXPENSE',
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

async function nextFinancePaymentDoc(prefix: string): Promise<string> {
  const adminClient = createServerAdminSupabaseClient();
  const { data, error } = await adminClient.rpc('next_finance_doc_number', {
    p_prefix: prefix,
    p_seq_name: 'finance_payment_seq',
    p_year: new Date().getUTCFullYear(),
  });
  if (error || !data) {
    throw mapPostgresError(error);
  }
  return String(data);
}

function toIsoDate(value: string | null | undefined): string {
  if (!value) {
    return new Date().toISOString().slice(0, 10);
  }
  return value.slice(0, 10);
}

export function createPhase6FinanceRouter(): Router {
  const router = Router();

  // --------------------------------------------------------------------------
  // 1. Admin-Configured Payment Methods
  // --------------------------------------------------------------------------
  router.get(
    '/payment-methods',
    requireAuthAndPermission(),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('payment_methods')
          .select('*')
          .order('is_system', { ascending: false })
          .order('code', { ascending: true });
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          paymentMethods: (data ?? []).map((row) => ({
            id: row.id,
            code: row.code,
            methodType: row.method_type,
            nameEn: row.name_en,
            nameKm: row.name_km,
            ledgerAccountCode: row.ledger_account_code,
            affectsCashSession: row.affects_cash_session,
            supportsUsd: row.supports_usd,
            supportsKhr: row.supports_khr,
            isSystem: row.is_system,
            isActive: row.is_active,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/payment-methods',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(paymentMethodCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: account } = await adminClient
          .from('ledger_accounts')
          .select('code')
          .eq('code', body.ledgerAccountCode)
          .eq('is_active', true)
          .maybeSingle();
        if (!account) {
          throw new AppError('NOT_FOUND', { message: 'Ledger account code not found.' });
        }

        const { data, error } = await adminClient
          .from('payment_methods')
          .insert({
            code: body.code.toUpperCase(),
            method_type: body.methodType,
            name_en: body.nameEn,
            name_km: body.nameKm,
            ledger_account_code: body.ledgerAccountCode,
            affects_cash_session: body.affectsCashSession,
            supports_usd: body.supportsUsd,
            supports_khr: body.supportsKhr,
            is_system: false,
            is_active: body.isActive,
            created_by: req.auth!.userId,
          })
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SETTINGS_CHANGE',
          event: 'PAYMENT_METHOD_CREATE',
          module: 'finance',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, paymentMethod: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/payment-methods/:id',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(paymentMethodUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient
          .from('payment_methods')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');

        const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (body.nameEn !== undefined) updates.name_en = body.nameEn;
        if (body.nameKm !== undefined) updates.name_km = body.nameKm;
        if (body.methodType !== undefined) updates.method_type = body.methodType;
        if (body.ledgerAccountCode !== undefined) updates.ledger_account_code = body.ledgerAccountCode;
        if (body.affectsCashSession !== undefined) updates.affects_cash_session = body.affectsCashSession;
        if (body.supportsUsd !== undefined) updates.supports_usd = body.supportsUsd;
        if (body.supportsKhr !== undefined) updates.supports_khr = body.supportsKhr;
        if (body.isActive !== undefined) updates.is_active = body.isActive;

        const { data, error } = await adminClient
          .from('payment_methods')
          .update(updates)
          .eq('id', id)
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SETTINGS_CHANGE',
          event: 'PAYMENT_METHOD_UPDATE',
          module: 'finance',
          recordId: id,
          beforeValue: existing,
          afterValue: data,
        });

        res.json({ ok: true, paymentMethod: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 2. Customer Debt & Aging Summary + Supplier Payables Summary
  // --------------------------------------------------------------------------
  router.get(
    '/finance/customer-debt',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['pos.access', 'reports.view']);
        const customerIdFilter =
          typeof req.query.customerId === 'string' && req.query.customerId.trim()
            ? requireUuid(req.query.customerId.trim())
            : null;
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: customers, error: custErr }, { data: openSales, error: salesErr }] =
          await Promise.all([
            adminClient
              .from('customers')
              .select('id, customer_code, customer_type, name_en, name_km, phone, credit_limit_usd, outstanding_balance_usd, is_active')
              .order('outstanding_balance_usd', { ascending: false }),
            adminClient
              .from('sales')
              .select('id, invoice_number, customer_id, status, currency_code, fx_rate_snapshot, total_usd, paid_usd, outstanding_usd, created_at')
              .in('status', ['PARTIAL_PAID', 'UNPAID', 'COD'])
              .gt('outstanding_usd', 0)
              .order('created_at', { ascending: true }),
          ]);

        if (custErr) throw mapPostgresError(custErr);
        if (salesErr) throw mapPostgresError(salesErr);

        const salesByCustomer = new Map<string, typeof openSales>();
        for (const s of openSales ?? []) {
          if (!s.customer_id) continue;
          const list = salesByCustomer.get(s.customer_id) ?? [];
          list.push(s);
          salesByCustomer.set(s.customer_id, list);
        }

        const filteredCustomers = (customers ?? [])
          .filter((c) => (!customerIdFilter ? true : c.id === customerIdFilter))
          .map((c) => {
            const invoices = salesByCustomer.get(c.id) ?? [];
            const aging = computeDebtAgingBuckets(
              invoices.map((inv) => ({
                outstandingUsd: Number(inv.outstanding_usd ?? 0),
                createdAt: inv.created_at,
              })),
            );
            const creditLimitUsd = Number(c.credit_limit_usd ?? 0);
            const outstandingBalanceUsd = Number(c.outstanding_balance_usd ?? 0);
            return {
              id: c.id,
              customerCode: c.customer_code,
              customerType: c.customer_type,
              nameEn: c.name_en,
              nameKm: c.name_km,
              phone: c.phone,
              creditLimitUsd,
              outstandingBalanceUsd,
              availableCreditUsd: round4(Math.max(0, creditLimitUsd - outstandingBalanceUsd)),
              aging,
              openInvoices: invoices.map((inv) => ({
                id: inv.id,
                invoiceNumber: inv.invoice_number,
                status: inv.status,
                currencyCode: inv.currency_code,
                fxRateSnapshot: Number(inv.fx_rate_snapshot ?? 4100),
                totalUsd: Number(inv.total_usd ?? 0),
                paidUsd: Number(inv.paid_usd ?? 0),
                outstandingUsd: Number(inv.outstanding_usd ?? 0),
                createdAt: inv.created_at,
              })),
            };
          });

        const overallAging = computeDebtAgingBuckets(
          (openSales ?? []).map((inv) => ({
            outstandingUsd: Number(inv.outstanding_usd ?? 0),
            createdAt: inv.created_at,
          })),
        );

        res.json({
          ok: true,
          overallAging,
          customers: filteredCustomers,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/finance/supplier-payables',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['purchases.view', 'reports.view']);
        const supplierIdFilter =
          typeof req.query.supplierId === 'string' && req.query.supplierId.trim()
            ? requireUuid(req.query.supplierId.trim())
            : null;
        const adminClient = createServerAdminSupabaseClient();

        const [
          { data: suppliers, error: supErr },
          { data: pos, error: poErr },
          { data: receipts, error: recErr },
          { data: receiptItems, error: riErr },
          { data: costAdjs, error: caErr },
          { data: purchaseReturns, error: prErr },
          { data: allocs, error: alErr },
        ] = await Promise.all([
          adminClient.from('suppliers').select('id, code, name_en, name_km, phone, payment_terms_days, is_active').order('name_en'),
          adminClient.from('purchase_orders').select('id, po_number, supplier_id, currency_code, fx_rate_snapshot'),
          adminClient.from('purchase_receipts').select('id, receipt_number, purchase_order_id, status, fx_rate_snapshot, confirmed_at, created_at').eq('status', 'CONFIRMED'),
          adminClient.from('purchase_receipt_items').select('id, receipt_id, received_qty_pcs, received_unit_cost_usd'),
          adminClient.from('post_receipt_cost_adjustments').select('receipt_item_id, received_qty_pcs, old_unit_cost_usd, new_unit_cost_usd, status').eq('status', 'APPROVED'),
          adminClient.from('purchase_returns').select('receipt_id, total_payable_reduction_usd'),
          adminClient.from('payment_allocations').select('purchase_receipt_id, allocated_usd, is_reversed').not('purchase_receipt_id', 'is', null).eq('is_reversed', false),
        ]);

        if (supErr) throw mapPostgresError(supErr);
        if (poErr) throw mapPostgresError(poErr);
        if (recErr) throw mapPostgresError(recErr);
        if (riErr) throw mapPostgresError(riErr);
        if (caErr) throw mapPostgresError(caErr);
        if (prErr) throw mapPostgresError(prErr);
        if (alErr) throw mapPostgresError(alErr);

        const poById = new Map((pos ?? []).map((p) => [p.id, p]));
        const itemReceiptMap = new Map<string, string>();
        const baseByReceipt = new Map<string, number>();

        for (const item of receiptItems ?? []) {
          itemReceiptMap.set(item.id, item.receipt_id);
          const cur = baseByReceipt.get(item.receipt_id) ?? 0;
          baseByReceipt.set(
            item.receipt_id,
            round4(cur + Number(item.received_qty_pcs) * Number(item.received_unit_cost_usd)),
          );
        }

        const adjByReceipt = new Map<string, number>();
        for (const adj of costAdjs ?? []) {
          const rId = itemReceiptMap.get(adj.receipt_item_id);
          if (!rId) continue;
          const delta =
            Number(adj.received_qty_pcs) *
            (Number(adj.new_unit_cost_usd) - Number(adj.old_unit_cost_usd));
          adjByReceipt.set(rId, round4((adjByReceipt.get(rId) ?? 0) + delta));
        }

        const retByReceipt = new Map<string, number>();
        for (const pr of purchaseReturns ?? []) {
          retByReceipt.set(
            pr.receipt_id,
            round4((retByReceipt.get(pr.receipt_id) ?? 0) + Number(pr.total_payable_reduction_usd ?? 0)),
          );
        }

        const paidByReceipt = new Map<string, number>();
        for (const al of allocs ?? []) {
          if (!al.purchase_receipt_id) continue;
          paidByReceipt.set(
            al.purchase_receipt_id,
            round4((paidByReceipt.get(al.purchase_receipt_id) ?? 0) + Number(al.allocated_usd ?? 0)),
          );
        }

        const receiptsBySupplier = new Map<string, Array<Record<string, unknown>>>();
        for (const rec of receipts ?? []) {
          const po = poById.get(rec.purchase_order_id);
          if (!po) continue;
          const baseUsd = baseByReceipt.get(rec.id) ?? 0;
          const adjUsd = adjByReceipt.get(rec.id) ?? 0;
          const retUsd = retByReceipt.get(rec.id) ?? 0;
          const paidUsd = paidByReceipt.get(rec.id) ?? 0;
          const totalPayableUsd = round4(Math.max(0, baseUsd + adjUsd - retUsd));
          const outstandingUsd = round4(Math.max(0, totalPayableUsd - paidUsd));

          const list = receiptsBySupplier.get(po.supplier_id) ?? [];
          list.push({
            id: rec.id,
            receiptNumber: rec.receipt_number,
            poNumber: po.po_number,
            currencyCode: po.currency_code,
            fxRateSnapshot: Number(rec.fx_rate_snapshot ?? 4100),
            totalPayableUsd,
            paidUsd,
            outstandingUsd,
            confirmedAt: rec.confirmed_at ?? rec.created_at,
          });
          receiptsBySupplier.set(po.supplier_id, list);
        }

        const result = (suppliers ?? [])
          .filter((s) => (!supplierIdFilter ? true : s.id === supplierIdFilter))
          .map((s) => {
            const supReceipts = receiptsBySupplier.get(s.id) ?? [];
            const totalPayableUsd = round4(
              supReceipts.reduce((sum, r) => sum + Number(r.totalPayableUsd ?? 0), 0),
            );
            const totalPaidUsd = round4(
              supReceipts.reduce((sum, r) => sum + Number(r.paidUsd ?? 0), 0),
            );
            const outstandingBalanceUsd = round4(
              supReceipts.reduce((sum, r) => sum + Number(r.outstandingUsd ?? 0), 0),
            );
            return {
              id: s.id,
              code: s.code,
              nameEn: s.name_en,
              nameKm: s.name_km,
              phone: s.phone,
              paymentTermsDays: s.payment_terms_days,
              totalPayableUsd,
              totalPaidUsd,
              outstandingBalanceUsd,
              openReceipts: supReceipts.filter((r) => Number(r.outstandingUsd ?? 0) > 0.001),
            };
          });

        res.json({ ok: true, suppliers: result });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/finance/shipping-payables',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['purchases.view', 'reports.view']);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('purchase_shipments')
          .select(
            'id, tracking_number, delivery_status, currency_code, fx_rate_snapshot, shop_share_usd, paid_usd, purchase_orders(po_number), shipping_providers(name_en, name_km)',
          )
          .neq('delivery_status', 'CANCELLED')
          .gt('shop_share_usd', 0)
          .order('created_at', { ascending: false });
        if (error) throw mapPostgresError(error);

        const shipments = (data ?? [])
          .map((row) => {
            const shopShareUsd = Number(row.shop_share_usd ?? 0);
            const paidUsd = Number(row.paid_usd ?? 0);
            const outstandingUsd = round4(Math.max(0, shopShareUsd - paidUsd));
            const poRel = row.purchase_orders as { po_number?: string } | { po_number?: string }[] | null;
            const provRel = row.shipping_providers as
              | { name_en?: string; name_km?: string }
              | { name_en?: string; name_km?: string }[]
              | null;
            const poObj = Array.isArray(poRel) ? poRel[0] : poRel;
            const provObj = Array.isArray(provRel) ? provRel[0] : provRel;
            return {
              id: row.id,
              trackingNumber: row.tracking_number,
              poNumber: poObj?.po_number ?? '—',
              providerNameEn: provObj?.name_en ?? 'Carrier',
              providerNameKm: provObj?.name_km ?? 'ក្រុមហ៊ុនដឹកជញ្ជូន',
              deliveryStatus: row.delivery_status,
              currencyCode: row.currency_code,
              shopShareUsd,
              paidUsd,
              outstandingUsd,
            };
          })
          .filter((s) => s.outstandingUsd > 0.001);

        res.json({ ok: true, shipments });
      } catch (err) {
        next(err);
      }
    },
  );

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
          p_payment_date: toIsoDate(body.paymentDate),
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

  // --------------------------------------------------------------------------
  // 4. Expense Categories & Expenses (Separate Approval vs Payment)
  // --------------------------------------------------------------------------
  router.get(
    '/expense-categories',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['expenses.create', 'expenses.approve', 'reports.view']);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('expense_categories')
          .select('*')
          .order('code', { ascending: true });
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          categories: (data ?? []).map((row) => ({
            id: row.id,
            code: row.code,
            nameEn: row.name_en,
            nameKm: row.name_km,
            ledgerAccountCode: row.ledger_account_code,
            description: row.description,
            isActive: row.is_active,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expense-categories',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['settings.manage', 'expenses.approve']);
        if (!req.auth!.effectivePermissions.includes('expenses.approve')) {
          assertAal2IfEnforced(req);
        }
        const body = parseWithAppError(expenseCategoryCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: acct } = await adminClient
          .from('ledger_accounts')
          .select('code')
          .eq('code', body.ledgerAccountCode)
          .eq('is_active', true)
          .maybeSingle();
        if (!acct) {
          throw new AppError('NOT_FOUND', { message: 'Ledger account code not found.' });
        }

        const { data, error } = await adminClient
          .from('expense_categories')
          .insert({
            code: body.code.toUpperCase(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            ledger_account_code: body.ledgerAccountCode,
            description: body.description || null,
            is_active: body.isActive,
            created_by: req.auth!.userId,
          })
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'CREATE',
          event: 'EXPENSE_CATEGORY_CREATE',
          module: 'expenses',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, category: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/expenses',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        assertAnyPermission(req, ['expenses.create', 'expenses.approve', 'reports.view']);
        const status = typeof req.query.status === 'string' ? req.query.status : '';
        const adminClient = createServerAdminSupabaseClient();

        let query = adminClient
          .from('expenses')
          .select('*, expense_categories(code, name_en, name_km, ledger_account_code)')
          .order('expense_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(150);

        if (status) query = query.eq('status', status);

        const { data, error } = await query;
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          expenses: (data ?? []).map((row) => {
            const catRel = row.expense_categories as
              | { code?: string; name_en?: string; name_km?: string; ledger_account_code?: string }
              | null;
            return {
              id: row.id,
              expenseNumber: row.expense_number,
              categoryId: row.category_id,
              categoryNameEn: catRel?.name_en ?? '—',
              categoryNameKm: catRel?.name_km ?? '—',
              titleEn: row.title_en,
              titleKm: row.title_km,
              expenseDate: row.expense_date,
              vendorName: row.vendor_name,
              currencyCode: row.currency_code,
              fxRateSnapshot: Number(row.fx_rate_snapshot ?? 4100),
              amountOriginal: Number(row.amount_original ?? 0),
              amountUsd: Number(row.amount_usd ?? 0),
              paidUsd: Number(row.paid_usd ?? 0),
              outstandingUsd: Number(row.outstanding_usd ?? 0),
              status: row.status,
              evidenceUrl: row.evidence_url,
              notes: row.notes,
              requestedBy: row.requested_by,
              approvedBy: row.approved_by,
              approvedAt: row.approved_at,
              rejectionReason: row.rejection_reason,
              createdAt: row.created_at,
            };
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expenses',
    requireAuthAndPermission('expenses.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(expenseCreateSchema, req.body);
        const settings = await getActiveStoreSettings();
        const fx = settings.fxRateUsdToKhr;
        const converted = convertTenderToUsd(
          { currencyCode: body.currencyCode as CurrencyCode, amountOriginal: body.amountOriginal },
          fx,
        );
        const expenseNumber = await nextSequenceDoc('EXPENSE');
        const adminClient = createServerAdminSupabaseClient();

        const { data: cat } = await adminClient
          .from('expense_categories')
          .select('id, is_active')
          .eq('id', body.categoryId)
          .maybeSingle();
        if (!cat || !cat.is_active) {
          throw new AppError('NOT_FOUND', { message: 'Active expense category not found.' });
        }

        const { data, error } = await adminClient
          .from('expenses')
          .insert({
            expense_number: expenseNumber,
            category_id: body.categoryId,
            title_en: body.titleEn,
            title_km: body.titleKm,
            expense_date: toIsoDate(body.expenseDate),
            vendor_name: body.vendorName || null,
            currency_code: converted.currencyCode,
            fx_rate_snapshot: fx,
            amount_original: converted.amountOriginal,
            amount_usd: converted.amountUsd,
            paid_usd: 0,
            outstanding_usd: converted.amountUsd,
            status: body.submitImmediately ? 'SUBMITTED' : 'DRAFT',
            evidence_url: body.evidenceUrl || null,
            notes: body.notes || null,
            requested_by: req.auth!.userId,
            submitted_at: body.submitImmediately ? new Date().toISOString() : null,
          })
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        let finalExpense = data;
        let autoApproved = false;
        let journalId: unknown = null;

        const withinAdminSelfApprovalLimit =
          settings.selfApprovalThresholdUsd === null ||
          converted.amountUsd <= settings.selfApprovalThresholdUsd + 0.0001;

        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        if (
          body.submitImmediately &&
          req.auth!.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          const { data: approvedJournalId, error: appErr } = await adminClient.rpc(
            'approve_expense_atomic',
            {
              p_expense_id: data.id,
              p_actor_user_id: req.auth!.userId,
            },
          );
          if (appErr) {
            await adminClient.from('expenses').delete().eq('id', data.id);
            throw mapPostgresError(appErr);
          }
          journalId = approvedJournalId;
          autoApproved = true;

          const { data: refreshedExp } = await adminClient
            .from('expenses')
            .select('*')
            .eq('id', data.id)
            .maybeSingle();
          finalExpense = refreshedExp ?? { ...data, status: 'APPROVED' };

          await writeFinanceAudit({
            actorUserId: req.auth!.userId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'CREATE',
            event: 'EXPENSE_CREATE',
            module: 'expenses',
            recordId: data.id,
            afterValue: finalExpense,
          });
          await writeFinanceAudit({
            actorUserId: req.auth!.userId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'EXPENSE_APPROVAL',
            event: 'EXPENSE_APPROVED',
            module: 'expenses',
            recordId: data.id,
            afterValue: { journalId, status: 'APPROVED', adminAutoApproved: true },
          });
        } else {
          await writeFinanceAudit({
            actorUserId: req.auth!.userId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'CREATE',
            event: 'EXPENSE_CREATE',
            module: 'expenses',
            recordId: data.id,
            afterValue: data,
          });
        }

        res.status(201).json({ ok: true, expense: finalExpense, autoApproved, journalId });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expenses/:id/submit',
    requireAuthAndPermission('expenses.create'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const { data: exp } = await adminClient.from('expenses').select('*').eq('id', id).maybeSingle();
        if (!exp) throw new AppError('NOT_FOUND');
        if (exp.status !== 'DRAFT') {
          throw new AppError('VALIDATION_FAILED', { message: 'Only DRAFT expenses can be submitted.' });
        }

        const { data, error } = await adminClient
          .from('expenses')
          .update({
            status: 'SUBMITTED',
            submitted_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        let finalExpense = data;
        let autoApproved = false;
        let journalId: unknown = null;

        const { selfApprovalThresholdUsd } = await getActiveStoreSettings();
        const withinAdminSelfApprovalLimit =
          selfApprovalThresholdUsd === null ||
          Number(exp.amount_usd ?? 0) <= selfApprovalThresholdUsd + 0.0001;

        const canAutoApproveWithMfa = !isAdminMfaEnforced() || req.auth!.aal === 'aal2';
        if (
          req.auth!.profile.roleKey === 'admin' &&
          withinAdminSelfApprovalLimit &&
          canAutoApproveWithMfa
        ) {
          const { data: approvedJournalId, error: appErr } = await adminClient.rpc(
            'approve_expense_atomic',
            {
              p_expense_id: id,
              p_actor_user_id: req.auth!.userId,
            },
          );
          if (appErr) throw mapPostgresError(appErr);
          journalId = approvedJournalId;
          autoApproved = true;

          const { data: refreshedExp } = await adminClient
            .from('expenses')
            .select('*')
            .eq('id', id)
            .maybeSingle();
          finalExpense = refreshedExp ?? { ...data, status: 'APPROVED' };

          await writeFinanceAudit({
            actorUserId: req.auth!.userId,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
            action: 'EXPENSE_APPROVAL',
            event: 'EXPENSE_APPROVED',
            module: 'expenses',
            recordId: id,
            afterValue: { journalId, status: 'APPROVED', adminAutoApproved: true },
          });
        }

        res.json({ ok: true, expense: finalExpense, autoApproved, journalId });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expenses/:id/approve',
    requireAuthAndPermission('expenses.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: exp }, { selfApprovalThresholdUsd }] = await Promise.all([
          adminClient
            .from('expenses')
            .select('id, requested_by, amount_usd')
            .eq('id', id)
            .maybeSingle(),
          getActiveStoreSettings(),
        ]);
        if (exp) {
          if (exp.requested_by === req.auth!.userId && req.auth!.profile.roleKey === 'admin') {
            assertAal2IfEnforced(req);
          }
          assertSelfApprovalThresholdAllowed({
            requesterId: exp.requested_by,
            approverId: req.auth!.userId,
            approverRoleKey: req.auth!.profile.roleKey,
            amountUsd: Number(exp.amount_usd ?? 0),
            thresholdUsd: selfApprovalThresholdUsd,
          });
        }

        const { data: journalId, error } = await adminClient.rpc('approve_expense_atomic', {
          p_expense_id: id,
          p_actor_user_id: req.auth!.userId,
        });
        if (error) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'EXPENSE_APPROVAL',
          event: 'EXPENSE_APPROVED',
          module: 'expenses',
          recordId: id,
          afterValue: { journalId, status: 'APPROVED' },
        });

        res.json({ ok: true, expenseId: id, journalId });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/expenses/:id/reject',
    requireAuthAndPermission('expenses.approve'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(expenseRejectSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: exp } = await adminClient.from('expenses').select('*').eq('id', id).maybeSingle();
        if (!exp) throw new AppError('NOT_FOUND');
        if (exp.requested_by === req.auth!.userId && req.auth!.profile.roleKey !== 'admin') {
          throw new AppError('SELF_APPROVAL_FORBIDDEN');
        }
        if (exp.status !== 'DRAFT' && exp.status !== 'SUBMITTED') {
          throw new AppError('VALIDATION_FAILED', { message: 'Only pending expenses can be rejected.' });
        }

        const { data, error } = await adminClient
          .from('expenses')
          .update({
            status: 'REJECTED',
            rejected_by: req.auth!.userId,
            rejected_at: new Date().toISOString(),
            rejection_reason: body.reason,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .single();
        if (error) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'EXPENSE_APPROVAL',
          event: 'EXPENSE_REJECTED',
          module: 'expenses',
          recordId: id,
          afterValue: { status: 'REJECTED', reason: body.reason },
        });

        res.json({ ok: true, expense: data });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 5. Financial Ledger (Accounts, Periods, Journal Entries, Sync & P&L)
  // --------------------------------------------------------------------------
  router.get(
    '/ledger/accounts',
    requireAuthAndPermission('reports.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: accounts, error: accErr }, { data: lines, error: lineErr }] =
          await Promise.all([
            adminClient.from('ledger_accounts').select('*').order('code', { ascending: true }),
            adminClient.from('journal_lines').select('account_code, debit_usd, credit_usd'),
          ]);

        if (accErr) throw mapPostgresError(accErr);
        if (lineErr) throw mapPostgresError(lineErr);

        const totals = new Map<string, { debit: number; credit: number }>();
        for (const l of lines ?? []) {
          const cur = totals.get(l.account_code) ?? { debit: 0, credit: 0 };
          totals.set(l.account_code, {
            debit: round4(cur.debit + Number(l.debit_usd ?? 0)),
            credit: round4(cur.credit + Number(l.credit_usd ?? 0)),
          });
        }

        res.json({
          ok: true,
          accounts: (accounts ?? []).map((a) => {
            const t = totals.get(a.code) ?? { debit: 0, credit: 0 };
            const balanceUsd =
              a.normal_balance === 'DEBIT'
                ? round4(t.debit - t.credit)
                : round4(t.credit - t.debit);
            return {
              id: a.id,
              code: a.code,
              nameEn: a.name_en,
              nameKm: a.name_km,
              accountType: a.account_type,
              normalBalance: a.normal_balance,
              description: a.description,
              isSystem: a.is_system,
              isActive: a.is_active,
              totalDebitUsd: t.debit,
              totalCreditUsd: t.credit,
              balanceUsd,
            };
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/ledger/accounts',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(ledgerAccountCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('ledger_accounts')
          .insert({
            code: body.code.trim(),
            name_en: body.nameEn,
            name_km: body.nameKm,
            account_type: body.accountType,
            normal_balance: body.normalBalance,
            description: body.description || null,
            is_system: false,
            is_active: true,
          })
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'CREATE',
          event: 'LEDGER_ACCOUNT_CREATE',
          module: 'ledger',
          recordId: data.id,
          afterValue: data,
        });

        res.status(201).json({ ok: true, account: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/ledger/periods',
    requireAuthAndPermission('reports.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('financial_periods')
          .select('*')
          .order('period_year', { ascending: false })
          .order('period_month', { ascending: true });
        if (error) throw mapPostgresError(error);

        res.json({
          ok: true,
          periods: (data ?? []).map((p) => ({
            id: p.id,
            periodCode: p.period_code,
            periodYear: p.period_year,
            periodMonth: p.period_month,
            startDate: p.start_date,
            endDate: p.end_date,
            status: p.status,
            closedBy: p.closed_by,
            closedAt: p.closed_at,
            notes: p.notes,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/ledger/periods/:id',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(financialPeriodStatusSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing } = await adminClient
          .from('financial_periods')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (!existing) throw new AppError('NOT_FOUND');

        const { data, error } = await adminClient
          .from('financial_periods')
          .update({
            status: body.status,
            closed_by: body.status === 'CLOSED' ? req.auth!.userId : null,
            closed_at: body.status === 'CLOSED' ? new Date().toISOString() : null,
            notes: body.notes || existing.notes,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select('*')
          .single();
        if (error || !data) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'SETTINGS_CHANGE',
          event: `FINANCIAL_PERIOD_${body.status}`,
          module: 'ledger',
          recordId: id,
          beforeValue: { status: existing.status },
          afterValue: { status: data.status },
        });

        res.json({ ok: true, period: data });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/ledger/entries',
    requireAuthAndPermission('reports.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const sourceType = typeof req.query.sourceType === 'string' ? req.query.sourceType : '';
        const adminClient = createServerAdminSupabaseClient();

        let query = adminClient
          .from('journal_entries')
          .select('*, journal_lines(*, ledger_accounts(name_en, name_km))')
          .order('entry_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(100);

        if (sourceType) {
          query = query.eq('source_type', sourceType);
        }

        const { data, error } = await query;
        if (error) throw mapPostgresError(error);

        res.json({ ok: true, entries: data ?? [] });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/ledger/entries',
    requireAuthAndPermission('settings.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(manualJournalCreateSchema, req.body);
        const check = validateJournalBalance(
          body.lines.map((l) => ({
            accountCode: l.accountCode,
            debitUsd: l.debitUsd,
            creditUsd: l.creditUsd,
          })),
        );
        if (!check.balanced) {
          throw new AppError('UNBALANCED_JOURNAL_ENTRY', {
            message: check.reason ?? 'Total debit must equal total credit.',
          });
        }

        const settings = await getActiveStoreSettings();
        const dedupeKey = `MANUAL:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
        const adminClient = createServerAdminSupabaseClient();

        const { data: entryId, error } = await adminClient.rpc('post_balanced_journal_entry', {
          p_source_type: 'MANUAL_ADJUSTMENT',
          p_dedupe_key: dedupeKey,
          p_entry_date: toIsoDate(body.entryDate),
          p_reference_number: body.referenceNumber || '',
          p_description: body.description,
          p_original_currency: body.originalCurrency,
          p_fx_rate_snapshot: settings.fxRateUsdToKhr,
          p_lines: body.lines.map((l) => ({
            accountCode: l.accountCode,
            debitUsd: l.debitUsd,
            creditUsd: l.creditUsd,
            originalCurrency: body.originalCurrency,
            originalAmount: Math.max(l.debitUsd, l.creditUsd),
            memo: l.memo ?? '',
          })),
          p_actor_user_id: req.auth!.userId,
          p_refs: {},
        });
        if (error || !entryId) throw mapPostgresError(error);

        await writeFinanceAudit({
          actorUserId: req.auth!.userId,
          actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          action: 'CREATE',
          event: 'MANUAL_JOURNAL_ENTRY',
          module: 'ledger',
          recordId: String(entryId),
          afterValue: { totalDebitUsd: check.totalDebitUsd, description: body.description },
        });

        res.status(201).json({ ok: true, entryId });
      } catch (err) {
        next(err);
      }
    },
  );

  // Idempotent Sync of all operational transactions (Sales, Returns, Voids, Purchases, Shipping, Charges, Cost Adj, Stock Adj, Damaged/Lost, Recovery)
  router.post(
    '/ledger/sync-postings',
    requireAuthAndPermission('reports.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const SYNC_RPC_CONCURRENCY = 5;
        const MAX_REPORTED_FAILURES = 50;

        const [
          existingKeys,
          sales,
          saleItems,
          salePayments,
          salesReturns,
          salesReturnItems,
          voidReqs,
          receipts,
          receiptItems,
          purchaseReturns,
          purchaseReturnItems,
          shipments,
          addCharges,
          costAdjs,
          stockAdjs,
          stockAdjItems,
          damagedLost,
          lostRecoveries,
        ] = await Promise.all([
          fetchAllPaginated((from, to) =>
            adminClient
              .from('journal_entries')
              .select('id, dedupe_key')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('sales')
              .select('id, invoice_number, status, currency_code, fx_rate_snapshot, total_usd, created_at')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('sale_items')
              .select('id, sale_id, quantity_pcs, cost_wac_usd_snapshot, returned_qty_pcs')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('sale_payments')
              .select('id, sale_id, payment_method, amount_usd, currency_code, amount_original')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('sales_returns')
              .select('id, return_number, sale_id, fx_rate_snapshot, total_refund_usd, total_debt_reduction_usd, created_at')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('sales_return_items')
              .select('id, sales_return_id, stock_condition, quantity_pcs, original_cost_wac_usd_snapshot')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('sale_void_requests')
              .select('id, void_number, sale_id, status, approved_at, created_at')
              .eq('status', 'APPROVED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_receipts')
              .select('id, receipt_number, status, fx_rate_snapshot, confirmed_at, created_at')
              .eq('status', 'CONFIRMED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_receipt_items')
              .select('id, receipt_id, received_qty_pcs, received_unit_cost_usd, allocated_shipping_usd, allocated_additional_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_returns')
              .select('id, return_number, fx_rate_snapshot, total_refund_usd, total_payable_reduction_usd, created_at')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_return_items')
              .select('id, purchase_return_id, quantity_pcs, original_unit_cost_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_shipments')
              .select('id, tracking_number, delivery_status, currency_code, fx_rate_snapshot, shop_share_usd, allocated_to_receipts_usd, created_at')
              .neq('delivery_status', 'CANCELLED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_additional_charges')
              .select('id, charge_type, description, currency_code, fx_rate_snapshot, amount_original, amount_usd, include_in_inventory_cost, created_at')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('post_receipt_cost_adjustments')
              .select('id, adjustment_number, status, remaining_inventory_impact_usd, sold_cogs_impact_usd, approved_at, created_at')
              .eq('status', 'APPROVED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('stock_adjustments')
              .select('id, adjustment_number, adjustment_kind, status, fx_rate_snapshot, posted_at, created_at')
              .in('status', ['APPROVED', 'AUTO_APPROVED'])
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('stock_adjustment_items')
              .select('id, adjustment_id, quantity_delta_pcs, unit_cost_usd_snapshot, line_total_usd, financial_treatment')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('damaged_lost_records')
              .select('id, record_number, record_type, quantity_pcs, unit_cost_usd_snapshot, fx_rate_snapshot, created_at')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('lost_stock_recoveries')
              .select('id, damaged_lost_id, quantity_pcs, restored_cost_usd_snapshot, status, approved_at, created_at')
              .eq('status', 'APPROVED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
        ]);

        const postedSet = new Set(existingKeys.map((k) => k.dedupe_key));
        const queuedSet = new Set<string>();
        let createdCount = 0;
        let skippedUnbalancedCount = 0;
        let failedCount = 0;
        const failures: Array<{
          dedupeKey: string;
          sourceType: string;
          referenceNumber: string;
          reason: string;
          kind: 'UNBALANCED' | 'RPC_ERROR';
        }> = [];

        interface PendingJournalPayload {
          sourceType: string;
          dedupeKey: string;
          entryDate: string;
          referenceNumber: string;
          description: string;
          originalCurrency: CurrencyCode;
          fxRateSnapshot: number;
          lines: Array<{
            accountCode: string;
            debitUsd: number;
            creditUsd: number;
            originalCurrency?: CurrencyCode;
            originalAmount?: number;
            memo?: string;
          }>;
          refs?: Record<string, string>;
        }

        const pendingQueue: Array<{
          payload: PendingJournalPayload;
          cleanLines: Array<{
            accountCode: string;
            debitUsd: number;
            creditUsd: number;
            originalCurrency: CurrencyCode;
            originalAmount: number;
            memo: string;
          }>;
        }> = [];

        const enqueuePosting = (payload: PendingJournalPayload) => {
          if (postedSet.has(payload.dedupeKey) || queuedSet.has(payload.dedupeKey)) return;
          const cleanLines = payload.lines
            .map((l) => ({
              accountCode: l.accountCode,
              debitUsd: round4(l.debitUsd),
              creditUsd: round4(l.creditUsd),
              originalCurrency: l.originalCurrency ?? payload.originalCurrency,
              originalAmount: round4(l.originalAmount ?? Math.max(l.debitUsd, l.creditUsd)),
              memo: l.memo ?? '',
            }))
            .filter((l) => l.debitUsd > 0 || l.creditUsd > 0);

          if (cleanLines.length === 0) return;

          const check = validateJournalBalance(cleanLines);
          if (!check.balanced) {
            skippedUnbalancedCount += 1;
            if (failures.length < MAX_REPORTED_FAILURES) {
              failures.push({
                dedupeKey: payload.dedupeKey,
                sourceType: payload.sourceType,
                referenceNumber: payload.referenceNumber,
                reason: check.reason ?? 'Journal entry is unbalanced.',
                kind: 'UNBALANCED',
              });
            }
            return;
          }

          queuedSet.add(payload.dedupeKey);
          pendingQueue.push({ payload, cleanLines });
        };

        // 1. Sales (Revenue + Initial Checkout Receipts/AR + Historical COGS)
        const itemsBySale = new Map<string, typeof saleItems>();
        for (const it of saleItems) {
          const list = itemsBySale.get(it.sale_id) ?? [];
          list.push(it);
          itemsBySale.set(it.sale_id, list);
        }
        const payBySale = new Map<string, typeof salePayments>();
        for (const sp of salePayments) {
          const list = payBySale.get(sp.sale_id) ?? [];
          list.push(sp);
          payBySale.set(sp.sale_id, list);
        }
        const saleById = new Map(sales.map((s) => [s.id, s]));

        for (const sale of sales) {
          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          const totalUsd = Number(sale.total_usd ?? 0);
          const initialPays = payBySale.get(sale.id) ?? [];
          let initialPaidSum = 0;

          for (const sp of initialPays) {
            const amt = round4(Number(sp.amount_usd ?? 0));
            if (amt <= 0) continue;
            initialPaidSum = round4(initialPaidSum + amt);
            lines.push({
              accountCode: sp.payment_method === 'CASH' ? '1010' : '1020',
              debitUsd: amt,
              creditUsd: 0,
              memo: `Checkout ${sp.payment_method}`,
            });
          }

          const arPortion = round4(Math.max(0, totalUsd - initialPaidSum));
          if (arPortion > 0.001) {
            lines.push({
              accountCode: '1100',
              debitUsd: arPortion,
              creditUsd: 0,
              memo: `Customer credit on ${sale.invoice_number}`,
            });
          }
          if (totalUsd > 0) {
            lines.push({
              accountCode: '4010',
              debitUsd: 0,
              creditUsd: round4(initialPaidSum + arPortion),
              memo: `Sales revenue ${sale.invoice_number}`,
            });
          }

          const cogsTotal = round4(
            (itemsBySale.get(sale.id) ?? []).reduce(
              (sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0),
              0,
            ),
          );
          if (cogsTotal > 0) {
            lines.push(
              { accountCode: '5010', debitUsd: cogsTotal, creditUsd: 0, memo: `COGS ${sale.invoice_number}` },
              { accountCode: '1200', debitUsd: 0, creditUsd: cogsTotal, memo: `Inventory out ${sale.invoice_number}` },
            );
          }

          enqueuePosting({
            sourceType: 'SALE',
            dedupeKey: `SALE:${sale.id}`,
            entryDate: toIsoDate(sale.created_at),
            referenceNumber: sale.invoice_number,
            description: `POS Sale ${sale.invoice_number}`,
            originalCurrency: (sale.currency_code as CurrencyCode) ?? 'USD',
            fxRateSnapshot: Number(sale.fx_rate_snapshot ?? 4100),
            lines,
            refs: { saleId: sale.id },
          });
        }

        // 2. Sales Returns
        const sriByReturn = new Map<string, typeof salesReturnItems>();
        for (const sri of salesReturnItems) {
          const list = sriByReturn.get(sri.sales_return_id) ?? [];
          list.push(sri);
          sriByReturn.set(sri.sales_return_id, list);
        }

        for (const sr of salesReturns) {
          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          const refundUsd = round4(Number(sr.total_refund_usd ?? 0));
          const debtRedUsd = round4(Number(sr.total_debt_reduction_usd ?? 0));
          const totalRevReduction = round4(refundUsd + debtRedUsd);

          if (totalRevReduction > 0) {
            lines.push({ accountCode: '4020', debitUsd: totalRevReduction, creditUsd: 0, memo: sr.return_number });
            if (refundUsd > 0) {
              lines.push({ accountCode: '1010', debitUsd: 0, creditUsd: refundUsd, memo: 'Cash refund' });
            }
            if (debtRedUsd > 0) {
              lines.push({ accountCode: '1100', debitUsd: 0, creditUsd: debtRedUsd, memo: 'AR reduction' });
            }
          }

          for (const it of sriByReturn.get(sr.id) ?? []) {
            const costUsd = round4(Number(it.quantity_pcs) * Number(it.original_cost_wac_usd_snapshot ?? 0));
            if (costUsd <= 0) continue;
            lines.push(
              {
                accountCode: it.stock_condition === 'DAMAGED' ? '6020' : '1200',
                debitUsd: costUsd,
                creditUsd: 0,
                memo: `Return condition ${it.stock_condition}`,
              },
              { accountCode: '5010', debitUsd: 0, creditUsd: costUsd, memo: 'COGS reversal on return' },
            );
          }

          enqueuePosting({
            sourceType: 'SALES_RETURN',
            dedupeKey: `SALES_RETURN:${sr.id}`,
            entryDate: toIsoDate(sr.created_at),
            referenceNumber: sr.return_number,
            description: `Sales Return ${sr.return_number}`,
            originalCurrency: 'USD',
            fxRateSnapshot: Number(sr.fx_rate_snapshot ?? 4100),
            lines,
            refs: { salesReturnId: sr.id },
          });
        }

        // 3. Sale Voids
        for (const vr of voidReqs) {
          const sale = saleById.get(vr.sale_id);
          if (!sale) continue;
          const totalUsd = round4(Number(sale.total_usd ?? 0));
          const paidUsd = round4((payBySale.get(sale.id) ?? []).reduce((s, p) => s + Number(p.amount_usd ?? 0), 0));
          const arUsd = round4(Math.max(0, totalUsd - paidUsd));
          const unreturnedCost = round4(
            (itemsBySale.get(sale.id) ?? []).reduce(
              (sum, it) =>
                sum +
                Math.max(0, Number(it.quantity_pcs) - Number(it.returned_qty_pcs ?? 0)) *
                  Number(it.cost_wac_usd_snapshot ?? 0),
              0,
            ),
          );

          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          if (totalUsd > 0) {
            lines.push({ accountCode: '4010', debitUsd: totalUsd, creditUsd: 0, memo: `Void ${sale.invoice_number}` });
            if (paidUsd > 0) {
              lines.push({ accountCode: '1010', debitUsd: 0, creditUsd: Math.min(paidUsd, totalUsd), memo: 'Void refund' });
            }
            if (arUsd > 0) {
              lines.push({ accountCode: '1100', debitUsd: 0, creditUsd: arUsd, memo: 'Void AR reversal' });
            }
          }
          if (unreturnedCost > 0) {
            lines.push(
              { accountCode: '1200', debitUsd: unreturnedCost, creditUsd: 0, memo: 'Inventory restored' },
              { accountCode: '5010', debitUsd: 0, creditUsd: unreturnedCost, memo: 'COGS reversed' },
            );
          }

          enqueuePosting({
            sourceType: 'SALE_VOID',
            dedupeKey: `SALE_VOID:${vr.id}`,
            entryDate: toIsoDate(vr.approved_at ?? vr.created_at),
            referenceNumber: vr.void_number,
            description: `Void Approval ${vr.void_number} (${sale.invoice_number})`,
            originalCurrency: (sale.currency_code as CurrencyCode) ?? 'USD',
            fxRateSnapshot: Number(sale.fx_rate_snapshot ?? 4100),
            lines,
            refs: { saleVoidRequestId: vr.id, saleId: sale.id },
          });
        }

        // 4. Confirmed Purchase Receipts (Inventory + AP + Shipping Clearing + Additional Clearing)
        const recItemsByRec = new Map<string, typeof receiptItems>();
        for (const ri of receiptItems) {
          const list = recItemsByRec.get(ri.receipt_id) ?? [];
          list.push(ri);
          recItemsByRec.set(ri.receipt_id, list);
        }

        for (const rec of receipts) {
          const items = recItemsByRec.get(rec.id) ?? [];
          const baseTotal = round4(
            items.reduce((s, it) => s + Number(it.received_qty_pcs) * Number(it.received_unit_cost_usd), 0),
          );
          const shipTotal = round4(items.reduce((s, it) => s + Number(it.allocated_shipping_usd ?? 0), 0));
          const addTotal = round4(items.reduce((s, it) => s + Number(it.allocated_additional_usd ?? 0), 0));
          const invTotal = round4(baseTotal + shipTotal + addTotal);

          if (invTotal <= 0) continue;
          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [
            { accountCode: '1200', debitUsd: invTotal, creditUsd: 0, memo: `Inventory received ${rec.receipt_number}` },
          ];
          if (baseTotal > 0) {
            lines.push({ accountCode: '2010', debitUsd: 0, creditUsd: baseTotal, memo: `Supplier payable ${rec.receipt_number}` });
          }
          if (shipTotal > 0) {
            lines.push({ accountCode: '2020', debitUsd: 0, creditUsd: shipTotal, memo: 'Allocated shipping' });
          }
          if (addTotal > 0) {
            lines.push({ accountCode: '2040', debitUsd: 0, creditUsd: addTotal, memo: 'Allocated extra cost' });
          }

          enqueuePosting({
            sourceType: 'PURCHASE_RECEIPT',
            dedupeKey: `PURCHASE_RECEIPT:${rec.id}`,
            entryDate: toIsoDate(rec.confirmed_at ?? rec.created_at),
            referenceNumber: rec.receipt_number,
            description: `Purchase Receipt ${rec.receipt_number}`,
            originalCurrency: 'USD',
            fxRateSnapshot: Number(rec.fx_rate_snapshot ?? 4100),
            lines,
            refs: { purchaseReceiptId: rec.id },
          });
        }

        // 5. Purchase Returns
        const priByRet = new Map<string, typeof purchaseReturnItems>();
        for (const pri of purchaseReturnItems) {
          const list = priByRet.get(pri.purchase_return_id) ?? [];
          list.push(pri);
          priByRet.set(pri.purchase_return_id, list);
        }

        for (const pr of purchaseReturns) {
          const refundUsd = round4(Number(pr.total_refund_usd ?? 0));
          const payRedUsd = round4(Number(pr.total_payable_reduction_usd ?? 0));
          const invRemoved = round4(
            (priByRet.get(pr.id) ?? []).reduce(
              (s, it) => s + Number(it.quantity_pcs) * Number(it.original_unit_cost_usd ?? 0),
              0,
            ),
          );
          const totalDebit = round4(refundUsd + payRedUsd);
          if (totalDebit <= 0 && invRemoved <= 0) continue;

          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          if (payRedUsd > 0) lines.push({ accountCode: '2010', debitUsd: payRedUsd, creditUsd: 0, memo: pr.return_number });
          if (refundUsd > 0) lines.push({ accountCode: '1010', debitUsd: refundUsd, creditUsd: 0, memo: 'Supplier cash refund' });
          if (invRemoved > 0) lines.push({ accountCode: '1200', debitUsd: 0, creditUsd: invRemoved, memo: 'Inventory returned' });

          const diff = round4(totalDebit - invRemoved);
          if (diff > 0.0001) {
            lines.push({ accountCode: '5020', debitUsd: 0, creditUsd: diff, memo: 'Purchase return cost variance' });
          } else if (diff < -0.0001) {
            lines.push({ accountCode: '5020', debitUsd: Math.abs(diff), creditUsd: 0, memo: 'Purchase return cost variance' });
          }

          enqueuePosting({
            sourceType: 'PURCHASE_RETURN',
            dedupeKey: `PURCHASE_RETURN:${pr.id}`,
            entryDate: toIsoDate(pr.created_at),
            referenceNumber: pr.return_number,
            description: `Purchase Return ${pr.return_number}`,
            originalCurrency: 'USD',
            fxRateSnapshot: Number(pr.fx_rate_snapshot ?? 4100),
            lines,
            refs: { purchaseReturnId: pr.id },
          });
        }

        // 6. Unallocated Shipping Costs (expensed portion not capitalized into Inventory)
        for (const shp of shipments) {
          const unallocated = round4(
            Math.max(0, Number(shp.shop_share_usd ?? 0) - Number(shp.allocated_to_receipts_usd ?? 0)),
          );
          if (unallocated <= 0.001) continue;
          enqueuePosting({
            sourceType: 'SHIPPING_COST',
            dedupeKey: `SHIPPING_COST:${shp.id}`,
            entryDate: toIsoDate(shp.created_at),
            referenceNumber: shp.tracking_number ?? shp.id.slice(0, 8),
            description: `Unallocated shipping expense (${shp.tracking_number ?? 'Shipment'})`,
            originalCurrency: (shp.currency_code as CurrencyCode) ?? 'USD',
            fxRateSnapshot: Number(shp.fx_rate_snapshot ?? 4100),
            lines: [
              { accountCode: '6030', debitUsd: unallocated, creditUsd: 0, memo: 'Shipping expense' },
              { accountCode: '2020', debitUsd: 0, creditUsd: unallocated, memo: 'Shipping payable clearing' },
            ],
            refs: { shipmentId: shp.id },
          });
        }

        // 7. Non-inventory Additional Purchase Charges
        for (const chg of addCharges) {
          if (chg.include_in_inventory_cost) continue;
          const amt = round4(Number(chg.amount_usd ?? 0));
          if (amt <= 0) continue;
          enqueuePosting({
            sourceType: 'ADDITIONAL_CHARGE',
            dedupeKey: `ADDITIONAL_CHARGE:${chg.id}`,
            entryDate: toIsoDate(chg.created_at),
            referenceNumber: chg.charge_type,
            description: `Additional purchase expense: ${chg.description}`,
            originalCurrency: (chg.currency_code as CurrencyCode) ?? 'USD',
            fxRateSnapshot: Number(chg.fx_rate_snapshot ?? 4100),
            lines: [
              { accountCode: '6190', debitUsd: amt, creditUsd: 0, memo: chg.description },
              { accountCode: '2040', debitUsd: 0, creditUsd: amt, memo: 'Additional charge payable' },
            ],
            refs: { additionalChargeId: chg.id },
          });
        }

        // 8. Post-Receipt Cost Adjustments (distinguish Remaining Inventory vs Already-Sold COGS)
        for (const ca of costAdjs) {
          const rem = round4(Number(ca.remaining_inventory_impact_usd ?? 0));
          const sold = round4(Number(ca.sold_cogs_impact_usd ?? 0));
          const total = round4(rem + sold);
          if (Math.abs(total) <= 0.0001 && Math.abs(rem) <= 0.0001 && Math.abs(sold) <= 0.0001) continue;

          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          if (rem > 0) lines.push({ accountCode: '1200', debitUsd: rem, creditUsd: 0, memo: 'Remaining inventory impact' });
          if (rem < 0) lines.push({ accountCode: '1200', debitUsd: 0, creditUsd: Math.abs(rem), memo: 'Remaining inventory reduction' });
          if (sold > 0) lines.push({ accountCode: '5020', debitUsd: sold, creditUsd: 0, memo: 'Already-sold COGS impact' });
          if (sold < 0) lines.push({ accountCode: '5020', debitUsd: 0, creditUsd: Math.abs(sold), memo: 'Already-sold COGS reduction' });
          if (total > 0) lines.push({ accountCode: '2010', debitUsd: 0, creditUsd: total, memo: 'Supplier payable increase' });
          if (total < 0) lines.push({ accountCode: '2010', debitUsd: Math.abs(total), creditUsd: 0, memo: 'Supplier payable reduction' });

          enqueuePosting({
            sourceType: 'COST_ADJUSTMENT',
            dedupeKey: `COST_ADJUSTMENT:${ca.id}`,
            entryDate: toIsoDate(ca.approved_at ?? ca.created_at),
            referenceNumber: ca.adjustment_number,
            description: `Post-Receipt Cost Adjustment ${ca.adjustment_number}`,
            originalCurrency: 'USD',
            fxRateSnapshot: 4100,
            lines,
            refs: { costAdjustmentId: ca.id },
          });
        }

        // 9. Stock Adjustments (Opening Stock, Shortages, Surpluses)
        const saiByAdj = new Map<string, typeof stockAdjItems>();
        for (const sai of stockAdjItems) {
          const list = saiByAdj.get(sai.adjustment_id) ?? [];
          list.push(sai);
          saiByAdj.set(sai.adjustment_id, list);
        }

        for (const adj of stockAdjs) {
          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          for (const it of saiByAdj.get(adj.id) ?? []) {
            if (it.financial_treatment === 'NO_FINANCIAL_POSTING') continue;
            const val = round4(
              Math.abs(Number(it.line_total_usd ?? Number(it.quantity_delta_pcs) * Number(it.unit_cost_usd_snapshot))),
            );
            if (val <= 0) continue;

            if (adj.adjustment_kind === 'OPENING_STOCK' && Number(it.quantity_delta_pcs) > 0) {
              lines.push(
                { accountCode: '1200', debitUsd: val, creditUsd: 0, memo: 'Opening stock asset' },
                { accountCode: '3010', debitUsd: 0, creditUsd: val, memo: 'Opening equity' },
              );
            } else if (Number(it.quantity_delta_pcs) < 0) {
              lines.push(
                { accountCode: '6010', debitUsd: val, creditUsd: 0, memo: 'Stock shortage expense' },
                { accountCode: '1200', debitUsd: 0, creditUsd: val, memo: 'Inventory reduction' },
              );
            } else {
              lines.push(
                { accountCode: '1200', debitUsd: val, creditUsd: 0, memo: 'Stock surplus' },
                { accountCode: '6010', debitUsd: 0, creditUsd: val, memo: 'Surplus offset' },
              );
            }
          }

          enqueuePosting({
            sourceType: 'STOCK_ADJUSTMENT',
            dedupeKey: `STOCK_ADJUSTMENT:${adj.id}`,
            entryDate: toIsoDate(adj.posted_at ?? adj.created_at),
            referenceNumber: adj.adjustment_number,
            description: `Stock Adjustment ${adj.adjustment_number} (${adj.adjustment_kind})`,
            originalCurrency: 'USD',
            fxRateSnapshot: Number(adj.fx_rate_snapshot ?? 4100),
            lines,
            refs: { stockAdjustmentId: adj.id },
          });
        }

        // 10. Damaged & Lost Stock
        for (const dl of damagedLost) {
          const amt = round4(Number(dl.quantity_pcs) * Number(dl.unit_cost_usd_snapshot ?? 0));
          if (amt <= 0) continue;
          const expAcct = dl.record_type === 'DAMAGED' ? '6020' : '6010';
          enqueuePosting({
            sourceType: 'DAMAGED_LOST',
            dedupeKey: `DAMAGED_LOST:${dl.id}`,
            entryDate: toIsoDate(dl.created_at),
            referenceNumber: dl.record_number,
            description: `${dl.record_type} Stock ${dl.record_number}`,
            originalCurrency: 'USD',
            fxRateSnapshot: Number(dl.fx_rate_snapshot ?? 4100),
            lines: [
              { accountCode: expAcct, debitUsd: amt, creditUsd: 0, memo: dl.record_type },
              { accountCode: '1200', debitUsd: 0, creditUsd: amt, memo: 'Inventory write-down' },
            ],
            refs: { damagedLostId: dl.id },
          });
        }

        // 11. Found Lost Stock Recoveries
        for (const recov of lostRecoveries) {
          const amt = round4(Number(recov.quantity_pcs) * Number(recov.restored_cost_usd_snapshot ?? 0));
          if (amt <= 0) continue;
          enqueuePosting({
            sourceType: 'LOST_RECOVERY',
            dedupeKey: `LOST_RECOVERY:${recov.id}`,
            entryDate: toIsoDate(recov.approved_at ?? recov.created_at),
            referenceNumber: recov.id.slice(0, 8),
            description: 'Approved lost stock recovery',
            originalCurrency: 'USD',
            fxRateSnapshot: 4100,
            lines: [
              { accountCode: '1200', debitUsd: amt, creditUsd: 0, memo: 'Recovered inventory restored' },
              { accountCode: '6010', debitUsd: 0, creditUsd: amt, memo: 'Loss expense reversed' },
            ],
            refs: { lostRecoveryId: recov.id },
          });
        }

        // Execute pending journal RPC postings in bounded concurrent batches
        let queueIdx = 0;
        const workerCount = Math.min(SYNC_RPC_CONCURRENCY, pendingQueue.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (queueIdx < pendingQueue.length) {
              const item = pendingQueue[queueIdx++];
              if (!item) break;
              const { payload, cleanLines } = item;
              const { error } = await adminClient.rpc('post_balanced_journal_entry', {
                p_source_type: payload.sourceType,
                p_dedupe_key: payload.dedupeKey,
                p_entry_date: payload.entryDate,
                p_reference_number: payload.referenceNumber,
                p_description: payload.description,
                p_original_currency: payload.originalCurrency,
                p_fx_rate_snapshot: payload.fxRateSnapshot > 0 ? payload.fxRateSnapshot : 4100,
                p_lines: cleanLines,
                p_actor_user_id: req.auth!.userId,
                p_refs: payload.refs ?? {},
              });
              if (error) {
                failedCount += 1;
                if (failures.length < MAX_REPORTED_FAILURES) {
                  const errMsg =
                    typeof (error as { message?: unknown }).message === 'string'
                      ? (error as { message: string }).message
                      : 'Failed to post journal entry.';
                  failures.push({
                    dedupeKey: payload.dedupeKey,
                    sourceType: payload.sourceType,
                    referenceNumber: payload.referenceNumber,
                    reason: errMsg,
                    kind: 'RPC_ERROR',
                  });
                }
              } else {
                postedSet.add(payload.dedupeKey);
                createdCount += 1;
              }
            }
          }),
        );

        res.json({
          ok: true,
          newlyPostedCount: createdCount,
          totalPostedEntries: postedSet.size,
          skippedUnbalancedCount,
          failedCount,
          failures,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/finance/profit-loss',
    requireAuthAndPermission('reports.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const rawFrom = typeof req.query.from === 'string' && req.query.from ? req.query.from : null;
        const rawTo = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;
        const { fromDate, toDate, fromIsoStart, toIsoEnd } = normalizeDateRangeFilter(rawFrom, rawTo);
        const adminClient = createServerAdminSupabaseClient();

        const [
          activeSales,
          activeReturns,
          activeAdjs,
          approvedExpenses,
          journalLines,
          invBalances,
        ] = await Promise.all([
          fetchAllPaginated((from, to) => {
            let q = adminClient
              .from('sales')
              .select('id, status, total_usd, total_khr, currency_code, created_at')
              .neq('status', 'VOIDED')
              .order('created_at', { ascending: true })
              .order('id', { ascending: true });
            if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
            if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) => {
            let q = adminClient
              .from('sales_returns')
              .select('id, total_refund_usd, total_debt_reduction_usd, created_at')
              .order('created_at', { ascending: true })
              .order('id', { ascending: true });
            if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
            if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) => {
            let q = adminClient
              .from('post_receipt_cost_adjustments')
              .select('id, remaining_inventory_impact_usd, sold_cogs_impact_usd, status, approved_at')
              .eq('status', 'APPROVED')
              .order('approved_at', { ascending: true })
              .order('id', { ascending: true });
            if (fromIsoStart) q = q.gte('approved_at', fromIsoStart);
            if (toIsoEnd) q = q.lte('approved_at', toIsoEnd);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) => {
            let q = adminClient
              .from('expenses')
              .select('id, amount_usd, status, expense_date')
              .in('status', ['APPROVED', 'PARTIAL_PAID', 'PAID'])
              .order('expense_date', { ascending: true })
              .order('id', { ascending: true });
            if (fromDate) q = q.gte('expense_date', fromDate);
            if (toDate) q = q.lte('expense_date', toDate);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) => {
            let q = adminClient
              .from('journal_lines')
              .select('id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date)')
              .in('account_code', ['6010', '6020', '6030'])
              .order('id', { ascending: true });
            if (fromDate) q = q.gte('journal_entries.entry_date', fromDate);
            if (toDate) q = q.lte('journal_entries.entry_date', toDate);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('inventory_balances')
              .select('id, quantity_pcs, wac_usd_snapshot, stock_condition')
              .eq('stock_condition', 'AVAILABLE')
              .order('id', { ascending: true })
              .range(from, to),
          ),
        ]);

        const [saleItems, salesReturnItems] = await Promise.all([
          fetchInChunks(
            activeSales.map((s) => s.id),
            (ids) =>
              adminClient
                .from('sale_items')
                .select('sale_id, quantity_pcs, cost_wac_usd_snapshot')
                .in('sale_id', ids),
          ),
          fetchInChunks(
            activeReturns.map((sr) => sr.id),
            (ids) =>
              adminClient
                .from('sales_return_items')
                .select('sales_return_id, quantity_pcs, original_cost_wac_usd_snapshot')
                .in('sales_return_id', ids),
          ),
        ]);

        const grossSalesUsd = activeSales.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0);
        const grossSalesKhr = activeSales
          .filter((s) => s.currency_code === 'KHR')
          .reduce((sum, s) => sum + Number(s.total_khr ?? 0), 0);

        const historicalSalesCogsUsd = saleItems.reduce(
          (sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0),
          0,
        );

        const salesReturnsUsd = activeReturns.reduce(
          (sum, sr) => sum + Number(sr.total_refund_usd ?? 0) + Number(sr.total_debt_reduction_usd ?? 0),
          0,
        );
        const salesReturnCostRestoredUsd = salesReturnItems.reduce(
          (sum, sri) => sum + Number(sri.quantity_pcs) * Number(sri.original_cost_wac_usd_snapshot ?? 0),
          0,
        );

        const postReceiptSoldCogsAdjustmentUsd = activeAdjs.reduce(
          (sum, ca) => sum + Number(ca.sold_cogs_impact_usd ?? 0),
          0,
        );
        const postReceiptRemainingInventoryAdjustmentUsd = activeAdjs.reduce(
          (sum, ca) => sum + Number(ca.remaining_inventory_impact_usd ?? 0),
          0,
        );

        const operatingExpensesUsd = approvedExpenses.reduce(
          (sum, ex) => sum + Number(ex.amount_usd ?? 0),
          0,
        );

        let inventoryLossExpenseUsd = 0;
        let shippingExpenseUsd = 0;
        for (const jl of journalLines) {
          const net = Number(jl.debit_usd ?? 0) - Number(jl.credit_usd ?? 0);
          if (jl.account_code === '6010' || jl.account_code === '6020') {
            inventoryLossExpenseUsd += net;
          } else if (jl.account_code === '6030') {
            shippingExpenseUsd += net;
          }
        }

        const pnl = computeProfitAndLoss({
          grossSalesUsd,
          salesReturnsUsd,
          historicalSalesCogsUsd,
          salesReturnCostRestoredUsd,
          postReceiptSoldCogsAdjustmentUsd,
          postReceiptRemainingInventoryAdjustmentUsd,
          operatingExpensesUsd,
          inventoryLossExpenseUsd: Math.max(0, inventoryLossExpenseUsd),
          shippingExpenseUsd: Math.max(0, shippingExpenseUsd),
        });

        const currentInventoryValuationUsd = round4(
          (invBalances ?? []).reduce(
            (sum, b) => sum + Number(b.quantity_pcs ?? 0) * Number(b.wac_usd_snapshot ?? 0),
            0,
          ),
        );

        res.json({
          ok: true,
          summary: {
            ...pnl,
            grossSalesKhr,
            currentInventoryValuationUsd,
            period: { from: fromDate, to: toDate },
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
