import { type NextFunction, type Response, type Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import {
  fetchAllPaginated,
  fetchInChunks,
  normalizeDateRangeFilter,
} from '@/src/lib/supabase/query-helpers';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { fromUnits4, toUnits4 } from '@/src/lib/utils/currency';
import {
  buildPnlComparisonRows,
  buildPnlSeriesForPeriod,
  computeAnalyticsDelta,
  mergePnlComparisonBuckets,
  parseCompareModeParam,
  parseGranularityParam,
  phnomPenhDateBoundsToUtcIso,
  resolveAnalyticsPeriod,
  resolveComparisonPeriod,
} from '@/src/lib/utils/analytics';
import { computeProfitAndLoss, validateJournalBalance } from '@/src/lib/utils/finance';
import {
  financialPeriodStatusSchema,
  ledgerAccountCreateSchema,
  manualJournalCreateSchema,
  parseWithAppError,
} from '@/src/lib/validation/schemas';
import { type AuthenticatedRequest, requireAuthAndPermission } from '@/src/modules/auth/server-guard';
import { getActiveStoreSettings, mapPostgresError, requireUuid } from '@/src/modules/inventory/shared';
import type { AnalyticsPeriodRange, CurrencyCode } from '@/src/types/domain';
import { toIsoDate, writeFinanceAudit } from './routes-shared';

export function registerFinanceLedgerRoutes(router: Router): void {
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

        const totals = new Map<string, { debitUnits: number; creditUnits: number }>();
        for (const l of lines ?? []) {
          const cur = totals.get(l.account_code) ?? { debitUnits: 0, creditUnits: 0 };
          totals.set(l.account_code, {
            debitUnits: cur.debitUnits + toUnits4(Number(l.debit_usd ?? 0)),
            creditUnits: cur.creditUnits + toUnits4(Number(l.credit_usd ?? 0)),
          });
        }

        res.json({
          ok: true,
          accounts: (accounts ?? []).map((a) => {
            const t = totals.get(a.code) ?? { debitUnits: 0, creditUnits: 0 };
            const balanceUnits =
              a.normal_balance === 'DEBIT'
                ? t.debitUnits - t.creditUnits
                : t.creditUnits - t.debitUnits;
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
              totalDebitUsd: fromUnits4(t.debitUnits),
              totalCreditUsd: fromUnits4(t.creditUnits),
              balanceUsd: fromUnits4(balanceUnits),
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
              .eq('status', 'APPROVED')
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
        const entryIdByDedupe = new Map<string, string>();
        for (const k of existingKeys) {
          if (typeof k.id === 'string' && k.id.length > 0) {
            entryIdByDedupe.set(k.dedupe_key, k.id);
          }
        }

        const existingCogsCandidateEntryIds = [
          ...sales.map((s) => entryIdByDedupe.get(`SALE:${s.id}`)),
          ...salesReturns.map((sr) => entryIdByDedupe.get(`SALES_RETURN:${sr.id}`)),
        ].filter((id): id is string => typeof id === 'string' && id.length > 0);

        const cogsJournalLines = await fetchInChunks(existingCogsCandidateEntryIds, (ids) =>
          adminClient
            .from('journal_lines')
            .select('journal_entry_id')
            .eq('account_code', '5010')
            .in('journal_entry_id', ids),
        );
        const entriesWithCogs5010 = new Set(
          cogsJournalLines.map((jl) => String(jl.journal_entry_id)),
        );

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
              debitUsd: fromUnits4(toUnits4(l.debitUsd)),
              creditUsd: fromUnits4(toUnits4(l.creditUsd)),
              originalCurrency: l.originalCurrency ?? payload.originalCurrency,
              originalAmount: fromUnits4(
                toUnits4(l.originalAmount ?? Math.max(l.debitUsd, l.creditUsd)),
              ),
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
          const totalUsdUnits = toUnits4(Number(sale.total_usd ?? 0));
          const initialPays = payBySale.get(sale.id) ?? [];
          let initialPaidSumUnits = 0;

          for (const sp of initialPays) {
            const amtUnits = toUnits4(Number(sp.amount_usd ?? 0));
            if (amtUnits <= 0) continue;
            initialPaidSumUnits += amtUnits;
            lines.push({
              accountCode: sp.payment_method === 'CASH' ? '1010' : '1020',
              debitUsd: fromUnits4(amtUnits),
              creditUsd: 0,
              memo: `Checkout ${sp.payment_method}`,
            });
          }

          const arPortionUnits = Math.max(0, totalUsdUnits - initialPaidSumUnits);
          if (arPortionUnits > 10) {
            lines.push({
              accountCode: '1100',
              debitUsd: fromUnits4(arPortionUnits),
              creditUsd: 0,
              memo: `Customer credit on ${sale.invoice_number}`,
            });
          }
          if (totalUsdUnits > 0) {
            lines.push({
              accountCode: '4010',
              debitUsd: 0,
              creditUsd: fromUnits4(initialPaidSumUnits + arPortionUnits),
              memo: `Sales revenue ${sale.invoice_number}`,
            });
          }

          const cogsTotalUnits = (itemsBySale.get(sale.id) ?? []).reduce(
            (sum, it) =>
              sum + Math.round(Number(it.quantity_pcs) * toUnits4(Number(it.cost_wac_usd_snapshot ?? 0))),
            0,
          );
          const cogsTotal = fromUnits4(cogsTotalUnits);
          if (cogsTotal > 0) {
            lines.push(
              { accountCode: '5010', debitUsd: cogsTotal, creditUsd: 0, memo: `COGS ${sale.invoice_number}` },
              { accountCode: '1200', debitUsd: 0, creditUsd: cogsTotal, memo: `Inventory out ${sale.invoice_number}` },
            );
          }

          const saleDedupeKey = `SALE:${sale.id}`;
          const existingSaleEntryId = entryIdByDedupe.get(saleDedupeKey);
          if (
            postedSet.has(saleDedupeKey) &&
            sale.status !== 'VOIDED' &&
            cogsTotal > 0 &&
            existingSaleEntryId &&
            !entriesWithCogs5010.has(existingSaleEntryId)
          ) {
            enqueuePosting({
              sourceType: 'SALE',
              dedupeKey: `SALE_COGS_BACKFILL:${sale.id}`,
              entryDate: toIsoDate(sale.created_at),
              referenceNumber: sale.invoice_number,
              description: `POS Sale COGS Backfill ${sale.invoice_number}`,
              originalCurrency: (sale.currency_code as CurrencyCode) ?? 'USD',
              fxRateSnapshot: Number(sale.fx_rate_snapshot ?? 4100),
              lines: [
                { accountCode: '5010', debitUsd: cogsTotal, creditUsd: 0, memo: `COGS backfill ${sale.invoice_number}` },
                { accountCode: '1200', debitUsd: 0, creditUsd: cogsTotal, memo: `Inventory out backfill ${sale.invoice_number}` },
              ],
              refs: { saleId: sale.id },
            });
          } else {
            enqueuePosting({
              sourceType: 'SALE',
              dedupeKey: saleDedupeKey,
              entryDate: toIsoDate(sale.created_at),
              referenceNumber: sale.invoice_number,
              description: `POS Sale ${sale.invoice_number}`,
              originalCurrency: (sale.currency_code as CurrencyCode) ?? 'USD',
              fxRateSnapshot: Number(sale.fx_rate_snapshot ?? 4100),
              lines,
              refs: { saleId: sale.id },
            });
          }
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
          const refundUnits = toUnits4(Number(sr.total_refund_usd ?? 0));
          const debtRedUnits = toUnits4(Number(sr.total_debt_reduction_usd ?? 0));
          const refundUsd = fromUnits4(refundUnits);
          const debtRedUsd = fromUnits4(debtRedUnits);
          const totalRevReduction = fromUnits4(refundUnits + debtRedUnits);

          if (totalRevReduction > 0) {
            lines.push({ accountCode: '4020', debitUsd: totalRevReduction, creditUsd: 0, memo: sr.return_number });
            if (refundUsd > 0) {
              lines.push({ accountCode: '1010', debitUsd: 0, creditUsd: refundUsd, memo: 'Cash refund' });
            }
            if (debtRedUsd > 0) {
              lines.push({ accountCode: '1100', debitUsd: 0, creditUsd: debtRedUsd, memo: 'AR reduction' });
            }
          }

          const returnCostLines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          for (const it of sriByReturn.get(sr.id) ?? []) {
            const costUsd = fromUnits4(
              Math.round(Number(it.quantity_pcs) * toUnits4(Number(it.original_cost_wac_usd_snapshot ?? 0))),
            );
            if (costUsd <= 0) continue;
            const costPair = [
              {
                accountCode: it.stock_condition === 'DAMAGED' ? '6020' : '1200',
                debitUsd: costUsd,
                creditUsd: 0,
                memo: `Return condition ${it.stock_condition}`,
              },
              { accountCode: '5010', debitUsd: 0, creditUsd: costUsd, memo: 'COGS reversal on return' },
            ];
            lines.push(...costPair);
            returnCostLines.push(...costPair);
          }

          const srDedupeKey = `SALES_RETURN:${sr.id}`;
          const existingSrEntryId = entryIdByDedupe.get(srDedupeKey);
          const linkedSale = saleById.get(sr.sale_id);
          if (
            postedSet.has(srDedupeKey) &&
            linkedSale?.status !== 'VOIDED' &&
            returnCostLines.length > 0 &&
            existingSrEntryId &&
            !entriesWithCogs5010.has(existingSrEntryId)
          ) {
            enqueuePosting({
              sourceType: 'SALES_RETURN',
              dedupeKey: `SALES_RETURN_COGS_BACKFILL:${sr.id}`,
              entryDate: toIsoDate(sr.created_at),
              referenceNumber: sr.return_number,
              description: `Sales Return COGS Backfill ${sr.return_number}`,
              originalCurrency: 'USD',
              fxRateSnapshot: Number(sr.fx_rate_snapshot ?? 4100),
              lines: returnCostLines,
              refs: { salesReturnId: sr.id },
            });
          } else {
            enqueuePosting({
              sourceType: 'SALES_RETURN',
              dedupeKey: srDedupeKey,
              entryDate: toIsoDate(sr.created_at),
              referenceNumber: sr.return_number,
              description: `Sales Return ${sr.return_number}`,
              originalCurrency: 'USD',
              fxRateSnapshot: Number(sr.fx_rate_snapshot ?? 4100),
              lines,
              refs: { salesReturnId: sr.id },
            });
          }
        }

        // 3. Sale Voids
        for (const vr of voidReqs) {
          const sale = saleById.get(vr.sale_id);
          if (!sale) continue;
          const totalUnits = toUnits4(Number(sale.total_usd ?? 0));
          const paidUnits = (payBySale.get(sale.id) ?? []).reduce(
            (s, p) => s + toUnits4(Number(p.amount_usd ?? 0)),
            0,
          );
          const arUnits = Math.max(0, totalUnits - paidUnits);
          const totalUsd = fromUnits4(totalUnits);
          const paidUsd = fromUnits4(paidUnits);
          const arUsd = fromUnits4(arUnits);
          const unreturnedCost = fromUnits4(
            (itemsBySale.get(sale.id) ?? []).reduce(
              (sum, it) =>
                sum +
                Math.round(
                  Math.max(0, Number(it.quantity_pcs) - Number(it.returned_qty_pcs ?? 0)) *
                    toUnits4(Number(it.cost_wac_usd_snapshot ?? 0)),
                ),
              0,
            ),
          );

          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          if (totalUsd > 0) {
            lines.push({ accountCode: '4010', debitUsd: totalUsd, creditUsd: 0, memo: `Void ${sale.invoice_number}` });
            if (paidUsd > 0) {
              lines.push({
                accountCode: '1010',
                debitUsd: 0,
                creditUsd: fromUnits4(Math.min(paidUnits, totalUnits)),
                memo: 'Void refund',
              });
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
          const baseTotalUnits = items.reduce(
            (s, it) =>
              s + Math.round(Number(it.received_qty_pcs) * toUnits4(Number(it.received_unit_cost_usd))),
            0,
          );
          const shipTotalUnits = items.reduce(
            (s, it) => s + toUnits4(Number(it.allocated_shipping_usd ?? 0)),
            0,
          );
          const addTotalUnits = items.reduce(
            (s, it) => s + toUnits4(Number(it.allocated_additional_usd ?? 0)),
            0,
          );
          const invTotalUnits = baseTotalUnits + shipTotalUnits + addTotalUnits;
          const baseTotal = fromUnits4(baseTotalUnits);
          const shipTotal = fromUnits4(shipTotalUnits);
          const addTotal = fromUnits4(addTotalUnits);
          const invTotal = fromUnits4(invTotalUnits);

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
          const refundUnits = toUnits4(Number(pr.total_refund_usd ?? 0));
          const payRedUnits = toUnits4(Number(pr.total_payable_reduction_usd ?? 0));
          const invRemovedUnits = (priByRet.get(pr.id) ?? []).reduce(
            (s, it) =>
              s + Math.round(Number(it.quantity_pcs) * toUnits4(Number(it.original_unit_cost_usd ?? 0))),
            0,
          );
          const totalDebitUnits = refundUnits + payRedUnits;
          const refundUsd = fromUnits4(refundUnits);
          const payRedUsd = fromUnits4(payRedUnits);
          const invRemoved = fromUnits4(invRemovedUnits);
          if (totalDebitUnits <= 0 && invRemovedUnits <= 0) continue;

          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          if (payRedUsd > 0) lines.push({ accountCode: '2010', debitUsd: payRedUsd, creditUsd: 0, memo: pr.return_number });
          if (refundUsd > 0) lines.push({ accountCode: '1010', debitUsd: refundUsd, creditUsd: 0, memo: 'Supplier cash refund' });
          if (invRemoved > 0) lines.push({ accountCode: '1200', debitUsd: 0, creditUsd: invRemoved, memo: 'Inventory returned' });

          const diffUnits = totalDebitUnits - invRemovedUnits;
          if (diffUnits > 1) {
            lines.push({
              accountCode: '5020',
              debitUsd: 0,
              creditUsd: fromUnits4(diffUnits),
              memo: 'Purchase return cost variance',
            });
          } else if (diffUnits < -1) {
            lines.push({
              accountCode: '5020',
              debitUsd: fromUnits4(Math.abs(diffUnits)),
              creditUsd: 0,
              memo: 'Purchase return cost variance',
            });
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
          const unallocatedUnits = Math.max(
            0,
            toUnits4(Number(shp.shop_share_usd ?? 0)) - toUnits4(Number(shp.allocated_to_receipts_usd ?? 0)),
          );
          if (unallocatedUnits <= 10) continue;
          const unallocated = fromUnits4(unallocatedUnits);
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
          const amt = fromUnits4(toUnits4(Number(chg.amount_usd ?? 0)));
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
          const remUnits = toUnits4(Number(ca.remaining_inventory_impact_usd ?? 0));
          const soldUnits = toUnits4(Number(ca.sold_cogs_impact_usd ?? 0));
          const totalUnits = remUnits + soldUnits;
          if (totalUnits === 0 && remUnits === 0 && soldUnits === 0) continue;

          const lines: Array<{ accountCode: string; debitUsd: number; creditUsd: number; memo?: string }> = [];
          if (remUnits > 0) lines.push({ accountCode: '1200', debitUsd: fromUnits4(remUnits), creditUsd: 0, memo: 'Remaining inventory impact' });
          if (remUnits < 0) lines.push({ accountCode: '1200', debitUsd: 0, creditUsd: fromUnits4(Math.abs(remUnits)), memo: 'Remaining inventory reduction' });
          if (soldUnits > 0) lines.push({ accountCode: '5020', debitUsd: fromUnits4(soldUnits), creditUsd: 0, memo: 'Already-sold COGS impact' });
          if (soldUnits < 0) lines.push({ accountCode: '5020', debitUsd: 0, creditUsd: fromUnits4(Math.abs(soldUnits)), memo: 'Already-sold COGS reduction' });
          if (totalUnits > 0) lines.push({ accountCode: '2010', debitUsd: 0, creditUsd: fromUnits4(totalUnits), memo: 'Supplier payable increase' });
          if (totalUnits < 0) lines.push({ accountCode: '2010', debitUsd: fromUnits4(Math.abs(totalUnits)), creditUsd: 0, memo: 'Supplier payable reduction' });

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
            const rawLineUnits =
              it.line_total_usd !== null && it.line_total_usd !== undefined
                ? toUnits4(Number(it.line_total_usd))
                : Math.round(
                    Number(it.quantity_delta_pcs) * toUnits4(Number(it.unit_cost_usd_snapshot ?? 0)),
                  );
            const val = fromUnits4(Math.abs(rawLineUnits));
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
          const amt = fromUnits4(
            Math.round(Number(dl.quantity_pcs) * toUnits4(Number(dl.unit_cost_usd_snapshot ?? 0))),
          );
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
          const amt = fromUnits4(
            Math.round(
              Number(recov.quantity_pcs) * toUnits4(Number(recov.restored_cost_usd_snapshot ?? 0)),
            ),
          );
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
              let rpcError: unknown = null;
              try {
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
                rpcError = error;
              } catch (rpcThrown) {
                rpcError = rpcThrown;
              }
              if (rpcError) {
                failedCount += 1;
                if (failures.length < MAX_REPORTED_FAILURES) {
                  const errMsg =
                    typeof (rpcError as { message?: unknown }).message === 'string'
                      ? (rpcError as { message: string }).message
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

        const writeoffAccountCode = await (async (): Promise<string> => {
          try {
            const { data } = await adminClient
              .from('system_settings')
              .select('courier_variance_writeoff_account_code')
              .eq('id', 1)
              .maybeSingle();
            const raw = (data as { courier_variance_writeoff_account_code?: string | null } | null)
              ?.courier_variance_writeoff_account_code;
            return typeof raw === 'string' && raw.trim() ? raw.trim() : '6030';
          } catch {
            return '6030';
          }
        })();

        const extraWriteoffLines =
          writeoffAccountCode && !['6010', '6020', '6030'].includes(writeoffAccountCode)
            ? await fetchAllPaginated((from, to) => {
                let q = adminClient
                  .from('journal_lines')
                  .select(
                    'id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date, source_type)',
                  )
                  .eq('account_code', writeoffAccountCode)
                  .eq('journal_entries.source_type', 'SHIPPING_COST')
                  .order('id', { ascending: true });
                if (fromDate) q = q.gte('journal_entries.entry_date', fromDate);
                if (toDate) q = q.lte('journal_entries.entry_date', toDate);
                return q.range(from, to);
              })
            : [];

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
        for (const jl of extraWriteoffLines) {
          shippingExpenseUsd += Number(jl.debit_usd ?? 0) - Number(jl.credit_usd ?? 0);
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

        const currentInventoryValuationUsd = fromUnits4(
          (invBalances ?? []).reduce(
            (sum, b) =>
              sum + Math.round(Number(b.quantity_pcs ?? 0) * toUnits4(Number(b.wac_usd_snapshot ?? 0))),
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

  router.get(
    '/finance/profit-loss/analytics',
    requireAuthAndPermission('reports.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const granularity = parseGranularityParam(req.query.granularity, 'monthly');
        const compareMode = parseCompareModeParam(req.query.compareMode, 'none');
        const rawFrom = typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : null;
        const rawTo = typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim() : null;
        const rawCompareFrom =
          typeof req.query.compareFrom === 'string' && req.query.compareFrom.trim()
            ? req.query.compareFrom.trim()
            : null;
        const rawCompareTo =
          typeof req.query.compareTo === 'string' && req.query.compareTo.trim()
            ? req.query.compareTo.trim()
            : null;

        const period = resolveAnalyticsPeriod({ granularity, from: rawFrom, to: rawTo });
        const comparePeriod = resolveComparisonPeriod({
          period,
          compareMode,
          compareFrom: rawCompareFrom,
          compareTo: rawCompareTo,
        });

        const adminClient = createServerAdminSupabaseClient();

        const writeoffAccountCode = await (async (): Promise<string> => {
          try {
            const { data } = await adminClient
              .from('system_settings')
              .select('courier_variance_writeoff_account_code')
              .eq('id', 1)
              .maybeSingle();
            const raw = (data as { courier_variance_writeoff_account_code?: string | null } | null)
              ?.courier_variance_writeoff_account_code;
            return typeof raw === 'string' && raw.trim() ? raw.trim() : '6030';
          } catch {
            return '6030';
          }
        })();

        const fetchPnlPeriodData = async (range: AnalyticsPeriodRange) => {
          const { fromIsoStart, toIsoEnd } = phnomPenhDateBoundsToUtcIso(range.from, range.to);
          const [
            activeSales,
            activeReturns,
            activeAdjs,
            approvedExpenses,
            journalLines,
            extraWriteoffLines,
          ] = await Promise.all([
            fetchAllPaginated((from, to) =>
              adminClient
                .from('sales')
                .select('id, status, total_usd, total_khr, currency_code, created_at')
                .neq('status', 'VOIDED')
                .gte('created_at', fromIsoStart)
                .lte('created_at', toIsoEnd)
                .order('created_at', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to),
            ),
            fetchAllPaginated((from, to) =>
              adminClient
                .from('sales_returns')
                .select('id, total_refund_usd, total_debt_reduction_usd, created_at')
                .gte('created_at', fromIsoStart)
                .lte('created_at', toIsoEnd)
                .order('created_at', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to),
            ),
            fetchAllPaginated((from, to) =>
              adminClient
                .from('post_receipt_cost_adjustments')
                .select('id, remaining_inventory_impact_usd, sold_cogs_impact_usd, status, approved_at')
                .eq('status', 'APPROVED')
                .gte('approved_at', fromIsoStart)
                .lte('approved_at', toIsoEnd)
                .order('approved_at', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to),
            ),
            fetchAllPaginated((from, to) =>
              adminClient
                .from('expenses')
                .select('id, amount_usd, status, expense_date')
                .in('status', ['APPROVED', 'PARTIAL_PAID', 'PAID'])
                .gte('expense_date', range.from)
                .lte('expense_date', range.to)
                .order('expense_date', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to),
            ),
            fetchAllPaginated((from, to) =>
              adminClient
                .from('journal_lines')
                .select('id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date)')
                .in('account_code', ['6010', '6020', '6030'])
                .gte('journal_entries.entry_date', range.from)
                .lte('journal_entries.entry_date', range.to)
                .order('id', { ascending: true })
                .range(from, to),
            ),
            writeoffAccountCode && !['6010', '6020', '6030'].includes(writeoffAccountCode)
              ? fetchAllPaginated((from, to) =>
                  adminClient
                    .from('journal_lines')
                    .select(
                      'id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date, source_type)',
                    )
                    .eq('account_code', writeoffAccountCode)
                    .eq('journal_entries.source_type', 'SHIPPING_COST')
                    .gte('journal_entries.entry_date', range.from)
                    .lte('journal_entries.entry_date', range.to)
                    .order('id', { ascending: true })
                    .range(from, to),
                )
              : Promise.resolve([]),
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

          const extractEntryDate = (rel: unknown): string => {
            const obj = Array.isArray(rel) ? rel[0] : rel;
            if (obj && typeof obj === 'object' && 'entry_date' in obj) {
              return String((obj as { entry_date?: unknown }).entry_date ?? '');
            }
            return '';
          };

          const journalExpenseLines = [
            ...journalLines.map((jl) => ({
              account_code: String(jl.account_code),
              debit_usd: jl.debit_usd as number | null,
              credit_usd: jl.credit_usd as number | null,
              entry_date: extractEntryDate((jl as { journal_entries?: unknown }).journal_entries),
            })),
            ...extraWriteoffLines.map((jl) => ({
              account_code: String(jl.account_code),
              debit_usd: jl.debit_usd as number | null,
              credit_usd: jl.credit_usd as number | null,
              entry_date: extractEntryDate((jl as { journal_entries?: unknown }).journal_entries),
              is_writeoff_extra: true,
            })),
          ];

          return buildPnlSeriesForPeriod({
            period: range,
            granularity,
            raw: {
              sales: activeSales,
              saleItems,
              salesReturns: activeReturns,
              salesReturnItems,
              costAdjustments: activeAdjs,
              expenses: approvedExpenses,
              journalExpenseLines,
            },
          });
        };

        const [currentData, previousData, invBalances] = await Promise.all([
          fetchPnlPeriodData(period),
          comparePeriod ? fetchPnlPeriodData(comparePeriod) : Promise.resolve(null),
          fetchAllPaginated((from, to) =>
            adminClient
              .from('inventory_balances')
              .select('id, quantity_pcs, wac_usd_snapshot, stock_condition')
              .eq('stock_condition', 'AVAILABLE')
              .order('id', { ascending: true })
              .range(from, to),
          ),
        ]);

        const currentInventoryValuationUsd = fromUnits4(
          (invBalances ?? []).reduce(
            (sum, b) =>
              sum + Math.round(Number(b.quantity_pcs ?? 0) * toUnits4(Number(b.wac_usd_snapshot ?? 0))),
            0,
          ),
        );

        const series = mergePnlComparisonBuckets(
          currentData.buckets,
          previousData ? previousData.buckets : null,
        );

        const deltas = previousData
          ? {
              grossSalesUsd: computeAnalyticsDelta(
                currentData.summary.grossSalesUsd,
                previousData.summary.grossSalesUsd,
              ),
              netRevenueUsd: computeAnalyticsDelta(
                currentData.summary.netRevenueUsd,
                previousData.summary.netRevenueUsd,
              ),
              totalCogsUsd: computeAnalyticsDelta(
                currentData.summary.totalCogsUsd,
                previousData.summary.totalCogsUsd,
              ),
              grossProfitUsd: computeAnalyticsDelta(
                currentData.summary.grossProfitUsd,
                previousData.summary.grossProfitUsd,
              ),
              totalExpensesUsd: computeAnalyticsDelta(
                currentData.summary.totalExpensesUsd,
                previousData.summary.totalExpensesUsd,
              ),
              netProfitUsd: computeAnalyticsDelta(
                currentData.summary.netProfitUsd,
                previousData.summary.netProfitUsd,
              ),
              grossMarginPct: computeAnalyticsDelta(
                currentData.summary.grossMarginPct,
                previousData.summary.grossMarginPct,
              ),
              orderCount: computeAnalyticsDelta(
                currentData.summary.orderCount,
                previousData.summary.orderCount,
              ),
            }
          : null;

        const comparisonRows = previousData
          ? buildPnlComparisonRows(currentData.summary, previousData.summary)
          : [];

        res.json({
          ok: true,
          granularity,
          compareMode: comparePeriod ? compareMode : 'none',
          period,
          comparePeriod,
          currentSummary: {
            ...currentData.summary,
            currentInventoryValuationUsd,
          },
          previousSummary: previousData ? previousData.summary : null,
          deltas,
          series,
          comparisonRows,
        });
      } catch (err) {
        next(err);
      }
    },
  );
}
