import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { fetchAllPaginated } from '@/src/lib/supabase/query-helpers';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { computeDebtAgingBuckets, round4 } from '@/src/lib/utils/finance';
import {
  parseWithAppError,
  paymentMethodCreateSchema,
  paymentMethodUpdateSchema,
} from '@/src/lib/validation/schemas';
import { type AuthenticatedRequest, requireAuthAndPermission } from '@/src/modules/auth/server-guard';
import { mapPostgresError, requireUuid } from '@/src/modules/inventory/shared';
import { assertAnyPermission, writeFinanceAudit } from './routes-shared';

export function registerFinancePayablesRoutes(router: Router): void {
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

        const [customers, openSales] = await Promise.all([
          fetchAllPaginated(async (from, to) => {
            let q = adminClient
              .from('customers')
              .select('id, customer_code, customer_type, name_en, name_km, phone, credit_limit_usd, outstanding_balance_usd, is_active')
              .order('outstanding_balance_usd', { ascending: false })
              .order('id', { ascending: true })
              .range(from, to);
            if (customerIdFilter) {
              q = q.eq('id', customerIdFilter);
            }
            return q;
          }),
          fetchAllPaginated(async (from, to) => {
            let q = adminClient
              .from('sales')
              .select('id, invoice_number, customer_id, status, currency_code, fx_rate_snapshot, total_usd, paid_usd, outstanding_usd, created_at')
              .in('status', ['PARTIAL_PAID', 'UNPAID', 'COD'])
              .gt('outstanding_usd', 0)
              .order('created_at', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to);
            if (customerIdFilter) {
              q = q.eq('customer_id', customerIdFilter);
            }
            return q;
          }),
        ]);

        const salesByCustomer = new Map<string, typeof openSales>();
        const walkInOpenSales: typeof openSales = [];
        const registeredOpenSales: typeof openSales = [];
        for (const s of openSales) {
          if (!s.customer_id) {
            walkInOpenSales.push(s);
            continue;
          }
          registeredOpenSales.push(s);
          const list = salesByCustomer.get(s.customer_id) ?? [];
          list.push(s);
          salesByCustomer.set(s.customer_id, list);
        }

        const filteredCustomers = customers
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
          openSales.map((inv) => ({
            outstandingUsd: Number(inv.outstanding_usd ?? 0),
            createdAt: inv.created_at,
          })),
        );
        const registeredCustomersAging = computeDebtAgingBuckets(
          registeredOpenSales.map((inv) => ({
            outstandingUsd: Number(inv.outstanding_usd ?? 0),
            createdAt: inv.created_at,
          })),
        );
        const walkInCodAging = computeDebtAgingBuckets(
          walkInOpenSales.map((inv) => ({
            outstandingUsd: Number(inv.outstanding_usd ?? 0),
            createdAt: inv.created_at,
          })),
        );

        res.json({
          ok: true,
          overallAging,
          registeredCustomersAging,
          walkInCodAging,
          walkInCodOutstandingUsd: walkInCodAging.totalOutstandingUsd,
          walkInCodInvoicesCount: walkInOpenSales.length,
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
          suppliers,
          pos,
          receipts,
          receiptItems,
          costAdjs,
          purchaseReturns,
          allocs,
        ] = await Promise.all([
          fetchAllPaginated(async (from, to) => {
            let q = adminClient
              .from('suppliers')
              .select('id, code, name_en, name_km, phone, payment_terms_days, is_active')
              .order('name_en')
              .order('id', { ascending: true })
              .range(from, to);
            if (supplierIdFilter) q = q.eq('id', supplierIdFilter);
            return q;
          }),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_orders')
              .select('id, po_number, supplier_id, currency_code, fx_rate_snapshot')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_receipts')
              .select('id, receipt_number, purchase_order_id, status, fx_rate_snapshot, confirmed_at, created_at')
              .eq('status', 'CONFIRMED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_receipt_items')
              .select('id, receipt_id, received_qty_pcs, received_unit_cost_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('post_receipt_cost_adjustments')
              .select('id, receipt_item_id, received_qty_pcs, old_unit_cost_usd, new_unit_cost_usd, status')
              .eq('status', 'APPROVED')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('purchase_returns')
              .select('id, receipt_id, total_payable_reduction_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('payment_allocations')
              .select('id, purchase_receipt_id, allocated_usd, is_reversed')
              .not('purchase_receipt_id', 'is', null)
              .eq('is_reversed', false)
              .order('id', { ascending: true })
              .range(from, to),
          ),
        ]);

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
        const data = await fetchAllPaginated((from, to) =>
          adminClient
            .from('purchase_shipments')
            .select(
              'id, tracking_number, delivery_status, currency_code, fx_rate_snapshot, shop_share_usd, paid_usd, purchase_orders(po_number), shipping_providers(name_en, name_km)',
            )
            .neq('delivery_status', 'CANCELLED')
            .gt('shop_share_usd', 0)
            .order('created_at', { ascending: false })
            .order('id', { ascending: true })
            .range(from, to),
        );

        const shipments = data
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
}
