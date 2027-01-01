import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import {
  fetchAllPaginated,
  fetchInChunks,
  normalizePhnomPenhDateRangeFilter,
} from '@/src/lib/supabase/query-helpers';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  computeCourierDashboardAnalytics,
  type CourierDashboardPayoutBatchInput,
  type CourierDashboardSaleInput,
  type CourierDashboardShipmentInput,
  emptyCourierDashboardAnalytics,
} from '@/src/lib/utils/courierShipments';
import { computeDebtAgingBuckets, round4 } from '@/src/lib/utils/finance';
import {
  fetchBalanceSheetData,
  fetchCashFlowData,
} from '@/src/lib/utils/accounting-data';
import { computeBooksIntegrityReport } from '@/src/lib/utils/books-integrity';
import {
  fetchBusinessIntelligenceSnapshot,
  generateBusinessDecisionInsights,
} from '@/src/lib/utils/business-intelligence';
import { computeUnifiedProfitAndLoss } from '@/src/lib/utils/pnl-service';
import {
  renderCashFlowTrendChartPng,
  renderExpensesAndRiskMixPng,
  renderPnlTrendChartPng,
  renderProductsAndSlowStockPng,
} from '@/src/lib/utils/png-chart-renderer';
import {
  addDaysIsoDate,
  buildBucketRange,
  buildComparisonRow,
  buildPnlComparisonRows,
  buildPnlSeriesForPeriod,
  computeAnalyticsDelta,
  getBucketKeyFromDate,
  isValidIsoDate,
  mergePnlComparisonBuckets,
  parseCompareModeParam,
  parseGranularityParam,
  resolveAnalyticsPeriod,
  resolveComparisonPeriod,
  toPhnomPenhDateStr,
} from '@/src/lib/utils/analytics';
import { isCodOrderStuck } from '@/src/lib/utils/posTerminal';
import {
  buildReportWorkbookBuffer,
  DEFAULT_DASHBOARD_WIDGETS,
  normalizeDashboardWidgets,
  type ReportExportColumn,
  type ReportExportSheetSpec,
} from '@/src/lib/utils/reports';
import { dashboardLayoutSaveSchema, parseWithAppError } from '@/src/lib/validation/schemas';
import {
  assertAal2IfEnforced,
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import { mapPostgresError, requireUuid, writePhase3Audit } from '@/src/modules/inventory/shared';
import type {
  AdminSelfApprovalRecord,
  AnalyticsGranularity,
  ComparisonMode,
  DashboardCourierCodAnalytics,
  DashboardWidgetConfig,
  ReportAnalyticsPayload,
  ReportComparisonRow,
  ReportRankingItem,
  ReportTrendBucket,
  ReportTypeKey,
} from '@/src/types/domain';

function extractPgError(err: unknown): { code?: string; message?: string } {
  const root = err instanceof AppError && err.cause ? err.cause : err;
  if (root && typeof root === 'object') {
    const obj = root as { code?: unknown; message?: unknown };
    return {
      code: typeof obj.code === 'string' ? obj.code : undefined,
      message: typeof obj.message === 'string' ? obj.message : undefined,
    };
  }
  return {};
}

function isMissingCourierSchemaErr(err: unknown): boolean {
  const { code, message } = extractPgError(err);
  const msg = message ?? '';
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('courier_shipments') ||
    msg.includes('courier_payout_batches')
  );
}

function isMissingColumnErr(err: unknown, colName: string): boolean {
  const { code, message } = extractPgError(err);
  return (code === '42703' || code === 'PGRST204') && Boolean(message?.includes(colName));
}

interface ReportFilterParams {
  from: string | null;
  to: string | null;
  productId: string | null;
  categoryId: string | null;
  variantId: string | null;
  customerId: string | null;
  supplierId: string | null;
  staffId: string | null;
  status: string | null;
  stuckDays: number;
  granularity: AnalyticsGranularity;
  compareMode: ComparisonMode;
  compareFrom: string | null;
  compareTo: string | null;
}

function parseReportFilters(query: Record<string, unknown>): ReportFilterParams {
  const optStr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const optUuid = (v: unknown) => {
    const s = optStr(v);
    return s ? requireUuid(s) : null;
  };
  let stuckDays = 7;
  const rawStuckDays = optStr(query.stuckDays);
  if (rawStuckDays !== null) {
    const parsed = Number(rawStuckDays);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 3650) {
      throw new AppError('VALIDATION_FAILED', {
        details: { stuckDays: ['stuckDays must be an integer between 0 and 3650.'] },
      });
    }
    stuckDays = parsed;
  }
  const rawCompareFrom = optStr(query.compareFrom);
  const rawCompareTo = optStr(query.compareTo);
  return {
    from: optStr(query.from),
    to: optStr(query.to),
    productId: optUuid(query.productId),
    categoryId: optUuid(query.categoryId),
    variantId: optUuid(query.variantId),
    customerId: optUuid(query.customerId),
    supplierId: optUuid(query.supplierId),
    staffId: optUuid(query.staffId),
    status: optStr(query.status),
    stuckDays,
    granularity: parseGranularityParam(query.granularity, 'monthly'),
    compareMode: parseCompareModeParam(query.compareMode, 'none'),
    compareFrom: isValidIsoDate(rawCompareFrom) ? rawCompareFrom : null,
    compareTo: isValidIsoDate(rawCompareTo) ? rawCompareTo : null,
  };
}

function inDateRange(dt: string | null | undefined, from: string | null, to: string | null): boolean {
  if (!dt) return true;
  const d = toPhnomPenhDateStr(dt);
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

const VALID_REPORT_TYPES = new Set<ReportTypeKey>([
  'sales',
  'purchases',
  'stock',
  'expenses',
  'profit-loss',
  'gross-profit',
  'customer-debt',
  'supplier-debt',
  'cod-stuck',
  'balance-sheet',
  'cash-flow',
]);

interface SharedReportLookups {
  products: Array<{ id: string; sku: string; name_en: string; name_km: string; category_id: string }>;
  variants: Array<{ id: string; product_id: string; sku: string; color_id: string; size_id: string }>;
  categories: Array<{ id: string; name_en: string; name_km: string }>;
  customers: Array<{
    id: string;
    customer_code: string;
    name_en: string;
    name_km: string;
    phone: string | null;
    credit_limit_usd: number | null;
    outstanding_balance_usd: number | null;
  }>;
  suppliers: Array<{
    id: string;
    code: string;
    name_en: string;
    name_km: string;
    phone: string | null;
    payment_terms_days: number;
  }>;
  users: Array<{ id: string; full_name_en: string; full_name_km: string | null; email: string | null }>;
}

interface GeneratedReportCoreResult {
  reportType: ReportTypeKey;
  titleEn: string;
  titleKm: string;
  columns: ReportExportColumn[];
  rows: Array<Record<string, unknown>>;
  summary: Record<string, unknown>;
  trendPoints?: Array<{
    date: string;
    primaryUsd: number;
    secondaryUsd?: number;
    tertiaryUsd?: number;
    count: number;
  }>;
  pnlRaw?: Parameters<typeof buildPnlSeriesForPeriod>[0]['raw'];
  ranking?: ReportRankingItem[];
  analytics?: ReportAnalyticsPayload;
}

async function generateReportCore(
  reportType: ReportTypeKey,
  filters: ReportFilterParams,
  sharedLookups?: SharedReportLookups,
): Promise<GeneratedReportCoreResult> {
  const adminClient = createServerAdminSupabaseClient();
  const { fromDate, toDate, fromIsoStart, toIsoEnd } = normalizePhnomPenhDateRangeFilter(
    filters.from,
    filters.to,
  );

  const [
    products,
    variants,
    categories,
    customers,
    suppliers,
    users,
  ] = sharedLookups
    ? [
        sharedLookups.products,
        sharedLookups.variants,
        sharedLookups.categories,
        sharedLookups.customers,
        sharedLookups.suppliers,
        sharedLookups.users,
      ]
    : await Promise.all([
    fetchAllPaginated((from, to) =>
      adminClient
        .from('products')
        .select('id, sku, name_en, name_km, category_id')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('product_variants')
        .select('id, product_id, sku, color_id, size_id')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('categories')
        .select('id, name_en, name_km')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('customers')
        .select('id, customer_code, name_en, name_km, phone, credit_limit_usd, outstanding_balance_usd')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('suppliers')
        .select('id, code, name_en, name_km, phone, payment_terms_days')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('user_profiles')
        .select('id, full_name_en, full_name_km, email')
        .order('id', { ascending: true })
        .range(from, to),
    ),
  ]);

  const productById = new Map(products.map((p) => [p.id, p]));
  const variantById = new Map(variants.map((v) => [v.id, v]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const customerById = new Map(customers.map((c) => [c.id, c]));
  const supplierById = new Map(suppliers.map((s) => [s.id, s]));
  const userById = new Map(users.map((u) => [u.id, u]));

  const matchesProductHierarchy = (variantId: string | null | undefined): boolean => {
    if (!filters.variantId && !filters.productId && !filters.categoryId) return true;
    if (!variantId) return false;
    if (filters.variantId && variantId !== filters.variantId) return false;
    const v = variantById.get(variantId);
    if (!v) return false;
    if (filters.productId && v.product_id !== filters.productId) return false;
    if (filters.categoryId) {
      const prod = productById.get(v.product_id);
      if (!prod || prod.category_id !== filters.categoryId) return false;
    }
    return true;
  };

  if (reportType === 'sales') {
    const sales = await fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('sales')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });
      if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
      if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
      if (filters.customerId) q = q.eq('customer_id', filters.customerId);
      if (filters.staffId) q = q.eq('seller_id', filters.staffId);
      if (filters.status) {
        q = q.eq('status', filters.status);
      } else if (typeof (q as { neq?: unknown }).neq === 'function') {
        q = q.neq('status', 'VOIDED');
      }
      return q.range(from, to);
    });

    const scopedSales = filters.status ? sales : sales.filter((s) => s.status !== 'VOIDED');

    const saleItems = await fetchInChunks(
      scopedSales.map((s) => s.id),
      (ids) =>
        adminClient
          .from('sale_items')
          .select('sale_id, variant_id, quantity_pcs, line_total_usd, cost_wac_usd_snapshot')
          .in('sale_id', ids),
    );

    const itemsBySale = new Map<string, typeof saleItems>();
    for (const it of saleItems) {
      const list = itemsBySale.get(it.sale_id) ?? [];
      list.push(it);
      itemsBySale.set(it.sale_id, list);
    }

    const activeSalesFiltered = scopedSales.filter((s) => {
      if (!filters.productId && !filters.categoryId && !filters.variantId) return true;
      const its = itemsBySale.get(s.id) ?? [];
      return its.some((it) => matchesProductHierarchy(it.variant_id));
    });

    const rows = activeSalesFiltered.map((s) => {
      const cust = s.customer_id ? customerById.get(s.customer_id) : null;
      const staff = s.seller_id ? userById.get(s.seller_id) : null;
      const its = itemsBySale.get(s.id) ?? [];
      const cogsUsd = round4(
        its.reduce((sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0), 0),
      );
      return {
        date: toPhnomPenhDateStr(s.created_at),
        invoiceNumber: s.invoice_number,
        customer: cust ? `${cust.customer_code} - ${cust.name_en}` : 'Walk-in',
        staff: staff?.full_name_en ?? s.seller_name_snapshot ?? '—',
        status: s.status,
        currency: s.currency_code,
        discountUsd: Number(s.discount_usd ?? 0),
        totalUsd: Number(s.total_usd ?? 0),
        paidUsd: Number(s.paid_usd ?? 0),
        writtenOffUsd: Number(s.written_off_usd ?? 0),
        outstandingUsd: Number(s.outstanding_usd ?? 0),
        cogsUsd,
        grossProfitUsd: round4(Number(s.total_usd ?? 0) - cogsUsd),
      };
    });

    const trendPoints = activeSalesFiltered
      .filter((s) => s.status !== 'VOIDED')
      .map((s) => {
        const its = itemsBySale.get(s.id) ?? [];
        const cogsUsd = round4(
          its.reduce((sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0), 0),
        );
        const totalUsd = Number(s.total_usd ?? 0);
        return {
          date: toPhnomPenhDateStr(s.created_at),
          primaryUsd: totalUsd,
          secondaryUsd: cogsUsd,
          tertiaryUsd: round4(totalUsd - cogsUsd),
          count: 1,
        };
      });

    const columns: ReportExportColumn[] = [
      { key: 'date', header: 'Date', format: 'date', width: 14 },
      { key: 'invoiceNumber', header: 'Invoice #', width: 18 },
      { key: 'customer', header: 'Customer', width: 26 },
      { key: 'staff', header: 'Staff', width: 22 },
      { key: 'status', header: 'Status', width: 14 },
      { key: 'currency', header: 'Currency', width: 10 },
      { key: 'totalUsd', header: 'Total (USD)', format: 'currency_usd', width: 15 },
      { key: 'paidUsd', header: 'Paid (USD)', format: 'currency_usd', width: 15 },
      { key: 'writtenOffUsd', header: 'Written Off (USD)', format: 'currency_usd', width: 16 },
      { key: 'outstandingUsd', header: 'Debt (USD)', format: 'currency_usd', width: 15 },
      { key: 'cogsUsd', header: 'COGS (USD)', format: 'currency_usd', width: 15 },
      { key: 'grossProfitUsd', header: 'Gross Profit (USD)', format: 'currency_usd', width: 18 },
    ];

    const nonVoidRows = rows.filter((r) => r.status !== 'VOIDED');
    return {
      reportType,
      titleEn: 'Sales Report',
      titleKm: 'របាយការណ៍លក់',
      columns,
      rows,
      trendPoints,
      summary: {
        invoiceCount: rows.length,
        totalDiscountUsd: round4(nonVoidRows.reduce((s, r) => s + r.discountUsd, 0)),
        totalSalesUsd: round4(nonVoidRows.reduce((s, r) => s + r.totalUsd, 0)),
        totalPaidUsd: round4(nonVoidRows.reduce((s, r) => s + r.paidUsd, 0)),
        totalWrittenOffUsd: round4(nonVoidRows.reduce((s, r) => s + r.writtenOffUsd, 0)),
        totalOutstandingUsd: round4(nonVoidRows.reduce((s, r) => s + r.outstandingUsd, 0)),
      },
    };
  }

  if (reportType === 'purchases') {
    const pos = await fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('purchase_orders')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });
      if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
      if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
      if (filters.supplierId) q = q.eq('supplier_id', filters.supplierId);
      if (filters.staffId) q = q.eq('created_by', filters.staffId);
      if (filters.status) q = q.eq('status', filters.status);
      return q.range(from, to);
    });

    const poItems = await fetchInChunks(
      pos.map((po) => po.id),
      (ids) =>
        adminClient
          .from('purchase_order_items')
          .select('purchase_order_id, variant_id, ordered_qty_pcs, received_qty_pcs, line_total_usd')
          .in('purchase_order_id', ids),
    );

    const itemsByPo = new Map<string, typeof poItems>();
    for (const it of poItems) {
      const list = itemsByPo.get(it.purchase_order_id) ?? [];
      list.push(it);
      itemsByPo.set(it.purchase_order_id, list);
    }

    const filteredPos = pos.filter((po) => {
      if (!filters.productId && !filters.categoryId && !filters.variantId) return true;
      return (itemsByPo.get(po.id) ?? []).some((it) => matchesProductHierarchy(it.variant_id));
    });

    const rows = filteredPos.map((po) => {
      const sup = supplierById.get(po.supplier_id);
      const staff = po.created_by ? userById.get(po.created_by) : null;
      const its = itemsByPo.get(po.id) ?? [];
      return {
        date: toPhnomPenhDateStr(po.created_at),
        poNumber: po.po_number,
        supplier: sup ? `${sup.code} - ${sup.name_en}` : '—',
        staff: staff?.full_name_en ?? '—',
        status: po.status,
        orderedPcs: its.reduce((s, i) => s + Number(i.ordered_qty_pcs ?? 0), 0),
        receivedPcs: its.reduce((s, i) => s + Number(i.received_qty_pcs ?? 0), 0),
        currency: po.currency_code,
        totalUsd: Number(po.subtotal_usd ?? 0),
      };
    });

    const trendPoints = filteredPos
      .filter((po) => po.status !== 'CANCELLED')
      .map((po) => ({
        date: toPhnomPenhDateStr(po.created_at),
        primaryUsd: Number(po.subtotal_usd ?? 0),
        count: 1,
      }));

    const columns: ReportExportColumn[] = [
      { key: 'date', header: 'Date', format: 'date', width: 14 },
      { key: 'poNumber', header: 'PO #', width: 18 },
      { key: 'supplier', header: 'Supplier', width: 26 },
      { key: 'staff', header: 'Created By', width: 20 },
      { key: 'status', header: 'Status', width: 18 },
      { key: 'orderedPcs', header: 'Ordered (PCS)', format: 'integer', width: 14 },
      { key: 'receivedPcs', header: 'Received (PCS)', format: 'integer', width: 14 },
      { key: 'currency', header: 'Currency', width: 10 },
      { key: 'totalUsd', header: 'Total (USD)', format: 'currency_usd', width: 16 },
    ];

    return {
      reportType,
      titleEn: 'Purchase Report',
      titleKm: 'របាយការណ៍បញ្ជាទិញ',
      columns,
      rows,
      trendPoints,
      summary: {
        poCount: rows.length,
        totalOrderedUsd: round4(rows.filter((r) => r.status !== 'CANCELLED').reduce((s, r) => s + r.totalUsd, 0)),
      },
    };
  }

  if (reportType === 'stock') {
    const [balances, locations] = await Promise.all([
      fetchAllPaginated((from, to) => {
        let q = adminClient
          .from('inventory_balances')
          .select('*')
          .order('updated_at', { ascending: false })
          .order('id', { ascending: false });
        if (filters.status) {
          q = q.eq('stock_condition', filters.status);
        } else if (typeof (q as { neq?: unknown }).neq === 'function') {
          q = q.neq('stock_condition', 'RETURN_PENDING');
        }
        return q.range(from, to);
      }),
      fetchAllPaginated((from, to) =>
        adminClient
          .from('warehouse_locations')
          .select('id, location_code')
          .order('id', { ascending: true })
          .range(from, to),
      ),
    ]);
    const locById = new Map(locations.map((l) => [l.id, l.location_code]));

    const rows = balances
      .filter((b) => (filters.status ? true : b.stock_condition !== 'RETURN_PENDING'))
      .filter((b) => matchesProductHierarchy(b.variant_id))
      .map((b) => {
        const v = variantById.get(b.variant_id);
        const prod = v ? productById.get(v.product_id) : null;
        const cat = prod ? categoryById.get(prod.category_id) : null;
        const qty = Number(b.quantity_pcs ?? 0);
        const wac = Number(b.wac_usd_snapshot ?? 0);
        return {
          sku: v?.sku ?? '—',
          productName: prod ? `${prod.name_en} / ${prod.name_km}` : '—',
          category: cat?.name_en ?? '—',
          location: locById.get(b.location_id) ?? 'WH-MAIN',
          condition: b.stock_condition,
          quantityPcs: qty,
          wacUsd: wac,
          valuationUsd: round4(qty * wac),
        };
      });

    const columns: ReportExportColumn[] = [
      { key: 'sku', header: 'Variant SKU', width: 20 },
      { key: 'productName', header: 'Product', width: 32 },
      { key: 'category', header: 'Category', width: 18 },
      { key: 'location', header: 'Location', width: 14 },
      { key: 'condition', header: 'Condition', width: 12 },
      { key: 'quantityPcs', header: 'Qty (PCS)', format: 'integer', width: 12 },
      { key: 'wacUsd', header: 'WAC (USD)', format: 'currency_usd', width: 14 },
      { key: 'valuationUsd', header: 'Valuation (USD)', format: 'currency_usd', width: 16 },
    ];

    const ranking: ReportRankingItem[] = [...rows]
      .sort((a, b) => b.valuationUsd - a.valuationUsd)
      .slice(0, 10)
      .map((r) => ({
        key: r.sku,
        labelEn: r.sku,
        labelKm: r.sku,
        subLabel: `${r.quantityPcs.toLocaleString()} PCS`,
        valueUsd: r.valuationUsd,
        secondaryValue: r.quantityPcs,
      }));

    const availableRows = rows.filter((r) => r.condition === 'AVAILABLE');
    const damagedRows = rows.filter((r) => r.condition === 'DAMAGED');
    const lostRows = rows.filter((r) => r.condition === 'LOST');

    const availablePcs = availableRows.reduce((s, r) => s + r.quantityPcs, 0);
    const availableValuationUsd = round4(availableRows.reduce((s, r) => s + r.valuationUsd, 0));
    const damagedPcs = damagedRows.reduce((s, r) => s + r.quantityPcs, 0);
    const damagedValuationUsd = round4(damagedRows.reduce((s, r) => s + r.valuationUsd, 0));
    const lostPcs = lostRows.reduce((s, r) => s + r.quantityPcs, 0);
    const lostValuationUsd = round4(lostRows.reduce((s, r) => s + r.valuationUsd, 0));
    const grossAllConditionsValuationUsd = round4(rows.reduce((s, r) => s + r.valuationUsd, 0));

    return {
      reportType,
      titleEn: 'Stock Valuation & Inventory Report',
      titleKm: 'របាយការណ៍ស្តុក និងតម្លៃទំនិញ',
      columns,
      rows,
      ranking,
      summary: {
        totalLines: rows.length,
        totalPcs: !filters.status ? availablePcs : rows.reduce((s, r) => s + r.quantityPcs, 0),
        totalValuationUsd: !filters.status ? availableValuationUsd : grossAllConditionsValuationUsd,
        availablePcs,
        availableValuationUsd,
        damagedPcs,
        damagedValuationUsd,
        lostPcs,
        lostValuationUsd,
        grossAllConditionsValuationUsd,
      },
    };
  }

  if (reportType === 'expenses') {
    const expenses = await fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('expenses')
        .select('*, expense_categories(code, name_en, name_km)')
        .order('expense_date', { ascending: false })
        .order('id', { ascending: false });
      if (fromDate) q = q.gte('expense_date', fromDate);
      if (toDate) q = q.lte('expense_date', toDate);
      if (filters.staffId) q = q.eq('requested_by', filters.staffId);
      if (filters.status) q = q.eq('status', filters.status);
      return q.range(from, to);
    });

    const rows = expenses.map((ex) => {
      const catRel = ex.expense_categories as { name_en?: string } | null;
      const reqUser = userById.get(ex.requested_by);
      return {
        date: ex.expense_date,
        expenseNumber: ex.expense_number,
        category: catRel?.name_en ?? '—',
        title: ex.title_en,
        vendor: ex.vendor_name ?? '—',
        staff: reqUser?.full_name_en ?? '—',
        status: ex.status,
        amountUsd: Number(ex.amount_usd ?? 0),
        paidUsd: Number(ex.paid_usd ?? 0),
        outstandingUsd: Number(ex.outstanding_usd ?? 0),
      };
    });

    const columns: ReportExportColumn[] = [
      { key: 'date', header: 'Date', format: 'date', width: 14 },
      { key: 'expenseNumber', header: 'Expense #', width: 18 },
      { key: 'category', header: 'Category', width: 20 },
      { key: 'title', header: 'Description', width: 28 },
      { key: 'vendor', header: 'Vendor', width: 20 },
      { key: 'staff', header: 'Requested By', width: 18 },
      { key: 'status', header: 'Status', width: 14 },
      { key: 'amountUsd', header: 'Amount (USD)', format: 'currency_usd', width: 15 },
      { key: 'paidUsd', header: 'Paid (USD)', format: 'currency_usd', width: 15 },
      { key: 'outstandingUsd', header: 'Unpaid (USD)', format: 'currency_usd', width: 15 },
    ];

    const approvedTrendRows = rows.filter((r) =>
      ['APPROVED', 'PARTIAL_PAID', 'PAID'].includes(r.status),
    );
    const trendPoints = approvedTrendRows.map((r) => ({
      date: r.date,
      primaryUsd: r.amountUsd,
      secondaryUsd: r.paidUsd,
      tertiaryUsd: r.outstandingUsd,
      count: 1,
    }));

    return {
      reportType,
      titleEn: 'Expense Report',
      titleKm: 'របាយការណ៍ចំណាយ',
      columns,
      rows,
      trendPoints,
      summary: {
        expenseCount: rows.length,
        approvedCount: approvedTrendRows.length,
        totalApprovedUsd: round4(approvedTrendRows.reduce((s, r) => s + r.amountUsd, 0)),
        totalPaidUsd: round4(approvedTrendRows.reduce((s, r) => s + r.paidUsd, 0)),
        pendingSubmittedUsd: round4(
          rows
            .filter((r) => ['DRAFT', 'SUBMITTED', 'PENDING'].includes(r.status))
            .reduce((s, r) => s + r.amountUsd, 0),
        ),
        rejectedUsd: round4(
          rows
            .filter((r) => r.status === 'REJECTED')
            .reduce((s, r) => s + r.amountUsd, 0),
        ),
      },
    };
  }

  if (reportType === 'gross-profit') {
    const rawSalesList = await fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('sales')
        .select('id, status, customer_id, seller_id, subtotal_usd, discount_usd, total_usd, created_at')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (typeof (q as { neq?: unknown }).neq === 'function') {
        q = q.neq('status', 'VOIDED');
      }
      if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
      if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
      if (filters.customerId) q = q.eq('customer_id', filters.customerId);
      if (filters.staffId) q = q.eq('seller_id', filters.staffId);
      return q.range(from, to);
    });
    const validSalesList = rawSalesList.filter((s) => s.status !== 'VOIDED');

    const saleItems = await fetchInChunks(
      validSalesList.map((s) => s.id),
      (ids) =>
        adminClient
          .from('sale_items')
          .select('sale_id, variant_id, quantity_pcs, returned_qty_pcs, line_total_usd, cost_wac_usd_snapshot')
          .in('sale_id', ids),
    );

    const saleDateById = new Map<string, string>();
    const saleItemSumById = new Map<string, number>();
    for (const it of saleItems) {
      saleItemSumById.set(it.sale_id, (saleItemSumById.get(it.sale_id) ?? 0) + Number(it.line_total_usd ?? 0));
    }
    const saleNetFactorById = new Map<string, number>();
    for (const s of validSalesList) {
      saleDateById.set(s.id, toPhnomPenhDateStr(s.created_at));
      const rawDiscount = Number((s as { discount_usd?: number | null }).discount_usd ?? 0);
      const itemSum = saleItemSumById.get(s.id) ?? 0;
      const baseSubtotal = Number((s as { subtotal_usd?: number | null }).subtotal_usd ?? itemSum) || itemSum;
      const factor =
        rawDiscount > 0 && baseSubtotal > 0
          ? Math.max(0, baseSubtotal - rawDiscount) / baseSubtotal
          : 1;
      saleNetFactorById.set(s.id, factor);
    }

    const byVariant = new Map<
      string,
      { sku: string; productName: string; category: string; netQty: number; revenueUsd: number; cogsUsd: number }
    >();
    const gpTrendPoints: Array<{
      date: string;
      primaryUsd: number;
      secondaryUsd: number;
      tertiaryUsd: number;
      count: number;
    }> = [];

    for (const it of saleItems) {
      if (!matchesProductHierarchy(it.variant_id)) continue;
      const v = variantById.get(it.variant_id);
      const prod = v ? productById.get(v.product_id) : null;
      const cat = prod ? categoryById.get(prod.category_id) : null;
      const qtySold = Math.max(0, Number(it.quantity_pcs) - Number(it.returned_qty_pcs ?? 0));
      const netFactor = saleNetFactorById.get(it.sale_id) ?? 1;
      const unitRev =
        Number(it.quantity_pcs) > 0
          ? (Number(it.line_total_usd) * netFactor) / Number(it.quantity_pcs)
          : 0;
      const rev = round4(qtySold * unitRev);
      const cogs = round4(qtySold * Number(it.cost_wac_usd_snapshot ?? 0));
      const saleDate = saleDateById.get(it.sale_id);
      if (saleDate) {
        gpTrendPoints.push({
          date: saleDate,
          primaryUsd: rev,
          secondaryUsd: cogs,
          tertiaryUsd: round4(rev - cogs),
          count: qtySold,
        });
      }

      const cur = byVariant.get(it.variant_id) ?? {
        sku: v?.sku ?? '—',
        productName: prod ? `${prod.name_en} / ${prod.name_km}` : '—',
        category: cat?.name_en ?? '—',
        netQty: 0,
        revenueUsd: 0,
        cogsUsd: 0,
      };
      cur.netQty += qtySold;
      cur.revenueUsd = round4(cur.revenueUsd + rev);
      cur.cogsUsd = round4(cur.cogsUsd + cogs);
      byVariant.set(it.variant_id, cur);
    }

    const rows = Array.from(byVariant.values()).map((r) => {
      const gp = round4(r.revenueUsd - r.cogsUsd);
      const marginPct = r.revenueUsd > 0 ? round4((gp / r.revenueUsd) * 100) : 0;
      return {
        sku: r.sku,
        productName: r.productName,
        category: r.category,
        netQtyPcs: r.netQty,
        revenueUsd: r.revenueUsd,
        cogsUsd: r.cogsUsd,
        grossProfitUsd: gp,
        marginPct,
      };
    });

    const columns: ReportExportColumn[] = [
      { key: 'sku', header: 'Variant SKU', width: 20 },
      { key: 'productName', header: 'Product', width: 32 },
      { key: 'category', header: 'Category', width: 18 },
      { key: 'netQtyPcs', header: 'Net Sold (PCS)', format: 'integer', width: 15 },
      { key: 'revenueUsd', header: 'Net Revenue (USD)', format: 'currency_usd', width: 18 },
      { key: 'cogsUsd', header: 'COGS (USD)', format: 'currency_usd', width: 15 },
      { key: 'grossProfitUsd', header: 'Gross Profit (USD)', format: 'currency_usd', width: 18 },
      { key: 'marginPct', header: 'Margin (%)', format: 'percent', width: 12 },
    ];

    return {
      reportType,
      titleEn: 'Gross Profit Report',
      titleKm: 'របាយការណ៍ប្រាក់ចំណេញដុល (Gross Profit)',
      columns,
      rows,
      trendPoints: gpTrendPoints,
      summary: {
        totalRevenueUsd: round4(rows.reduce((s, r) => s + r.revenueUsd, 0)),
        totalCogsUsd: round4(rows.reduce((s, r) => s + r.cogsUsd, 0)),
        totalGrossProfitUsd: round4(rows.reduce((s, r) => s + r.grossProfitUsd, 0)),
      },
    };
  }

  if (reportType === 'customer-debt') {
    const openSales = await fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('sales')
        .select('id, invoice_number, customer_id, status, total_usd, paid_usd, outstanding_usd, created_at')
        .in('status', ['PARTIAL_PAID', 'UNPAID', 'COD'])
        .gt('outstanding_usd', 0)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
      if (filters.customerId) q = q.eq('customer_id', filters.customerId);
      return q.range(from, to);
    });

    const asOfDate = toDate ? new Date(`${toDate}T23:59:59.999+07:00`) : new Date();
    const salesByCust = new Map<string, typeof openSales>();
    const walkInCodSales: typeof openSales = [];
    for (const s of openSales) {
      if (!s.customer_id) {
        if (s.status === 'COD') walkInCodSales.push(s);
        continue;
      }
      const list = salesByCust.get(s.customer_id) ?? [];
      list.push(s);
      salesByCust.set(s.customer_id, list);
    }

    const registeredRows = customers
      .filter((c) => (!filters.customerId ? true : c.id === filters.customerId))
      .map((c) => {
        const list = salesByCust.get(c.id) ?? [];
        const aging = computeDebtAgingBuckets(
          list.map((inv) => ({ outstandingUsd: Number(inv.outstanding_usd ?? 0), createdAt: inv.created_at })),
          asOfDate,
        );
        const totalOutstandingUsd = toDate
          ? aging.totalOutstandingUsd
          : Number(c.outstanding_balance_usd ?? 0);
        return {
          customerCode: c.customer_code,
          customerName: `${c.name_en} / ${c.name_km}`,
          phone: c.phone ?? '—',
          creditLimitUsd: Number(c.credit_limit_usd ?? 0),
          bucket0To30Usd: aging.bucket0To30Usd,
          bucket31To60Usd: aging.bucket31To60Usd,
          bucket61To90Usd: aging.bucket61To90Usd,
          bucketOver90Usd: aging.bucketOver90Usd,
          totalOutstandingUsd,
        };
      })
      .filter((r) => r.totalOutstandingUsd > 0.001 || Boolean(filters.customerId));

    const walkInCodAging = computeDebtAgingBuckets(
      walkInCodSales.map((inv) => ({ outstandingUsd: Number(inv.outstanding_usd ?? 0), createdAt: inv.created_at })),
      asOfDate,
    );
    const registeredCustomerDebtUsd = round4(
      registeredRows.reduce((s, r) => s + r.totalOutstandingUsd, 0),
    );
    const walkInCodOutstandingUsd = round4(walkInCodAging.totalOutstandingUsd);
    const rows =
      !filters.customerId && walkInCodOutstandingUsd > 0.001
        ? [
            ...registeredRows,
            {
              customerCode: 'WALK-IN-COD',
              customerName: 'Walk-in COD Parcels / ការលក់ COD អតិថិជនទូទៅ',
              phone: '—',
              creditLimitUsd: 0,
              bucket0To30Usd: walkInCodAging.bucket0To30Usd,
              bucket31To60Usd: walkInCodAging.bucket31To60Usd,
              bucket61To90Usd: walkInCodAging.bucket61To90Usd,
              bucketOver90Usd: walkInCodAging.bucketOver90Usd,
              totalOutstandingUsd: walkInCodOutstandingUsd,
            },
          ]
        : registeredRows;

    const columns: ReportExportColumn[] = [
      { key: 'customerCode', header: 'Code', width: 14 },
      { key: 'customerName', header: 'Customer', width: 30 },
      { key: 'phone', header: 'Phone', width: 16 },
      { key: 'creditLimitUsd', header: 'Credit Limit', format: 'currency_usd', width: 15 },
      { key: 'bucket0To30Usd', header: '0-30 Days', format: 'currency_usd', width: 14 },
      { key: 'bucket31To60Usd', header: '31-60 Days', format: 'currency_usd', width: 14 },
      { key: 'bucket61To90Usd', header: '61-90 Days', format: 'currency_usd', width: 14 },
      { key: 'bucketOver90Usd', header: '90+ Days', format: 'currency_usd', width: 14 },
      { key: 'totalOutstandingUsd', header: 'Total Debt (USD)', format: 'currency_usd', width: 16 },
    ];

    const ranking: ReportRankingItem[] = [...rows]
      .filter((r) => r.totalOutstandingUsd > 0)
      .sort((a, b) => b.totalOutstandingUsd - a.totalOutstandingUsd)
      .slice(0, 10)
      .map((r) => ({
        key: r.customerCode,
        labelEn: r.customerName.split(' / ')[0] || r.customerCode,
        labelKm: r.customerName.split(' / ')[1] || r.customerName,
        subLabel: r.customerCode,
        valueUsd: r.totalOutstandingUsd,
      }));

    return {
      reportType,
      titleEn: 'Customer Debt & Aging Report',
      titleKm: 'របាយការណ៍បំណុលអតិថិជន',
      columns,
      rows,
      ranking,
      summary: {
        totalDebtUsd: round4(rows.reduce((s, r) => s + r.totalOutstandingUsd, 0)),
        registeredCustomerDebtUsd,
        walkInCodOutstandingUsd,
      },
    };
  }

  if (reportType === 'supplier-debt') {
    const [pos, receipts] = await Promise.all([
      fetchAllPaginated((from, to) => {
        let q = adminClient.from('purchase_orders').select('id, supplier_id').order('id', { ascending: true });
        if (filters.supplierId) q = q.eq('supplier_id', filters.supplierId);
        return q.range(from, to);
      }),
      fetchAllPaginated((from, to) =>
        adminClient
          .from('purchase_receipts')
          .select('id, purchase_order_id, status, confirmed_at, created_at')
          .eq('status', 'CONFIRMED')
          .order('id', { ascending: true })
          .range(from, to),
      ),
    ]);

    const poSupMap = new Map(pos.map((p) => [p.id, p.supplier_id]));
    const filteredReceipts = receipts.filter((rec) => {
      if (!inDateRange(rec.confirmed_at ?? rec.created_at, filters.from, filters.to)) return false;
      const supId = poSupMap.get(rec.purchase_order_id);
      if (!supId) return false;
      return !filters.supplierId || supId === filters.supplierId;
    });
    const receiptIds = filteredReceipts.map((r) => r.id);

    const [receiptItems, purchaseReturns, allocs] = await Promise.all([
      fetchInChunks(receiptIds, (ids) =>
        adminClient
          .from('purchase_receipt_items')
          .select('id, receipt_id, received_qty_pcs, received_unit_cost_usd')
          .in('receipt_id', ids),
      ),
      fetchInChunks(receiptIds, (ids) =>
        adminClient
          .from('purchase_returns')
          .select('receipt_id, total_payable_reduction_usd')
          .in('receipt_id', ids),
      ),
      fetchInChunks(receiptIds, (ids) =>
        adminClient
          .from('payment_allocations')
          .select('purchase_receipt_id, allocated_usd, is_reversed')
          .in('purchase_receipt_id', ids)
          .eq('is_reversed', false),
      ),
    ]);

    const costAdjs = await fetchInChunks(
      receiptItems.map((ri) => ri.id),
      (ids) =>
        adminClient
          .from('post_receipt_cost_adjustments')
          .select('receipt_item_id, received_qty_pcs, old_unit_cost_usd, new_unit_cost_usd')
          .eq('status', 'APPROVED')
          .in('receipt_item_id', ids),
    );

    const itemRecMap = new Map<string, string>();
    const baseByRec = new Map<string, number>();
    for (const ri of receiptItems) {
      itemRecMap.set(ri.id, ri.receipt_id);
      baseByRec.set(
        ri.receipt_id,
        round4((baseByRec.get(ri.receipt_id) ?? 0) + Number(ri.received_qty_pcs) * Number(ri.received_unit_cost_usd)),
      );
    }
    const adjByRec = new Map<string, number>();
    for (const ca of costAdjs) {
      const rId = itemRecMap.get(ca.receipt_item_id);
      if (!rId) continue;
      adjByRec.set(
        rId,
        round4((adjByRec.get(rId) ?? 0) + Number(ca.received_qty_pcs) * (Number(ca.new_unit_cost_usd) - Number(ca.old_unit_cost_usd))),
      );
    }
    const retByRec = new Map<string, number>();
    for (const pr of purchaseReturns) {
      retByRec.set(pr.receipt_id, round4((retByRec.get(pr.receipt_id) ?? 0) + Number(pr.total_payable_reduction_usd ?? 0)));
    }
    const paidByRec = new Map<string, number>();
    for (const al of allocs) {
      if (!al.purchase_receipt_id) continue;
      paidByRec.set(al.purchase_receipt_id, round4((paidByRec.get(al.purchase_receipt_id) ?? 0) + Number(al.allocated_usd ?? 0)));
    }

    const totalsBySup = new Map<string, { payable: number; paid: number; outstanding: number }>();
    for (const rec of filteredReceipts) {
      const supId = poSupMap.get(rec.purchase_order_id);
      if (!supId) continue;
      const total = round4(Math.max(0, (baseByRec.get(rec.id) ?? 0) + (adjByRec.get(rec.id) ?? 0) - (retByRec.get(rec.id) ?? 0)));
      const paid = paidByRec.get(rec.id) ?? 0;
      const out = round4(Math.max(0, total - paid));
      const cur = totalsBySup.get(supId) ?? { payable: 0, paid: 0, outstanding: 0 };
      totalsBySup.set(supId, {
        payable: round4(cur.payable + total),
        paid: round4(cur.paid + paid),
        outstanding: round4(cur.outstanding + out),
      });
    }

    const rows = suppliers
      .filter((s) => (!filters.supplierId ? true : s.id === filters.supplierId))
      .map((s) => {
        const t = totalsBySup.get(s.id) ?? { payable: 0, paid: 0, outstanding: 0 };
        return {
          supplierCode: s.code,
          supplierName: `${s.name_en} / ${s.name_km}`,
          phone: s.phone ?? '—',
          paymentTermsDays: s.payment_terms_days,
          totalPayableUsd: t.payable,
          totalPaidUsd: t.paid,
          outstandingUsd: t.outstanding,
        };
      })
      .filter(
        (r) =>
          r.outstandingUsd > 0.001 ||
          (Boolean(filters.from || filters.to) && r.totalPayableUsd > 0.001) ||
          Boolean(filters.supplierId),
      );

    const columns: ReportExportColumn[] = [
      { key: 'supplierCode', header: 'Code', width: 14 },
      { key: 'supplierName', header: 'Supplier', width: 30 },
      { key: 'phone', header: 'Phone', width: 16 },
      { key: 'paymentTermsDays', header: 'Terms (Days)', format: 'integer', width: 14 },
      { key: 'totalPayableUsd', header: 'Total Payable (USD)', format: 'currency_usd', width: 18 },
      { key: 'totalPaidUsd', header: 'Total Paid (USD)', format: 'currency_usd', width: 16 },
      { key: 'outstandingUsd', header: 'Outstanding Debt (USD)', format: 'currency_usd', width: 20 },
    ];

    const ranking: ReportRankingItem[] = [...rows]
      .filter((r) => r.outstandingUsd > 0)
      .sort((a, b) => b.outstandingUsd - a.outstandingUsd)
      .slice(0, 10)
      .map((r) => ({
        key: r.supplierCode,
        labelEn: r.supplierName.split(' / ')[0] || r.supplierCode,
        labelKm: r.supplierName.split(' / ')[1] || r.supplierName,
        subLabel: r.supplierCode,
        valueUsd: r.outstandingUsd,
      }));

    return {
      reportType,
      titleEn: 'Supplier Debt & Payables Report',
      titleKm: 'របាយការណ៍បំណុលអ្នកផ្គត់ផ្គង់',
      columns,
      rows,
      ranking,
      summary: {
        totalOutstandingUsd: round4(rows.reduce((s, r) => s + r.outstandingUsd, 0)),
      },
    };
  }

  if (reportType === 'cod-stuck') {
    const codSales = await fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('sales')
        .select(
          'id, invoice_number, created_at, updated_at, failed_at, status, delivery_status, courier_name, customer_id, customer_name_snapshot, seller_id, outstanding_usd, notes',
        )
        .eq('status', 'COD')
        .in('delivery_status', ['FAILED', 'IN_TRANSIT'])
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
      if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
      if (filters.customerId) q = q.eq('customer_id', filters.customerId);
      if (filters.staffId) q = q.eq('seller_id', filters.staffId);
      if (filters.status) q = q.eq('delivery_status', filters.status.toUpperCase());
      return q.range(from, to);
    });

    const rows = codSales
      .map((s) => {
        const stuckEval = isCodOrderStuck(
          {
            status: s.status,
            delivery_status: s.delivery_status,
            failed_at: s.failed_at,
            updated_at: s.updated_at,
            created_at: s.created_at,
          },
          filters.stuckDays,
        );
        if (!stuckEval.stuck) return null;
        const cust = s.customer_id ? customerById.get(s.customer_id) : null;
        return {
          invoiceNumber: s.invoice_number,
          createdAt: toPhnomPenhDateStr(s.created_at),
          customer: cust ? `${cust.customer_code} - ${cust.name_en}` : s.customer_name_snapshot || 'Walk-in',
          courier: s.courier_name || '—',
          deliveryStatus: s.delivery_status || '—',
          failedAt: s.failed_at ? toPhnomPenhDateStr(s.failed_at) : '—',
          ageDays: stuckEval.ageDays,
          outstandingUsd: Number(s.outstanding_usd ?? 0),
          notes: s.notes || '—',
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => b.ageDays - a.ageDays);

    const columns: ReportExportColumn[] = [
      { key: 'invoiceNumber', header: 'Invoice #', width: 18 },
      { key: 'createdAt', header: 'Order Date', format: 'date', width: 14 },
      { key: 'customer', header: 'Customer', width: 26 },
      { key: 'courier', header: 'Courier', width: 20 },
      { key: 'deliveryStatus', header: 'COD Status', width: 15 },
      { key: 'failedAt', header: 'Failed At', format: 'date', width: 14 },
      { key: 'ageDays', header: 'Stuck Days', format: 'integer', width: 12 },
      { key: 'outstandingUsd', header: 'At Risk (USD)', format: 'currency_usd', width: 16 },
      { key: 'notes', header: 'Notes', width: 32 },
    ];

    const ranking: ReportRankingItem[] = [...rows]
      .sort((a, b) => b.outstandingUsd - a.outstandingUsd)
      .slice(0, 10)
      .map((r) => ({
        key: r.invoiceNumber,
        labelEn: `${r.invoiceNumber} (${r.courier})`,
        labelKm: `${r.invoiceNumber} (${r.courier})`,
        subLabel: `${r.ageDays}d`,
        valueUsd: r.outstandingUsd,
        secondaryValue: r.ageDays,
      }));

    return {
      reportType,
      titleEn: `Stuck COD Orders (>= ${filters.stuckDays} Days)`,
      titleKm: `របាយការណ៍ COD ជាប់គាំង (>= ${filters.stuckDays} ថ្ងៃ)`,
      columns,
      rows,
      ranking,
      summary: {
        stuckCount: rows.length,
        failedCount: rows.filter((r) => r.deliveryStatus === 'FAILED').length,
        inTransitCount: rows.filter((r) => r.deliveryStatus === 'IN_TRANSIT').length,
        totalAtRiskUsd: round4(rows.reduce((s, r) => s + r.outstandingUsd, 0)),
        thresholdDays: filters.stuckDays,
      },
    };
  }

  if (reportType === 'balance-sheet') {
    const effectiveAsOf = toDate ?? toPhnomPenhDateStr(new Date());
    const bs = await fetchBalanceSheetData({
      adminClient,
      asOfDate: effectiveAsOf,
    });

    const rows: Array<Record<string, unknown>> = [
      ...bs.assets.map((a) => ({
        section: 'ASSET',
        accountCode: a.accountCode,
        accountName: `${a.nameEn} / ${a.nameKm}`,
        balanceUsd: a.balanceUsd,
      })),
      {
        section: 'TOTAL ASSETS',
        accountCode: '',
        accountName: 'Total Assets / ទ្រព្យសកម្មសរុប',
        balanceUsd: bs.totalAssetsUsd,
      },
      ...bs.liabilities.map((l) => ({
        section: 'LIABILITY',
        accountCode: l.accountCode,
        accountName: `${l.nameEn} / ${l.nameKm}`,
        balanceUsd: l.balanceUsd,
      })),
      {
        section: 'TOTAL LIABILITIES',
        accountCode: '',
        accountName: 'Total Liabilities / បំណុលសរុប',
        balanceUsd: bs.totalLiabilitiesUsd,
      },
      ...bs.equity.map((e) => ({
        section: 'EQUITY',
        accountCode: e.accountCode,
        accountName: `${e.nameEn} / ${e.nameKm}`,
        balanceUsd: e.balanceUsd,
      })),
      {
        section: 'TOTAL EQUITY',
        accountCode: '',
        accountName: 'Total Equity / ដើមទុនសរុប',
        balanceUsd: bs.totalEquityUsd,
      },
      {
        section: 'LIABILITIES + EQUITY',
        accountCode: '',
        accountName: 'Total Liabilities & Equity / បំណុល និងដើមទុនសរុប',
        balanceUsd: bs.totalLiabilitiesAndEquityUsd,
      },
    ];

    const columns: ReportExportColumn[] = [
      { key: 'section', header: 'Section', width: 22 },
      { key: 'accountCode', header: 'Account Code', width: 16 },
      { key: 'accountName', header: 'Account Name', width: 46 },
      { key: 'balanceUsd', header: 'Balance (USD)', format: 'currency_usd', width: 18 },
    ];

    const ranking: ReportRankingItem[] = [
      ...bs.assets,
      ...bs.liabilities,
      ...bs.equity,
    ]
      .filter((item) => Math.abs(item.balanceUsd) > 0.005)
      .sort((a, b) => Math.abs(b.balanceUsd) - Math.abs(a.balanceUsd))
      .slice(0, 10)
      .map((item) => ({
        key: item.accountCode,
        labelEn: `${item.accountCode} ${item.nameEn}`,
        labelKm: `${item.accountCode} ${item.nameKm}`,
        subLabel: item.accountType,
        valueUsd: item.balanceUsd,
      }));

    return {
      reportType,
      titleEn: `Balance Sheet (As of ${bs.asOfDate})`,
      titleKm: `តារាងតុល្យការ (គិតត្រឹម ${bs.asOfDate})`,
      columns,
      rows,
      ranking,
      summary: {
        totalAssetsUsd: bs.totalAssetsUsd,
        totalLiabilitiesUsd: bs.totalLiabilitiesUsd,
        contributedEquityUsd: bs.contributedEquityUsd,
        currentNetEarningsUsd: bs.currentNetEarningsUsd,
        totalEquityUsd: bs.totalEquityUsd,
        totalLiabilitiesAndEquityUsd: bs.totalLiabilitiesAndEquityUsd,
        balanceVarianceUsd: bs.balanceVarianceUsd,
      },
    };
  }

  if (reportType === 'cash-flow') {
    const resolvedPeriod = resolveAnalyticsPeriod({
      granularity: filters.granularity,
      from: fromDate,
      to: toDate,
    });
    const cf = await fetchCashFlowData({
      adminClient,
      from: fromDate ?? resolvedPeriod.from,
      to: toDate ?? resolvedPeriod.to,
    });

    const rows: Array<Record<string, unknown>> = cf.movements.map((m) => ({
      entryDate: m.entryDate,
      entryNumber: m.entryNumber,
      sourceType: m.sourceType,
      referenceNumber: m.referenceNumber || '—',
      accountCode: m.accountCode,
      counterAccounts: m.counterAccounts,
      description: m.description,
      cashInUsd: m.cashInUsd,
      cashOutUsd: m.cashOutUsd,
      netCashUsd: m.netCashUsd,
      runningBalanceUsd: m.runningBalanceUsd,
    }));

    const columns: ReportExportColumn[] = [
      { key: 'entryDate', header: 'Date', format: 'date', width: 13 },
      { key: 'entryNumber', header: 'Journal #', width: 16 },
      { key: 'sourceType', header: 'Type', width: 16 },
      { key: 'accountCode', header: 'Cash/Bank Acct', width: 15 },
      { key: 'counterAccounts', header: 'Counter Account', width: 28 },
      { key: 'description', header: 'Description', width: 32 },
      { key: 'cashInUsd', header: 'Cash In (USD)', format: 'currency_usd', width: 16 },
      { key: 'cashOutUsd', header: 'Cash Out (USD)', format: 'currency_usd', width: 16 },
      { key: 'netCashUsd', header: 'Net Flow (USD)', format: 'currency_usd', width: 16 },
      { key: 'runningBalanceUsd', header: 'Running Cash (USD)', format: 'currency_usd', width: 18 },
    ];

    const trendPoints = cf.movements.map((m) => ({
      date: m.entryDate,
      primaryUsd: m.cashInUsd,
      secondaryUsd: m.cashOutUsd,
      tertiaryUsd: m.netCashUsd,
      count: 1,
    }));

    return {
      reportType,
      titleEn: 'Cash Flow Book (1010 Cash & 1020 Bank/QR)',
      titleKm: 'របាយការណ៍លំហូរសាច់ប្រាក់ (1010 សាច់ប្រាក់ និង 1020 ធនាគារ/QR)',
      columns,
      rows,
      trendPoints,
      summary: {
        openingTotalUsd: cf.openingTotalUsd,
        totalInflowUsd: cf.totalInflowUsd,
        totalOutflowUsd: cf.totalOutflowUsd,
        netCashChangeUsd: cf.netCashChangeUsd,
        closingTotalUsd: cf.closingTotalUsd,
        closingCashUsd: cf.closingCashUsd,
        closingBankUsd: cf.closingBankUsd,
        closingCodClearingUsd: cf.codClearingMemo.closingUsd,
      },
    };
  }

  // profit-loss (SSOT P&L computation)
  const unified = await computeUnifiedProfitAndLoss({
    adminClient,
    from: filters.from,
    to: filters.to,
  });
  const { pnl, pnlRaw } = unified;

  const rows: Array<{ lineItem: string; amountUsd: number }> = [
    { lineItem: 'Gross Sales Revenue', amountUsd: pnl.grossSalesUsd },
    { lineItem: 'Less: Sales Returns', amountUsd: -pnl.salesReturnsUsd },
    ...(pnl.manualRevenueAdjustmentUsd !== 0
      ? [{ lineItem: 'Manual Revenue Adjustments', amountUsd: pnl.manualRevenueAdjustmentUsd }]
      : []),
    { lineItem: 'Net Revenue', amountUsd: pnl.netRevenueUsd },
    { lineItem: 'Historical Sales COGS', amountUsd: pnl.historicalCogsUsd },
    { lineItem: 'Post-Receipt Sold COGS Adjustment', amountUsd: pnl.soldCogsAdjustmentUsd },
    ...(pnl.otherCogsAdjustmentUsd !== 0
      ? [{ lineItem: 'Purchase Return / Manual COGS Variance', amountUsd: pnl.otherCogsAdjustmentUsd }]
      : []),
    { lineItem: 'Gross Profit', amountUsd: pnl.grossProfitUsd },
    { lineItem: 'Operating Expenses', amountUsd: pnl.operatingExpensesUsd },
    { lineItem: 'Inventory Loss & Shortage Expense', amountUsd: pnl.inventoryLossExpenseUsd },
    { lineItem: 'Non-Inventory Shipping Expense', amountUsd: pnl.shippingExpenseUsd },
    ...(pnl.additionalExpensesUsd !== 0
      ? [{ lineItem: 'Additional / Manual Operating Expenses', amountUsd: pnl.additionalExpensesUsd }]
      : []),
    { lineItem: 'Net Profit / (Loss)', amountUsd: pnl.netProfitUsd },
    {
      lineItem: 'Remaining Inventory Cost Adjustment (Capitalized Asset)',
      amountUsd: pnl.remainingInventoryAdjustmentUsd,
    },
  ];

  const columns: ReportExportColumn[] = [
    { key: 'lineItem', header: 'Profit & Loss Statement Line', width: 46 },
    { key: 'amountUsd', header: 'Amount (USD)', format: 'currency_usd', width: 20 },
  ];

  return {
    reportType,
    titleEn: 'Profit & Loss Statement',
    titleKm: 'របាយការណ៍ប្រាក់ចំណេញ និងខាត (P&L)',
    columns,
    rows,
    pnlRaw,
    summary: pnl as unknown as Record<string, unknown>,
  };
}

function aggregateReportTrendSeries(
  period: { from: string; to: string },
  granularity: AnalyticsGranularity,
  points: NonNullable<GeneratedReportCoreResult['trendPoints']>,
): ReportTrendBucket[] {
  const descriptors = buildBucketRange(period.from, period.to, granularity);
  const map = new Map<
    string,
    { primaryUsd: number; secondaryUsd: number; tertiaryUsd: number; count: number; hasSec: boolean; hasTer: boolean }
  >();
  for (const d of descriptors) {
    map.set(d.bucketKey, {
      primaryUsd: 0,
      secondaryUsd: 0,
      tertiaryUsd: 0,
      count: 0,
      hasSec: false,
      hasTer: false,
    });
  }
  for (const pt of points) {
    const dt = pt.date.slice(0, 10);
    if (dt < period.from || dt > period.to) continue;
    const key = getBucketKeyFromDate(dt, granularity);
    const acc = map.get(key);
    if (!acc) continue;
    acc.primaryUsd = round4(acc.primaryUsd + pt.primaryUsd);
    if (pt.secondaryUsd !== undefined) {
      acc.secondaryUsd = round4(acc.secondaryUsd + pt.secondaryUsd);
      acc.hasSec = true;
    }
    if (pt.tertiaryUsd !== undefined) {
      acc.tertiaryUsd = round4(acc.tertiaryUsd + pt.tertiaryUsd);
      acc.hasTer = true;
    }
    acc.count += pt.count;
  }
  return descriptors.map((d) => {
    const acc = map.get(d.bucketKey)!;
    return {
      bucketKey: d.bucketKey,
      labelEn: d.labelEn,
      labelKm: d.labelKm,
      primaryUsd: acc.primaryUsd,
      ...(acc.hasSec ? { secondaryUsd: acc.secondaryUsd } : {}),
      ...(acc.hasTer ? { tertiaryUsd: acc.tertiaryUsd } : {}),
      count: acc.count,
    };
  });
}

function mergeTrendComparison(
  current: ReportTrendBucket[],
  previous: ReportTrendBucket[] | null,
): ReportTrendBucket[] {
  if (!previous) return current;
  return current.map((cur, idx) => {
    const prev = previous[idx];
    return {
      ...cur,
      previous: prev
        ? {
            bucketKey: prev.bucketKey,
            labelEn: prev.labelEn,
            labelKm: prev.labelKm,
            primaryUsd: prev.primaryUsd,
            ...(prev.secondaryUsd !== undefined ? { secondaryUsd: prev.secondaryUsd } : {}),
            ...(prev.tertiaryUsd !== undefined ? { tertiaryUsd: prev.tertiaryUsd } : {}),
            count: prev.count,
          }
        : null,
    };
  });
}

function getReportSeriesLabels(reportType: ReportTypeKey): ReportAnalyticsPayload['seriesLabels'] {
  switch (reportType) {
    case 'sales':
      return {
        primaryEn: 'Total Sales ($)',
        primaryKm: 'ការលក់សរុប ($)',
        secondaryEn: 'COGS ($)',
        secondaryKm: 'ថ្លៃដើម ($)',
        tertiaryEn: 'Gross Profit ($)',
        tertiaryKm: 'ប្រាក់ចំណេញដុល ($)',
      };
    case 'purchases':
      return {
        primaryEn: 'Purchase Total ($)',
        primaryKm: 'តម្លៃបញ្ជាទិញ ($)',
      };
    case 'expenses':
      return {
        primaryEn: 'Total Expenses ($)',
        primaryKm: 'ចំណាយសរុប ($)',
        secondaryEn: 'Paid ($)',
        secondaryKm: 'បានទូទាត់ ($)',
        tertiaryEn: 'Unpaid ($)',
        tertiaryKm: 'មិនទាន់ទូទាត់ ($)',
      };
    case 'gross-profit':
      return {
        primaryEn: 'Net Revenue ($)',
        primaryKm: 'ចំណូលសុទ្ធ ($)',
        secondaryEn: 'COGS ($)',
        secondaryKm: 'ថ្លៃដើម ($)',
        tertiaryEn: 'Gross Profit ($)',
        tertiaryKm: 'ប្រាក់ចំណេញដុល ($)',
      };
    case 'profit-loss':
      return {
        primaryEn: 'Net Revenue ($)',
        primaryKm: 'ចំណូលសុទ្ធ ($)',
        secondaryEn: 'Total Expenses ($)',
        secondaryKm: 'ចំណាយសរុប ($)',
        tertiaryEn: 'Net Profit ($)',
        tertiaryKm: 'ប្រាក់ចំណេញសុទ្ធ ($)',
      };
    case 'stock':
      return { primaryEn: 'Stock Valuation ($)', primaryKm: 'តម្លៃស្តុក ($)' };
    case 'customer-debt':
      return { primaryEn: 'Customer Debt ($)', primaryKm: 'បំណុលអតិថិជន ($)' };
    case 'supplier-debt':
      return { primaryEn: 'Supplier Debt ($)', primaryKm: 'បំណុលអ្នកផ្គត់ផ្គង់ ($)' };
    case 'cod-stuck':
      return { primaryEn: 'At-Risk COD ($)', primaryKm: 'ទឹកប្រាក់ជាប់គាំង ($)' };
    case 'balance-sheet':
      return { primaryEn: 'Account Balance ($)', primaryKm: 'សមតុល្យគណនី ($)' };
    case 'cash-flow':
      return {
        primaryEn: 'Cash In ($)',
        primaryKm: 'ប្រាក់ចូល ($)',
        secondaryEn: 'Cash Out ($)',
        secondaryKm: 'ប្រាក់ចេញ ($)',
        tertiaryEn: 'Net Cash Flow ($)',
        tertiaryKm: 'លំហូរសាច់ប្រាក់សុទ្ធ ($)',
      };
  }
}

function buildGenericComparisonRows(
  reportType: ReportTypeKey,
  currentSummary: Record<string, unknown>,
  previousSummary: Record<string, unknown>,
  currentRows: Array<Record<string, unknown>>,
  previousRows: Array<Record<string, unknown>>,
): ReportComparisonRow[] {
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (reportType === 'sales') {
    const curCogs = round4(currentRows.reduce((s, r) => s + num(r.cogsUsd), 0));
    const prevCogs = round4(previousRows.reduce((s, r) => s + num(r.cogsUsd), 0));
    const curGp = round4(num(currentSummary.totalSalesUsd) - curCogs);
    const prevGp = round4(num(previousSummary.totalSalesUsd) - prevCogs);
    return [
      buildComparisonRow({
        metricKey: 'totalSalesUsd',
        labelEn: 'Total Sales (USD)',
        labelKm: 'ការលក់សរុប ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalSalesUsd),
        previousValue: num(previousSummary.totalSalesUsd),
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'totalPaidUsd',
        labelEn: 'Total Collected (USD)',
        labelKm: 'ប្រាក់ប្រមូលបាន ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalPaidUsd),
        previousValue: num(previousSummary.totalPaidUsd),
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'totalOutstandingUsd',
        labelEn: 'Outstanding Debt (USD)',
        labelKm: 'បំណុលនៅជំពាក់ ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalOutstandingUsd),
        previousValue: num(previousSummary.totalOutstandingUsd),
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'totalCogsUsd',
        labelEn: 'Total COGS (USD)',
        labelKm: 'ថ្លៃដើមទំនិញ ($)',
        format: 'currency_usd',
        currentValue: curCogs,
        previousValue: prevCogs,
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'grossProfitUsd',
        labelEn: 'Gross Profit (USD)',
        labelKm: 'ប្រាក់ចំណេញដុល ($)',
        format: 'currency_usd',
        currentValue: curGp,
        previousValue: prevGp,
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'invoiceCount',
        labelEn: 'Invoice Count',
        labelKm: 'ចំនួនវិក្កយបត្រ',
        format: 'integer',
        currentValue: num(currentSummary.invoiceCount),
        previousValue: num(previousSummary.invoiceCount),
        higherIsBetter: true,
      }),
    ];
  }

  if (reportType === 'purchases') {
    const curOrdPcs = currentRows.reduce((s, r) => s + num(r.orderedPcs), 0);
    const prevOrdPcs = previousRows.reduce((s, r) => s + num(r.orderedPcs), 0);
    const curRecPcs = currentRows.reduce((s, r) => s + num(r.receivedPcs), 0);
    const prevRecPcs = previousRows.reduce((s, r) => s + num(r.receivedPcs), 0);
    return [
      buildComparisonRow({
        metricKey: 'totalOrderedUsd',
        labelEn: 'Total Ordered (USD)',
        labelKm: 'ទឹកប្រាក់បញ្ជាទិញសរុប ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalOrderedUsd),
        previousValue: num(previousSummary.totalOrderedUsd),
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'orderedPcs',
        labelEn: 'Ordered Quantity (PCS)',
        labelKm: 'បរិមាណបញ្ជាទិញ (PCS)',
        format: 'integer',
        currentValue: curOrdPcs,
        previousValue: prevOrdPcs,
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'receivedPcs',
        labelEn: 'Received Quantity (PCS)',
        labelKm: 'បរិមាណទទួលបាន (PCS)',
        format: 'integer',
        currentValue: curRecPcs,
        previousValue: prevRecPcs,
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'poCount',
        labelEn: 'Purchase Orders',
        labelKm: 'ចំនួនបញ្ជាទិញ (PO)',
        format: 'integer',
        currentValue: num(currentSummary.poCount),
        previousValue: num(previousSummary.poCount),
        higherIsBetter: true,
      }),
    ];
  }

  if (reportType === 'expenses') {
    const curUnpaid = round4(currentRows.reduce((s, r) => s + num(r.outstandingUsd), 0));
    const prevUnpaid = round4(previousRows.reduce((s, r) => s + num(r.outstandingUsd), 0));
    return [
      buildComparisonRow({
        metricKey: 'totalApprovedUsd',
        labelEn: 'Approved Expenses (USD)',
        labelKm: 'ចំណាយដែលបានអនុម័ត ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalApprovedUsd),
        previousValue: num(previousSummary.totalApprovedUsd),
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'totalPaidUsd',
        labelEn: 'Paid Expenses (USD)',
        labelKm: 'ចំណាយបានទូទាត់ ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalPaidUsd),
        previousValue: num(previousSummary.totalPaidUsd),
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'totalUnpaidUsd',
        labelEn: 'Unpaid Expenses (USD)',
        labelKm: 'ចំណាយមិនទាន់ទូទាត់ ($)',
        format: 'currency_usd',
        currentValue: curUnpaid,
        previousValue: prevUnpaid,
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'expenseCount',
        labelEn: 'Expense Entries',
        labelKm: 'ចំនួនកំណត់ត្រាចំណាយ',
        format: 'integer',
        currentValue: num(currentSummary.expenseCount),
        previousValue: num(previousSummary.expenseCount),
        higherIsBetter: false,
      }),
    ];
  }

  if (reportType === 'gross-profit') {
    const curQty = currentRows.reduce((s, r) => s + num(r.netQtyPcs), 0);
    const prevQty = previousRows.reduce((s, r) => s + num(r.netQtyPcs), 0);
    const curRev = num(currentSummary.totalRevenueUsd);
    const prevRev = num(previousSummary.totalRevenueUsd);
    const curGp = num(currentSummary.totalGrossProfitUsd);
    const prevGp = num(previousSummary.totalGrossProfitUsd);
    const curMargin = curRev > 0 ? round4((curGp / curRev) * 100) : 0;
    const prevMargin = prevRev > 0 ? round4((prevGp / prevRev) * 100) : 0;
    return [
      buildComparisonRow({
        metricKey: 'totalRevenueUsd',
        labelEn: 'Net Revenue (USD)',
        labelKm: 'ចំណូលលក់សុទ្ធ ($)',
        format: 'currency_usd',
        currentValue: curRev,
        previousValue: prevRev,
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'totalCogsUsd',
        labelEn: 'COGS (USD)',
        labelKm: 'ថ្លៃដើមទំនិញ ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalCogsUsd),
        previousValue: num(previousSummary.totalCogsUsd),
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'totalGrossProfitUsd',
        labelEn: 'Gross Profit (USD)',
        labelKm: 'ប្រាក់ចំណេញដុល ($)',
        format: 'currency_usd',
        currentValue: curGp,
        previousValue: prevGp,
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'grossMarginPct',
        labelEn: 'Gross Margin (%)',
        labelKm: 'អត្រាចំណេញដុល (%)',
        format: 'percent',
        currentValue: curMargin,
        previousValue: prevMargin,
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'netQtyPcs',
        labelEn: 'Net Sold (PCS)',
        labelKm: 'បរិមាណលក់សុទ្ធ (PCS)',
        format: 'integer',
        currentValue: curQty,
        previousValue: prevQty,
        higherIsBetter: true,
      }),
    ];
  }

  if (reportType === 'supplier-debt') {
    const curPay = round4(currentRows.reduce((s, r) => s + num(r.totalPayableUsd), 0));
    const prevPay = round4(previousRows.reduce((s, r) => s + num(r.totalPayableUsd), 0));
    const curPaid = round4(currentRows.reduce((s, r) => s + num(r.totalPaidUsd), 0));
    const prevPaid = round4(previousRows.reduce((s, r) => s + num(r.totalPaidUsd), 0));
    return [
      buildComparisonRow({
        metricKey: 'totalPayableUsd',
        labelEn: 'Total Payable (USD)',
        labelKm: 'បំណុលត្រូវសងសរុប ($)',
        format: 'currency_usd',
        currentValue: curPay,
        previousValue: prevPay,
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'totalPaidUsd',
        labelEn: 'Total Paid (USD)',
        labelKm: 'ប្រាក់បានសង ($)',
        format: 'currency_usd',
        currentValue: curPaid,
        previousValue: prevPaid,
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'totalOutstandingUsd',
        labelEn: 'Outstanding Debt (USD)',
        labelKm: 'បំណុលនៅសល់ ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalOutstandingUsd),
        previousValue: num(previousSummary.totalOutstandingUsd),
        higherIsBetter: false,
      }),
    ];
  }

  if (reportType === 'balance-sheet') {
    return [
      buildComparisonRow({
        metricKey: 'totalAssetsUsd',
        labelEn: 'Total Assets (USD)',
        labelKm: 'ទ្រព្យសកម្មសរុប ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalAssetsUsd),
        previousValue: num(previousSummary.totalAssetsUsd),
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'totalLiabilitiesUsd',
        labelEn: 'Total Liabilities (USD)',
        labelKm: 'បំណុលសរុប ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalLiabilitiesUsd),
        previousValue: num(previousSummary.totalLiabilitiesUsd),
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'totalEquityUsd',
        labelEn: 'Total Equity (USD)',
        labelKm: 'ដើមទុនសរុប ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalEquityUsd),
        previousValue: num(previousSummary.totalEquityUsd),
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'currentNetEarningsUsd',
        labelEn: 'Current & Unclosed Earnings (USD)',
        labelKm: 'ប្រាក់ចំណេញបច្ចុប្បន្នមិនទាន់បិទគ្រា ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.currentNetEarningsUsd),
        previousValue: num(previousSummary.currentNetEarningsUsd),
        higherIsBetter: true,
      }),
    ];
  }

  if (reportType === 'cash-flow') {
    return [
      buildComparisonRow({
        metricKey: 'openingTotalUsd',
        labelEn: 'Opening Cash & Bank (USD)',
        labelKm: 'សមតុល្យសាច់ប្រាក់ដើមគ្រា ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.openingTotalUsd),
        previousValue: num(previousSummary.openingTotalUsd),
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'totalInflowUsd',
        labelEn: 'Total Cash Inflows (USD)',
        labelKm: 'ប្រាក់ចូលសរុប ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalInflowUsd),
        previousValue: num(previousSummary.totalInflowUsd),
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'totalOutflowUsd',
        labelEn: 'Total Cash Outflows (USD)',
        labelKm: 'ប្រាក់ចេញសរុប ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.totalOutflowUsd),
        previousValue: num(previousSummary.totalOutflowUsd),
        higherIsBetter: false,
      }),
      buildComparisonRow({
        metricKey: 'netCashChangeUsd',
        labelEn: 'Net Cash Flow (USD)',
        labelKm: 'លំហូរសាច់ប្រាក់សុទ្ធ ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.netCashChangeUsd),
        previousValue: num(previousSummary.netCashChangeUsd),
        higherIsBetter: true,
      }),
      buildComparisonRow({
        metricKey: 'closingTotalUsd',
        labelEn: 'Closing Cash & Bank (USD)',
        labelKm: 'សមតុល្យសាច់ប្រាក់ចុងគ្រា ($)',
        format: 'currency_usd',
        currentValue: num(currentSummary.closingTotalUsd),
        previousValue: num(previousSummary.closingTotalUsd),
        higherIsBetter: true,
      }),
    ];
  }

  return [];
}

async function generateReportPayload(reportType: ReportTypeKey, filters: ReportFilterParams) {
  const core = await generateReportCore(reportType, filters);
  const analyticsPeriod = resolveAnalyticsPeriod({
    granularity: filters.granularity,
    from: filters.from,
    to: filters.to,
  });
  const comparePeriod = resolveComparisonPeriod({
    period: analyticsPeriod,
    compareMode: filters.compareMode,
    compareFrom: filters.compareFrom,
    compareTo: filters.compareTo,
  });

  const isRankingReport =
    reportType === 'stock' ||
    reportType === 'customer-debt' ||
    reportType === 'supplier-debt' ||
    reportType === 'cod-stuck' ||
    reportType === 'balance-sheet';

  let series: ReportTrendBucket[] = [];
  let comparisonRows: ReportComparisonRow[] = [];

  if (reportType === 'profit-loss' && core.pnlRaw) {
    // If filters.from/to wasn't specified on the table, filter pnlRaw cleanly into analyticsPeriod for the chart
    const curPnl = buildPnlSeriesForPeriod({
      period: analyticsPeriod,
      granularity: filters.granularity,
      raw: core.pnlRaw,
    });
    const prevCore = comparePeriod
      ? await generateReportCore(reportType, {
          ...filters,
          from: comparePeriod.from,
          to: comparePeriod.to,
          compareMode: 'none',
          compareFrom: null,
          compareTo: null,
        })
      : null;
    const prevPnl =
      comparePeriod && prevCore?.pnlRaw
        ? buildPnlSeriesForPeriod({
            period: comparePeriod,
            granularity: filters.granularity,
            raw: prevCore.pnlRaw,
          })
        : null;

    const mergedPnl = mergePnlComparisonBuckets(
      curPnl.buckets,
      prevPnl ? prevPnl.buckets : null,
    );
    series = mergedPnl.map((b) => ({
      bucketKey: b.bucketKey,
      labelEn: b.labelEn,
      labelKm: b.labelKm,
      primaryUsd: b.netRevenueUsd,
      secondaryUsd: b.totalExpensesUsd,
      tertiaryUsd: b.netProfitUsd,
      count: b.orderCount,
      previous: b.previous
        ? {
            bucketKey: b.previous.bucketKey,
            labelEn: b.previous.labelEn,
            labelKm: b.previous.labelKm,
            primaryUsd: b.previous.netRevenueUsd,
            secondaryUsd: b.previous.totalExpensesUsd,
            tertiaryUsd: b.previous.netProfitUsd,
            count: b.previous.orderCount,
          }
        : null,
    }));

    if (prevPnl) {
      comparisonRows = buildPnlComparisonRows(curPnl.summary, prevPnl.summary);
    }
  } else if (!isRankingReport) {
    const curSeries = aggregateReportTrendSeries(
      analyticsPeriod,
      filters.granularity,
      core.trendPoints ?? [],
    );

    let prevCore: GeneratedReportCoreResult | null = null;
    if (comparePeriod) {
      // If user didn't restrict the main query with from/to, we already fetched all rows;
      // except gross-profit and cash-flow (which depend on exact cutoff/opening balances), fetch comparison period cleanly.
      if (!filters.from && !filters.to && reportType !== 'gross-profit' && reportType !== 'cash-flow') {
        prevCore = {
          ...core,
          rows: core.rows.filter((r) => inDateRange(String(r.date ?? r.createdAt ?? ''), comparePeriod.from, comparePeriod.to)),
          trendPoints: (core.trendPoints ?? []).filter(
            (pt) => pt.date >= comparePeriod.from && pt.date <= comparePeriod.to,
          ),
          summary:
            reportType === 'sales'
              ? {
                  invoiceCount: core.rows.filter(
                    (r) => inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                  ).length,
                  totalSalesUsd: round4(
                    core.rows
                      .filter(
                        (r) =>
                          r.status !== 'VOIDED' &&
                          inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                      )
                      .reduce((s, r) => s + Number(r.totalUsd ?? 0), 0),
                  ),
                  totalPaidUsd: round4(
                    core.rows
                      .filter(
                        (r) =>
                          r.status !== 'VOIDED' &&
                          inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                      )
                      .reduce((s, r) => s + Number(r.paidUsd ?? 0), 0),
                  ),
                  totalOutstandingUsd: round4(
                    core.rows
                      .filter(
                        (r) =>
                          r.status !== 'VOIDED' &&
                          inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                      )
                      .reduce((s, r) => s + Number(r.outstandingUsd ?? 0), 0),
                  ),
                }
              : reportType === 'purchases'
                ? {
                    poCount: core.rows.filter(
                      (r) => inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                    ).length,
                    totalOrderedUsd: round4(
                      core.rows
                        .filter(
                          (r) =>
                            r.status !== 'CANCELLED' &&
                            inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                        )
                        .reduce((s, r) => s + Number(r.totalUsd ?? 0), 0),
                    ),
                  }
                : {
                    expenseCount: core.rows.filter(
                      (r) => inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                    ).length,
                    totalApprovedUsd: round4(
                      core.rows
                        .filter(
                          (r) =>
                            ['APPROVED', 'PARTIAL_PAID', 'PAID'].includes(String(r.status ?? '')) &&
                            inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                        )
                        .reduce((s, r) => s + Number(r.amountUsd ?? 0), 0),
                    ),
                    totalPaidUsd: round4(
                      core.rows
                        .filter(
                          (r) =>
                            ['APPROVED', 'PARTIAL_PAID', 'PAID'].includes(String(r.status ?? '')) &&
                            inDateRange(String(r.date ?? ''), comparePeriod.from, comparePeriod.to),
                        )
                        .reduce((s, r) => s + Number(r.paidUsd ?? 0), 0),
                    ),
                  },
        };
      } else {
        prevCore = await generateReportCore(reportType, {
          ...filters,
          from: comparePeriod.from,
          to: comparePeriod.to,
          compareMode: 'none',
          compareFrom: null,
          compareTo: null,
        });
      }
    }

    const prevSeries =
      comparePeriod && prevCore
        ? aggregateReportTrendSeries(
            comparePeriod,
            filters.granularity,
            prevCore.trendPoints ?? [],
          )
        : null;

    series = mergeTrendComparison(curSeries, prevSeries);
    if (prevCore) {
      comparisonRows = buildGenericComparisonRows(
        reportType,
        core.summary,
        prevCore.summary,
        core.rows,
        prevCore.rows,
      );
    }
  } else if (comparePeriod && reportType === 'supplier-debt') {
    const prevCore = await generateReportCore(reportType, {
      ...filters,
      from: comparePeriod.from,
      to: comparePeriod.to,
      compareMode: 'none',
      compareFrom: null,
      compareTo: null,
    });
    comparisonRows = buildGenericComparisonRows(
      reportType,
      core.summary,
      prevCore.summary,
      core.rows,
      prevCore.rows,
    );
  } else if (comparePeriod && reportType === 'balance-sheet') {
    const prevCore = await generateReportCore(reportType, {
      ...filters,
      from: null,
      to: comparePeriod.to,
      compareMode: 'none',
      compareFrom: null,
      compareTo: null,
    });
    comparisonRows = buildGenericComparisonRows(
      reportType,
      core.summary,
      prevCore.summary,
      core.rows,
      prevCore.rows,
    );
  }

  const analytics: ReportAnalyticsPayload = {
    granularity: filters.granularity,
    compareMode: comparePeriod ? filters.compareMode : 'none',
    period: analyticsPeriod,
    comparePeriod,
    chartKind: isRankingReport ? 'ranking' : 'trend',
    seriesLabels: getReportSeriesLabels(reportType),
    series,
    ranking: core.ranking ?? [],
    comparisonRows,
  };

  return {
    reportType: core.reportType,
    titleEn: core.titleEn,
    titleKm: core.titleKm,
    columns: core.columns,
    rows: core.rows,
    summary: core.summary,
    analytics,
  };
}

export function createPhase7ReportsRouter(): Router {
  const router = Router();

  // --------------------------------------------------------------------------
  // 1. Configurable Dashboard Layout & Analytics (Staff, Product, Period — NO Branches)
  // --------------------------------------------------------------------------
  router.get(
    '/dashboard/layout',
    requireAuthAndPermission('dashboard.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: userLayout }, { data: roleLayout }, { data: globalLayout }] = await Promise.all([
          adminClient.from('dashboard_layouts').select('widgets').eq('scope_type', 'USER').eq('user_id', auth.userId).maybeSingle(),
          adminClient.from('dashboard_layouts').select('widgets').eq('scope_type', 'ROLE').eq('role_id', auth.profile.roleId).maybeSingle(),
          adminClient.from('dashboard_layouts').select('widgets').eq('scope_type', 'GLOBAL').maybeSingle(),
        ]);

        const raw =
          (userLayout?.widgets as DashboardWidgetConfig[] | undefined) ??
          (roleLayout?.widgets as DashboardWidgetConfig[] | undefined) ??
          (globalLayout?.widgets as DashboardWidgetConfig[] | undefined) ??
          DEFAULT_DASHBOARD_WIDGETS;

        const source = userLayout ? 'USER' : roleLayout ? 'ROLE' : 'GLOBAL';
        res.json({ ok: true, source, widgets: normalizeDashboardWidgets(raw) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/dashboard/layout',
    requireAuthAndPermission('dashboard.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(dashboardLayoutSaveSchema, req.body);
        const normalized = normalizeDashboardWidgets(body.widgets);

        if (body.scopeType !== 'USER') {
          if (!auth.effectivePermissions.includes('settings.manage')) {
            throw new AppError('AUTH_FORBIDDEN');
          }
          assertAal2IfEnforced(req);
        }

        const adminClient = createServerAdminSupabaseClient();
        if (body.scopeType === 'GLOBAL') {
          const { data: existing } = await adminClient
            .from('dashboard_layouts')
            .select('id')
            .eq('scope_type', 'GLOBAL')
            .maybeSingle();
          if (existing) {
            await adminClient
              .from('dashboard_layouts')
              .update({ widgets: normalized, updated_by: auth.userId, updated_at: new Date().toISOString() })
              .eq('id', existing.id);
          } else {
            await adminClient.from('dashboard_layouts').insert({
              scope_type: 'GLOBAL',
              widgets: normalized,
              updated_by: auth.userId,
            });
          }
        } else if (body.scopeType === 'ROLE') {
          if (!body.roleId) {
            throw new AppError('VALIDATION_FAILED', { details: { roleId: ['Role is required'] } });
          }
          const { data: existing } = await adminClient
            .from('dashboard_layouts')
            .select('id')
            .eq('scope_type', 'ROLE')
            .eq('role_id', body.roleId)
            .maybeSingle();
          if (existing) {
            await adminClient
              .from('dashboard_layouts')
              .update({ widgets: normalized, updated_by: auth.userId, updated_at: new Date().toISOString() })
              .eq('id', existing.id);
          } else {
            await adminClient.from('dashboard_layouts').insert({
              scope_type: 'ROLE',
              role_id: body.roleId,
              widgets: normalized,
              updated_by: auth.userId,
            });
          }
        } else {
          const targetUserId = body.userId && auth.effectivePermissions.includes('settings.manage')
            ? body.userId
            : auth.userId;
          const { data: existing } = await adminClient
            .from('dashboard_layouts')
            .select('id')
            .eq('scope_type', 'USER')
            .eq('user_id', targetUserId)
            .maybeSingle();
          if (existing) {
            await adminClient
              .from('dashboard_layouts')
              .update({ widgets: normalized, updated_by: auth.userId, updated_at: new Date().toISOString() })
              .eq('id', existing.id);
          } else {
            await adminClient.from('dashboard_layouts').insert({
              scope_type: 'USER',
              user_id: targetUserId,
              widgets: normalized,
              updated_by: auth.userId,
            });
          }
        }

        res.json({ ok: true, widgets: normalized });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/dashboard/analytics',
    requireAuthAndPermission('dashboard.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const perms = new Set(req.auth!.effectivePermissions);
        const rawFrom = typeof req.query.from === 'string' && req.query.from ? req.query.from : null;
        const rawTo = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;
        const { fromDate, toDate, fromIsoStart, toIsoEnd } = normalizePhnomPenhDateRangeFilter(rawFrom, rawTo);
        const staffFilter = typeof req.query.staffId === 'string' && req.query.staffId ? requireUuid(req.query.staffId) : null;
        const productFilter = typeof req.query.productId === 'string' && req.query.productId ? requireUuid(req.query.productId) : null;

        let stuckDays = 7;
        if (typeof req.query.stuckDays === 'string' && req.query.stuckDays.trim()) {
          const parsedStuck = Number(req.query.stuckDays.trim());
          if (!Number.isInteger(parsedStuck) || parsedStuck < 0 || parsedStuck > 3650) {
            throw new AppError('VALIDATION_FAILED', {
              details: { stuckDays: ['stuckDays must be an integer between 0 and 3650.'] },
            });
          }
          stuckDays = parsedStuck;
        }

        const canSales = perms.has('pos.access') || perms.has('reports.view');
        const canFinance = perms.has('reports.view');
        const canPurchases = perms.has('purchases.view') || perms.has('reports.view');
        const canInventory = perms.has('inventory.view') || perms.has('reports.view');
        const canCourierCod =
          perms.has('pos.access') || perms.has('cod.waybill.manage') || perms.has('reports.view');

        const adminClient = createServerAdminSupabaseClient();

        const fetchCourierShipmentsRows = async (): Promise<{
          rows: Array<Record<string, unknown>>;
          schemaPending: boolean;
        }> => {
          if (!canCourierCod) return { rows: [], schemaPending: false };
          const runQuery = (opts: { includePhase3Cols: boolean; includeWriteoffCols: boolean }) =>
            fetchAllPaginated<Record<string, unknown>>((fromIdx, toIdx) => {
              const salesSelect = opts.includeWriteoffCols
                ? 'sales(id, invoice_number, status, delivery_status, seller_id, paid_usd, written_off_at, written_off_usd, amount_collected_at)'
                : 'sales(id, invoice_number, status, delivery_status, seller_id)';
              const fields = [
                'id',
                'awb_number',
                'sale_id',
                'payout_batch_id',
                'recipient_name_waybill',
                'ship_date',
                'created_at',
                'updated_at',
                'cod_amount_khr',
                'delivery_fee_khr',
                'expected_courier_fee_khr',
                'actual_courier_fee_khr',
                'net_payout_khr',
                'reported_net_paid_khr',
                'shortage_amount_khr',
                'courier_fx_rate',
                'retailpro_fx_rate_snapshot',
                'payout_date',
                'review_status',
                'reconciliation_status',
                'created_by',
                ...(opts.includePhase3Cols ? ['variance_reason'] : []),
                'shipping_providers(name_en, name_km)',
                salesSelect,
              ].join(', ');
              let q = adminClient
                .from('courier_shipments')
                .select(fields)
                .neq('review_status', 'REJECTED')
                .order('ship_date', { ascending: false })
                .order('id', { ascending: false });
              if (fromDate) q = q.gte('ship_date', fromDate);
              if (toDate) q = q.lte('ship_date', toDate);
              return q.range(fromIdx, toIdx) as unknown as PromiseLike<{
                data: Record<string, unknown>[] | null;
                error: unknown;
              }>;
            });

          try {
            return {
              rows: await runQuery({ includePhase3Cols: true, includeWriteoffCols: true }),
              schemaPending: false,
            };
          } catch (err) {
            const missingVarianceReason = isMissingColumnErr(err, 'variance_reason');
            const missingWriteoffCol =
              isMissingColumnErr(err, 'written_off_at') ||
              isMissingColumnErr(err, 'written_off_usd') ||
              isMissingColumnErr(err, 'paid_usd') ||
              isMissingColumnErr(err, 'amount_collected_at');
            if (missingVarianceReason || missingWriteoffCol) {
              try {
                return {
                  rows: await runQuery({
                    includePhase3Cols: !missingVarianceReason,
                    includeWriteoffCols: !missingWriteoffCol,
                  }),
                  schemaPending: false,
                };
              } catch (fallbackErr) {
                if (
                  isMissingColumnErr(fallbackErr, 'variance_reason') ||
                  isMissingColumnErr(fallbackErr, 'written_off_at') ||
                  isMissingColumnErr(fallbackErr, 'written_off_usd')
                ) {
                  try {
                    return {
                      rows: await runQuery({
                        includePhase3Cols: false,
                        includeWriteoffCols: false,
                      }),
                      schemaPending: false,
                    };
                  } catch (deepErr) {
                    if (isMissingCourierSchemaErr(deepErr)) {
                      return { rows: [], schemaPending: true };
                    }
                    throw deepErr;
                  }
                }
                if (isMissingCourierSchemaErr(fallbackErr)) {
                  return { rows: [], schemaPending: true };
                }
                throw fallbackErr;
              }
            }
            if (isMissingCourierSchemaErr(err)) {
              return { rows: [], schemaPending: true };
            }
            throw err;
          }
        };

        const fetchCourierBatchRows = async (): Promise<Array<Record<string, unknown>>> => {
          if (!canCourierCod) return [];
          try {
            return await fetchAllPaginated<Record<string, unknown>>((fromIdx, toIdx) => {
              let q = adminClient
                .from('courier_payout_batches')
                .select('id, total_net_payout_khr, total_settled_usd, total_shipments, payout_date')
                .order('payout_date', { ascending: false })
                .order('id', { ascending: false });
              if (fromDate) q = q.gte('payout_date', fromDate);
              if (toDate) q = q.lte('payout_date', toDate);
              return q.range(fromIdx, toIdx) as unknown as PromiseLike<{
                data: Record<string, unknown>[] | null;
                error: unknown;
              }>;
            });
          } catch (err) {
            if (isMissingCourierSchemaErr(err)) {
              return [];
            }
            throw err;
          }
        };

        const fetchCourierPayoutFlag = async (): Promise<boolean> => {
          if (!canCourierCod) return false;
          try {
            const { data } = await adminClient
              .from('system_settings')
              .select('courier_payout_reconciliation_enabled')
              .eq('id', 1)
              .maybeSingle();
            return Boolean(
              (data as { courier_payout_reconciliation_enabled?: boolean | null } | null)
                ?.courier_payout_reconciliation_enabled,
            );
          } catch {
            return false;
          }
        };

        const [
          rawFilteredSales,
          rawActiveReturns,
          approvedCostAdjs,
          journalLossShipLines,
          variants,
          products,
          users,
          customers,
          balances,
          approvedExpenses,
          courierShipmentsResult,
          courierBatchRows,
          codSalesRows,
          courierPayoutReconciliationEnabled,
        ] = await Promise.all([
          canSales
            ? fetchAllPaginated((fromIdx, toIdx) => {
                let q = adminClient
                  .from('sales')
                  .select('id, status, subtotal_usd, discount_usd, total_usd, paid_usd, outstanding_usd, seller_id, seller_name_snapshot, created_at')
                  .order('created_at', { ascending: true })
                  .order('id', { ascending: true });
                if (typeof (q as { neq?: unknown }).neq === 'function') {
                  q = q.neq('status', 'VOIDED');
                }
                if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
                if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
                if (staffFilter) q = q.eq('seller_id', staffFilter);
                return q.range(fromIdx, toIdx);
              })
            : Promise.resolve([]),
          canSales
            ? fetchAllPaginated((fromIdx, toIdx) => {
                let q = adminClient
                  .from('sales_returns')
                  .select('id, sale_id, inspection_status, total_refund_usd, total_debt_reduction_usd, created_at')
                  .order('created_at', { ascending: true })
                  .order('id', { ascending: true });
                if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
                if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
                return q.range(fromIdx, toIdx);
              })
            : Promise.resolve([]),
          canFinance && !staffFilter && !productFilter
            ? fetchAllPaginated((fromIdx, toIdx) => {
                let q = adminClient
                  .from('post_receipt_cost_adjustments')
                  .select('id, sold_cogs_impact_usd, approved_at')
                  .eq('status', 'APPROVED')
                  .order('approved_at', { ascending: true })
                  .order('id', { ascending: true });
                if (fromIsoStart) q = q.gte('approved_at', fromIsoStart);
                if (toIsoEnd) q = q.lte('approved_at', toIsoEnd);
                return q.range(fromIdx, toIdx);
              })
            : Promise.resolve([]),
          canFinance && !staffFilter && !productFilter
            ? fetchAllPaginated((fromIdx, toIdx) => {
                let q = adminClient
                  .from('journal_lines')
                  .select('id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date, source_type)')
                  .in('account_code', ['6010', '6020', '6030'])
                  .order('id', { ascending: true });
                if (fromDate) q = q.gte('journal_entries.entry_date', fromDate);
                if (toDate) q = q.lte('journal_entries.entry_date', toDate);
                return q.range(fromIdx, toIdx);
              })
            : Promise.resolve([]),
          canInventory || canSales
            ? fetchAllPaginated((fromIdx, toIdx) =>
                adminClient
                  .from('product_variants')
                  .select('id, product_id, sku, min_stock_pcs, is_active')
                  .order('id', { ascending: true })
                  .range(fromIdx, toIdx),
              )
            : Promise.resolve([]),
          canInventory || canSales
            ? fetchAllPaginated((fromIdx, toIdx) =>
                adminClient
                  .from('products')
                  .select('id, name_en, name_km')
                  .order('id', { ascending: true })
                  .range(fromIdx, toIdx),
              )
            : Promise.resolve([]),
          fetchAllPaginated((fromIdx, toIdx) =>
            adminClient
              .from('user_profiles')
              .select('id, full_name_en, full_name_km, email')
              .order('id', { ascending: true })
              .range(fromIdx, toIdx),
          ),
          canSales
            ? fetchAllPaginated((fromIdx, toIdx) =>
                adminClient
                  .from('customers')
                  .select('id, outstanding_balance_usd')
                  .gt('outstanding_balance_usd', 0)
                  .order('id', { ascending: true })
                  .range(fromIdx, toIdx),
              )
            : Promise.resolve([]),
          canInventory
            ? fetchAllPaginated((fromIdx, toIdx) =>
                adminClient
                  .from('inventory_balances')
                  .select('id, variant_id, quantity_pcs, wac_usd_snapshot, stock_condition')
                  .eq('stock_condition', 'AVAILABLE')
                  .order('id', { ascending: true })
                  .range(fromIdx, toIdx),
              )
            : Promise.resolve([]),
          canFinance
            ? fetchAllPaginated((fromIdx, toIdx) => {
                let q = adminClient
                  .from('expenses')
                  .select('id, amount_usd, expense_date')
                  .in('status', ['APPROVED', 'PARTIAL_PAID', 'PAID'])
                  .order('expense_date', { ascending: true })
                  .order('id', { ascending: true });
                if (fromDate) q = q.gte('expense_date', fromDate);
                if (toDate) q = q.lte('expense_date', toDate);
                return q.range(fromIdx, toIdx);
              })
            : Promise.resolve([]),
          fetchCourierShipmentsRows(),
          fetchCourierBatchRows(),
          canCourierCod
            ? fetchAllPaginated((fromIdx, toIdx) => {
                let q = adminClient
                  .from('sales')
                  .select(
                    'id, invoice_number, status, delivery_status, customer_name_snapshot, courier_name, seller_id, outstanding_usd, total_khr, failed_at, updated_at, created_at',
                  )
                  .eq('status', 'COD')
                  .in('delivery_status', ['PENDING_DISPATCH', 'IN_TRANSIT', 'FAILED', 'DELIVERED'])
                  .order('created_at', { ascending: true })
                  .order('id', { ascending: true });
                if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
                if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
                if (staffFilter) q = q.eq('seller_id', staffFilter);
                return q.range(fromIdx, toIdx);
              })
            : Promise.resolve([]),
          fetchCourierPayoutFlag(),
        ]);

        const filteredSales = rawFilteredSales.filter((s) => s.status !== 'VOIDED');
        const activeReturns = rawActiveReturns.filter(
          (sr) => (sr as { inspection_status?: string | null }).inspection_status !== 'PENDING_INSPECTION',
        );

        const [saleItems, salesReturnItems] = canSales
          ? await Promise.all([
              fetchInChunks(
                filteredSales.map((s) => s.id),
                (ids) =>
                  adminClient
                    .from('sale_items')
                    .select('sale_id, variant_id, quantity_pcs, line_total_usd, cost_wac_usd_snapshot')
                    .in('sale_id', ids),
              ),
              fetchInChunks(
                activeReturns.map((sr) => sr.id),
                (ids) =>
                  adminClient
                    .from('sales_return_items')
                    .select('sales_return_id, variant_id, quantity_pcs, line_total_usd, original_cost_wac_usd_snapshot')
                    .in('sales_return_id', ids),
              ),
            ])
          : [[], []];

        const varById = new Map(variants.map((v) => [v.id, v]));
        const prodById = new Map(products.map((p) => [p.id, p]));
        const userById = new Map(users.map((u) => [u.id, u]));

        const filteredItems = saleItems.filter((it) => {
          if (!productFilter) return true;
          const v = varById.get(it.variant_id);
          return v?.product_id === productFilter;
        });

        const matchedSaleIdsForProduct = productFilter
          ? new Set(filteredItems.map((it) => it.sale_id))
          : null;

        let courierCod: DashboardCourierCodAnalytics | null = null;
        if (canCourierCod) {
          if (courierShipmentsResult.schemaPending) {
            // Even if courier tables are pending migration, still surface stuck COD orders from sales!
            const mappedCodSales: CourierDashboardSaleInput[] = codSalesRows
              .filter((s) => !matchedSaleIdsForProduct || matchedSaleIdsForProduct.has(s.id))
              .map((s) => ({
                id: String(s.id),
                invoiceNumber: String(s.invoice_number),
                status: String(s.status),
                deliveryStatus: s.delivery_status ?? null,
                customerName: s.customer_name_snapshot ?? null,
                courierName: s.courier_name ?? null,
                outstandingUsd: Number(s.outstanding_usd ?? 0),
                totalKhr: Number(s.total_khr ?? 0),
                failedAt: s.failed_at ?? null,
                updatedAt: s.updated_at ?? null,
                createdAt: String(s.created_at),
              }));
            courierCod = computeCourierDashboardAnalytics({
              shipments: [],
              codSales: mappedCodSales,
              payoutBatches: [],
              stuckDays,
              schemaPending: true,
            });
          } else {
            const mappedShipments: CourierDashboardShipmentInput[] = courierShipmentsResult.rows
              .filter((row) => {
                const saleRel = row.sales as { seller_id?: string | null } | null | undefined;
                const saleId = row.sale_id ? String(row.sale_id) : null;
                if (staffFilter) {
                  const matchesSeller = saleId
                    ? saleRel?.seller_id === staffFilter
                    : row.created_by === staffFilter;
                  if (!matchesSeller) return false;
                }
                if (matchedSaleIdsForProduct) {
                  if (!saleId || !matchedSaleIdsForProduct.has(saleId)) return false;
                }
                return true;
              })
              .map((row) => {
                const sp = row.shipping_providers as { name_en?: string; name_km?: string } | null | undefined;
                const saleRel = row.sales as
                  | {
                      invoice_number?: string;
                      status?: string;
                      delivery_status?: string | null;
                      paid_usd?: number | string | null;
                      written_off_at?: string | null;
                      written_off_usd?: number | string | null;
                      amount_collected_at?: string | null;
                    }
                  | null
                  | undefined;
                return {
                  id: String(row.id),
                  awbNumber: String(row.awb_number ?? ''),
                  saleId: row.sale_id ? String(row.sale_id) : null,
                  payoutBatchId: row.payout_batch_id ? String(row.payout_batch_id) : null,
                  invoiceNumber: saleRel?.invoice_number ?? null,
                  saleStatus: saleRel?.status ?? null,
                  saleDeliveryStatus: saleRel?.delivery_status ?? null,
                  salePaidUsd:
                    saleRel?.paid_usd === null || saleRel?.paid_usd === undefined
                      ? null
                      : Number(saleRel.paid_usd),
                  saleWrittenOffAt: saleRel?.written_off_at ?? null,
                  saleWrittenOffUsd:
                    saleRel?.written_off_usd === null || saleRel?.written_off_usd === undefined
                      ? 0
                      : Number(saleRel.written_off_usd),
                  saleAmountCollectedAt: saleRel?.amount_collected_at ?? null,
                  recipientName: row.recipient_name_waybill ? String(row.recipient_name_waybill) : null,
                  courierName: sp?.name_en ?? null,
                  shipDate: String(row.ship_date ?? '').slice(0, 10),
                  createdAt: String(row.created_at ?? ''),
                  updatedAt: row.updated_at ? String(row.updated_at) : null,
                  codAmountKhr: Number(row.cod_amount_khr ?? 0),
                  deliveryFeeKhr: Number(row.delivery_fee_khr ?? 0),
                  expectedCourierFeeKhr: Number(row.expected_courier_fee_khr ?? 0),
                  actualCourierFeeKhr:
                    row.actual_courier_fee_khr === null || row.actual_courier_fee_khr === undefined
                      ? null
                      : Number(row.actual_courier_fee_khr),
                  netPayoutKhr: Number(row.net_payout_khr ?? 0),
                  reportedNetPaidKhr:
                    row.reported_net_paid_khr === null || row.reported_net_paid_khr === undefined
                      ? null
                      : Number(row.reported_net_paid_khr),
                  shortageAmountKhr:
                    row.shortage_amount_khr === null || row.shortage_amount_khr === undefined
                      ? null
                      : Number(row.shortage_amount_khr),
                  courierFxRate:
                    row.courier_fx_rate === null || row.courier_fx_rate === undefined
                      ? null
                      : Number(row.courier_fx_rate),
                  retailproFxRateSnapshot:
                    row.retailpro_fx_rate_snapshot === null ||
                    row.retailpro_fx_rate_snapshot === undefined
                      ? null
                      : Number(row.retailpro_fx_rate_snapshot),
                  payoutDate: row.payout_date ? String(row.payout_date).slice(0, 10) : null,
                  reviewStatus: String(row.review_status ?? 'APPROVED'),
                  reconciliationStatus: String(row.reconciliation_status ?? 'UNRECONCILED'),
                  varianceReason: row.variance_reason ? String(row.variance_reason) : null,
                };
              });

            const mappedCodSales: CourierDashboardSaleInput[] = codSalesRows
              .filter((s) => !matchedSaleIdsForProduct || matchedSaleIdsForProduct.has(s.id))
              .map((s) => ({
                id: String(s.id),
                invoiceNumber: String(s.invoice_number),
                status: String(s.status),
                deliveryStatus: s.delivery_status ?? null,
                customerName: s.customer_name_snapshot ?? null,
                courierName: s.courier_name ?? null,
                outstandingUsd: Number(s.outstanding_usd ?? 0),
                totalKhr: Number(s.total_khr ?? 0),
                failedAt: s.failed_at ?? null,
                updatedAt: s.updated_at ?? null,
                createdAt: String(s.created_at),
              }));

            const mappedBatches: CourierDashboardPayoutBatchInput[] =
              staffFilter || productFilter
                ? []
                : courierBatchRows.map((b) => ({
                    id: String(b.id),
                    totalNetPayoutKhr: Number(b.total_net_payout_khr ?? 0),
                    totalSettledUsd: Number(b.total_settled_usd ?? 0),
                    totalShipments: Number(b.total_shipments ?? 0),
                    payoutDate: String(b.payout_date ?? '').slice(0, 10),
                  }));

            courierCod = computeCourierDashboardAnalytics({
              shipments: mappedShipments,
              codSales: mappedCodSales,
              payoutBatches: mappedBatches,
              stuckDays,
              schemaPending: false,
            });
          }
        }

        const itemSumBySale = new Map<string, number>();
        for (const it of saleItems) {
          itemSumBySale.set(it.sale_id, (itemSumBySale.get(it.sale_id) ?? 0) + Number(it.line_total_usd ?? 0));
        }
        const saleNetFactorById = new Map<string, number>();
        for (const s of filteredSales) {
          const rawDiscount = Number((s as { discount_usd?: number | null }).discount_usd ?? 0);
          const itemSum = itemSumBySale.get(s.id) ?? 0;
          const baseSubtotal = Number((s as { subtotal_usd?: number | null }).subtotal_usd ?? itemSum) || itemSum;
          const factor =
            rawDiscount > 0 && baseSubtotal > 0
              ? Math.max(0, baseSubtotal - rawDiscount) / baseSubtotal
              : 1;
          saleNetFactorById.set(s.id, factor);
        }

        const staffSaleIds = staffFilter ? new Set(filteredSales.map((s) => s.id)) : null;
        const scopedReturns = staffSaleIds
          ? activeReturns.filter((sr) => sr.sale_id && staffSaleIds.has(sr.sale_id))
          : activeReturns;
        const scopedReturnIds = new Set(scopedReturns.map((sr) => sr.id));
        const filteredReturnItems = salesReturnItems.filter((sri) => {
          if (!scopedReturnIds.has(sri.sales_return_id)) return false;
          if (!productFilter) return true;
          const v = varById.get(sri.variant_id);
          return v?.product_id === productFilter;
        });

        const grossSalesUsd = round4(filteredSales.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0));
        const salesReturnsUsd =
          !productFilter
            ? round4(
                scopedReturns.reduce(
                  (sum, sr) => sum + Number(sr.total_refund_usd ?? 0) + Number(sr.total_debt_reduction_usd ?? 0),
                  0,
                ),
              )
            : round4(
                filteredReturnItems.reduce(
                  (sum, sri) => sum + Number((sri as { line_total_usd?: number | null }).line_total_usd ?? 0),
                  0,
                ),
              );
        const totalSalesUsd = round4(grossSalesUsd - salesReturnsUsd);

        const historicalCogsUsd = filteredItems.reduce(
          (sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0),
          0,
        );
        const returnCostRestoredUsd = filteredReturnItems.reduce(
          (sum, sri) => sum + Number(sri.quantity_pcs ?? 0) * Number(sri.original_cost_wac_usd_snapshot ?? 0),
          0,
        );
        const soldCogsAdjustmentUsd =
          !staffFilter && !productFilter
            ? approvedCostAdjs.reduce((sum, ca) => sum + Number(ca.sold_cogs_impact_usd ?? 0), 0)
            : 0;
        const totalCogsUsd = round4(
          Math.max(0, historicalCogsUsd - returnCostRestoredUsd) + soldCogsAdjustmentUsd,
        );

        const operatingExpensesUsd = round4(
          approvedExpenses.reduce((sum, ex) => sum + Number(ex.amount_usd ?? 0), 0),
        );
        const otherJournalExpensesUsd =
          !staffFilter && !productFilter
            ? round4(
                journalLossShipLines.reduce(
                  (sum, jl) => sum + (Number(jl.debit_usd ?? 0) - Number(jl.credit_usd ?? 0)),
                  0,
                ),
              )
            : 0;
        const totalExpensesUsd = round4(operatingExpensesUsd + otherJournalExpensesUsd);

        const byPeriodMap = new Map<string, { date: string; salesUsd: number; orders: number }>();
        for (const s of filteredSales) {
          const d = toPhnomPenhDateStr(s.created_at);
          const cur = byPeriodMap.get(d) ?? { date: d, salesUsd: 0, orders: 0 };
          cur.salesUsd = round4(cur.salesUsd + Number(s.total_usd ?? 0));
          cur.orders += 1;
          byPeriodMap.set(d, cur);
        }

        const byProductMap = new Map<string, { productId: string; nameEn: string; nameKm: string; qtyPcs: number; revenueUsd: number }>();
        for (const it of filteredItems) {
          const v = varById.get(it.variant_id);
          const p = v ? prodById.get(v.product_id) : null;
          if (!v || !p) continue;
          const factor = saleNetFactorById.get(it.sale_id) ?? 1;
          const cur = byProductMap.get(p.id) ?? {
            productId: p.id,
            nameEn: p.name_en,
            nameKm: p.name_km,
            qtyPcs: 0,
            revenueUsd: 0,
          };
          cur.qtyPcs += Number(it.quantity_pcs ?? 0);
          cur.revenueUsd = round4(cur.revenueUsd + Number(it.line_total_usd ?? 0) * factor);
          byProductMap.set(p.id, cur);
        }

        const byStaffMap = new Map<string, { staffId: string; name: string; orders: number; salesUsd: number }>();
        for (const s of filteredSales) {
          const sid = s.seller_id ?? 'unknown';
          const u = s.seller_id ? userById.get(s.seller_id) : null;
          const cur = byStaffMap.get(sid) ?? {
            staffId: sid,
            name: u?.full_name_en ?? u?.email ?? s.seller_name_snapshot ?? 'Staff',
            orders: 0,
            salesUsd: 0,
          };
          cur.orders += 1;
          cur.salesUsd = round4(cur.salesUsd + Number(s.total_usd ?? 0));
          byStaffMap.set(sid, cur);
        }

        let inventoryHealth: {
          lowStockCount: number;
          outOfStockCount: number;
          negativeStockCount: number;
        } | null = null;
        if (canInventory) {
          const qtyByVariant = new Map<string, number>();
          let negativeRows = 0;
          for (const b of balances ?? []) {
            const qty = Number(b.quantity_pcs ?? 0);
            if (qty < 0) negativeRows += 1;
            const vid = (b as { variant_id?: string | null }).variant_id;
            if (vid) {
              qtyByVariant.set(vid, (qtyByVariant.get(vid) ?? 0) + qty);
            }
          }
          let lowStockCount = 0;
          let outOfStockCount = 0;
          let negativeVariants = 0;
          for (const v of variants ?? []) {
            const isActive = (v as { is_active?: boolean | null }).is_active;
            if (isActive === false) continue;
            const qty = qtyByVariant.get(v.id) ?? 0;
            const minThreshold = Number(
              (v as { min_stock_pcs?: number | null }).min_stock_pcs ?? 0,
            );
            const cutoff = minThreshold > 0 ? minThreshold : 5;
            if (qty < 0) {
              negativeVariants += 1;
              outOfStockCount += 1;
            } else if (qty <= 0) {
              outOfStockCount += 1;
            } else if (qty <= cutoff) {
              lowStockCount += 1;
            }
          }
          inventoryHealth = {
            lowStockCount,
            outOfStockCount,
            negativeStockCount: Math.max(negativeVariants, negativeRows),
          };
        }

        // Previous-period comparison & RBAC-safe executive insights for Dashboard
        const dashEnd = toDate ?? toPhnomPenhDateStr(new Date());
        const dashStart = fromDate ?? addDaysIsoDate(dashEnd, -29);
        const dashPeriod = { from: dashStart, to: dashEnd };
        const dashComparePeriod = resolveComparisonPeriod({
          period: dashPeriod,
          compareMode: 'previous_period',
        });

        let comparison: {
          period: { from: string; to: string };
          comparePeriod: { from: string; to: string } | null;
          salesDeltaUsd: number | null;
          salesDeltaPct: number | null;
          ordersDelta: number | null;
          ordersDeltaPct: number | null;
          netProfitDeltaUsd: number | null;
          netProfitDeltaPct: number | null;
          grossMarginPct: number | null;
          netMarginPct: number | null;
          netMarginDeltaPts: number | null;
        } | null = null;
        let businessInsightsPayload: ReturnType<typeof generateBusinessDecisionInsights> = [];
        let dashboardBiSummary: {
          ratios: Awaited<ReturnType<typeof fetchBusinessIntelligenceSnapshot>>['ratios'];
          expenseBreakdown: Awaited<ReturnType<typeof fetchBusinessIntelligenceSnapshot>>['expenseBreakdown'];
          slowMovingStock: Array<{
            variantId: string;
            sku: string;
            productNameEn: string;
            productNameKm: string;
            qtyOnHand: number;
            valuationUsd: number | null;
            daysSinceLastSale: number;
          }>;
          cashFlowSummary: Awaited<ReturnType<typeof fetchBusinessIntelligenceSnapshot>>['cashFlowSummary'];
          aging: Awaited<ReturnType<typeof fetchBusinessIntelligenceSnapshot>>['aging'];
          pnlSeries: Awaited<ReturnType<typeof fetchBusinessIntelligenceSnapshot>>['pnlSeries'];
        } | null = null;

        if (canFinance && !staffFilter && !productFilter) {
          const biSnap = await fetchBusinessIntelligenceSnapshot({
            adminClient,
            granularity: 'daily',
            compareMode: 'previous_period',
            from: dashPeriod.from,
            to: dashPeriod.to,
            stuckDays,
          }).catch(() => null);

          if (biSnap) {
            comparison = {
              period: biSnap.period,
              comparePeriod: biSnap.comparePeriod,
              salesDeltaUsd: biSnap.deltas?.netRevenueUsd.delta ?? null,
              salesDeltaPct: biSnap.deltas?.netRevenueUsd.deltaPct ?? null,
              ordersDelta: biSnap.deltas?.orderCount.delta ?? null,
              ordersDeltaPct: biSnap.deltas?.orderCount.deltaPct ?? null,
              netProfitDeltaUsd: biSnap.deltas?.netProfitUsd.delta ?? null,
              netProfitDeltaPct: biSnap.deltas?.netProfitUsd.deltaPct ?? null,
              grossMarginPct: biSnap.ratios.grossMarginPct,
              netMarginPct: biSnap.ratios.netMarginPct,
              netMarginDeltaPts: biSnap.deltas?.netMarginPct.delta ?? null,
            };
            businessInsightsPayload = biSnap.insights;
            dashboardBiSummary = {
              ratios: biSnap.ratios,
              expenseBreakdown: biSnap.expenseBreakdown,
              slowMovingStock: biSnap.slowMovingStock.slice(0, 10).map((s) => ({
                variantId: s.variantId,
                sku: s.sku,
                productNameEn: s.productNameEn,
                productNameKm: s.productNameKm,
                qtyOnHand: s.qtyOnHand,
                valuationUsd: s.valuationUsd,
                daysSinceLastSale: s.daysSinceLastSale,
              })),
              cashFlowSummary: biSnap.cashFlowSummary,
              aging: biSnap.aging,
              pnlSeries: biSnap.pnlSeries,
            };
          }
        } else if (canSales && dashComparePeriod) {
          // Non-finance roles (e.g., Cashiers) get sales comparison only — zero cost/profit/expense leakage
          const prevIso = normalizePhnomPenhDateRangeFilter(
            dashComparePeriod.from,
            dashComparePeriod.to,
          );
          const prevSales = await fetchAllPaginated<{ id: string; status: string; total_usd: number | null }>(
            (fromIdx, toIdx) => {
              let q = adminClient
                .from('sales')
                .select('id, status, total_usd, created_at')
                .order('created_at', { ascending: true })
                .order('id', { ascending: true });
              if (typeof (q as { neq?: unknown }).neq === 'function') {
                q = q.neq('status', 'VOIDED');
              }
              if (prevIso.fromIsoStart) q = q.gte('created_at', prevIso.fromIsoStart);
              if (prevIso.toIsoEnd) q = q.lte('created_at', prevIso.toIsoEnd);
              if (staffFilter) q = q.eq('seller_id', staffFilter);
              return q.range(fromIdx, toIdx);
            },
          ).catch(() => []);
          const prevActive = prevSales.filter((s) => s.status !== 'VOIDED');
          const prevTotal = round4(prevActive.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0));
          const salesDelta = computeAnalyticsDelta(totalSalesUsd, prevTotal);
          const ordDelta = computeAnalyticsDelta(filteredSales.length, prevActive.length);
          comparison = {
            period: dashPeriod,
            comparePeriod: dashComparePeriod,
            salesDeltaUsd: salesDelta.delta,
            salesDeltaPct: salesDelta.deltaPct,
            ordersDelta: ordDelta.delta,
            ordersDeltaPct: ordDelta.deltaPct,
            netProfitDeltaUsd: null,
            netProfitDeltaPct: null,
            grossMarginPct: null,
            netMarginPct: null,
            netMarginDeltaPts: null,
          };
        }

        res.json({
          ok: true,
          permissions: { canSales, canFinance, canPurchases, canInventory, canCourierCod },
          kpis: {
            totalSalesUsd: canSales ? totalSalesUsd : null,
            invoiceCount: canSales ? filteredSales.length : null,
            cogsUsd: canFinance ? totalCogsUsd : null,
            grossProfitUsd: canFinance ? round4(totalSalesUsd - totalCogsUsd) : null,
            operatingExpensesUsd: canFinance ? totalExpensesUsd : null,
            netProfitUsd: canFinance ? round4(totalSalesUsd - totalCogsUsd - totalExpensesUsd) : null,
            customerReceivablesUsd: canSales
              ? round4((customers ?? []).reduce((sum, c) => sum + Number(c.outstanding_balance_usd ?? 0), 0))
              : null,
            inventoryValuationUsd: canInventory
              ? round4((balances ?? []).reduce((sum, b) => sum + Number(b.quantity_pcs ?? 0) * Number(b.wac_usd_snapshot ?? 0), 0))
              : null,
          },
          comparison,
          businessSummary: dashboardBiSummary,
          decisionInsights: businessInsightsPayload,
          inventoryHealth,
          courierCod: canCourierCod ? courierCod ?? emptyCourierDashboardAnalytics(stuckDays) : null,
          courierPayoutReconciliationEnabled,
          byPeriod: Array.from(byPeriodMap.values()).sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
          byProduct: Array.from(byProductMap.values()).sort((a, b) => b.revenueUsd - a.revenueUsd).slice(0, 10),
          byStaff: Array.from(byStaffMap.values()).sort((a, b) => b.salesUsd - a.salesUsd),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 2. Admin Self-Approved Records Report (Governance across 10 approval tables)
  // --------------------------------------------------------------------------
  router.get(
    '/reports/admin-self-approvals',
    requireAuthAndPermission(['reports.view', 'audit.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const filters = parseReportFilters(req.query as Record<string, unknown>);
        const actorUserIdFilter =
          typeof req.query.actorUserId === 'string' && req.query.actorUserId.trim()
            ? requireUuid(req.query.actorUserId.trim())
            : null;
        const { fromIsoStart, toIsoEnd } = normalizePhnomPenhDateRangeFilter(filters.from, filters.to);
        const adminClient = createServerAdminSupabaseClient();

        const tableSpecs: Array<{
          tableName: string;
          module: string;
          requesterCol: string;
          docCol: string;
          amountFn: (row: Record<string, unknown>) => number;
        }> = [
          {
            tableName: 'stock_count_sessions',
            module: 'inventory',
            requesterCol: 'created_by',
            docCol: 'session_number',
            amountFn: () => 0,
          },
          {
            tableName: 'stock_adjustments',
            module: 'inventory',
            requesterCol: 'requested_by',
            docCol: 'adjustment_number',
            amountFn: (r) =>
              Math.max(Number(r.total_shortage_usd ?? 0), Number(r.total_surplus_usd ?? 0)),
          },
          {
            tableName: 'repair_requests',
            module: 'inventory',
            requesterCol: 'requested_by',
            docCol: 'request_number',
            amountFn: (r) =>
              Math.max(
                Number(r.actual_repair_cost_usd ?? 0),
                Number(r.estimated_repair_cost_usd ?? 0),
              ),
          },
          {
            tableName: 'lost_stock_recoveries',
            module: 'inventory',
            requesterCol: 'requested_by',
            docCol: 'id',
            amountFn: (r) =>
              round4(Number(r.quantity_pcs ?? 0) * Number(r.restored_cost_usd_snapshot ?? 0)),
          },
          {
            tableName: 'purchase_orders',
            module: 'purchasing',
            requesterCol: 'created_by',
            docCol: 'po_number',
            amountFn: (r) => Number(r.subtotal_usd ?? 0),
          },
          {
            tableName: 'purchase_order_revisions',
            module: 'purchasing',
            requesterCol: 'requested_by',
            docCol: 'revision_number',
            amountFn: (r) => Number(r.proposed_subtotal_usd ?? 0),
          },
          {
            tableName: 'purchase_receipts',
            module: 'purchasing',
            requesterCol: 'received_by',
            docCol: 'receipt_number',
            amountFn: (r) =>
              Number(r.total_landed_cost_usd ?? r.total_goods_cost_usd ?? 0),
          },
          {
            tableName: 'post_receipt_cost_adjustments',
            module: 'purchasing',
            requesterCol: 'requested_by',
            docCol: 'adjustment_number',
            amountFn: (r) =>
              Math.abs(
                Number(r.remaining_inventory_impact_usd ?? 0) +
                  Number(r.sold_cogs_impact_usd ?? 0),
              ),
          },
          {
            tableName: 'sale_void_requests',
            module: 'sales',
            requesterCol: 'requested_by',
            docCol: 'void_number',
            amountFn: (r) => Number(r.sale_total_usd ?? 0),
          },
          {
            tableName: 'expenses',
            module: 'finance',
            requesterCol: 'requested_by',
            docCol: 'expense_number',
            amountFn: (r) => Number(r.amount_usd ?? 0),
          },
        ];

        const queryResults = await Promise.all(
          tableSpecs.map(async (spec) => {
            let q = adminClient
              .from(spec.tableName)
              .select('*')
              .not('approved_by', 'is', null)
              .order('approved_at', { ascending: false })
              .limit(200);
            if (fromIsoStart) q = q.gte('approved_at', fromIsoStart);
            if (toIsoEnd) q = q.lte('approved_at', toIsoEnd);
            if (actorUserIdFilter) q = q.eq('approved_by', actorUserIdFilter);
            const { data, error } = await q;
            if (error) {
              return { spec, rows: [] as Array<Record<string, unknown>> };
            }
            return { spec, rows: (data ?? []) as Array<Record<string, unknown>> };
          }),
        );

        const matched: Array<{
          spec: (typeof tableSpecs)[number];
          row: Record<string, unknown>;
          actorUserId: string;
        }> = [];
        const actorIds = new Set<string>();

        for (const { spec, rows } of queryResults) {
          for (const row of rows) {
            const approver = typeof row.approved_by === 'string' ? row.approved_by : null;
            const requester =
              typeof row[spec.requesterCol] === 'string' ? (row[spec.requesterCol] as string) : null;
            if (!approver || !requester || approver !== requester) continue;
            if (actorUserIdFilter && approver !== actorUserIdFilter) continue;
            actorIds.add(approver);
            matched.push({ spec, row, actorUserId: approver });
          }
        }

        const profileMap = new Map<
          string,
          { email: string | null; fullName: string | null; roleKey: string | null }
        >();
        if (actorIds.size > 0) {
          const { data: profiles } = await adminClient
            .from('user_profiles')
            .select('id, email, full_name_en, username, roles(role_key)')
            .in('id', Array.from(actorIds));
          for (const p of (profiles ?? []) as Array<{
            id: string;
            email?: string | null;
            full_name_en?: string | null;
            username?: string | null;
            roles?: { role_key?: string } | Array<{ role_key?: string }> | null;
          }>) {
            const roleRel = Array.isArray(p.roles) ? p.roles[0] : p.roles;
            profileMap.set(p.id, {
              email: p.email ?? p.username ?? null,
              fullName: p.full_name_en ?? null,
              roleKey: roleRel?.role_key ?? null,
            });
          }
        }

        const receiptIds = matched
          .filter((item) => item.spec.tableName === 'purchase_receipts' && typeof item.row.id === 'string')
          .map((item) => String(item.row.id));
        const receiptTotalsMap = new Map<string, number>();
        if (receiptIds.length > 0) {
          const receiptItems = await fetchInChunks(receiptIds, (ids) =>
            adminClient
              .from('purchase_receipt_items')
              .select('receipt_id, received_qty_pcs, landed_unit_cost_usd, received_unit_cost_usd')
              .in('receipt_id', ids),
          ).catch(() => []);
          for (const it of receiptItems as Array<{
            receipt_id?: string | null;
            received_qty_pcs?: number | null;
            landed_unit_cost_usd?: number | null;
            received_unit_cost_usd?: number | null;
          }>) {
            if (!it.receipt_id) continue;
            const lineCost =
              Number(it.received_qty_pcs ?? 0) *
              Number(it.landed_unit_cost_usd ?? it.received_unit_cost_usd ?? 0);
            receiptTotalsMap.set(
              it.receipt_id,
              round4((receiptTotalsMap.get(it.receipt_id) ?? 0) + lineCost),
            );
          }
        }

        const records: AdminSelfApprovalRecord[] = [];
        for (const item of matched) {
          const prof = profileMap.get(item.actorUserId);
          if (prof?.roleKey && prof.roleKey !== 'admin') continue;
          const rawDoc = item.row[item.spec.docCol];
          const documentNumber =
            item.spec.tableName === 'purchase_order_revisions'
              ? `REV #${String(rawDoc ?? '')}`
              : item.spec.tableName === 'lost_stock_recoveries'
                ? `REC-${String(item.row.id ?? '').slice(0, 8)}`
                : String(rawDoc ?? item.row.id ?? '—');
          const resolvedAmountUsd =
            item.spec.tableName === 'purchase_receipts' &&
            receiptTotalsMap.has(String(item.row.id ?? ''))
              ? receiptTotalsMap.get(String(item.row.id ?? ''))!
              : item.spec.amountFn(item.row);

          records.push({
            tableName: item.spec.tableName,
            module: item.spec.module,
            recordId: String(item.row.id ?? ''),
            documentNumber,
            actorUserId: item.actorUserId,
            actorEmail: prof?.email ?? null,
            actorName: prof?.fullName ?? null,
            amountUsd: round4(resolvedAmountUsd),
            approvedAt: String(item.row.approved_at ?? item.row.updated_at ?? item.row.created_at ?? ''),
          });
        }

        records.sort((a, b) => b.approvedAt.localeCompare(a.approvedAt));

        const byTable: Record<string, number> = {};
        for (const r of records) {
          byTable[r.tableName] = (byTable[r.tableName] ?? 0) + 1;
        }

        res.json({
          ok: true,
          records,
          summary: {
            totalRecords: records.length,
            totalAmountUsd: round4(records.reduce((sum, r) => sum + r.amountUsd, 0)),
            uniqueAdmins: new Set(records.map((r) => r.actorUserId)).size,
            byTable,
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 2b. Books Integrity & Subledger Reconciliation (9 Accounting Checks)
  // --------------------------------------------------------------------------
  router.get(
    '/reports/books-integrity',
    requireAuthAndPermission('reports.view'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { booksIntegrity } = await computeBooksIntegrityReport(adminClient);
        res.json({ ok: true, booksIntegrity });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 2b2. Executive Business Intelligence Endpoint (Reports Center & BI Views)
  // --------------------------------------------------------------------------
  router.get(
    '/reports/business-insights',
    requireAuthAndPermission('reports.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const granularity = parseGranularityParam(req.query.granularity, 'monthly');
        const compareMode = parseCompareModeParam(req.query.compareMode, 'previous_period');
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
        const stuckDays =
          typeof req.query.stuckDays === 'string' && req.query.stuckDays.trim()
            ? Math.max(1, Math.min(365, Number.parseInt(req.query.stuckDays.trim(), 10) || 7))
            : 7;

        const adminClient = createServerAdminSupabaseClient();
        const businessIntelligence = await fetchBusinessIntelligenceSnapshot({
          adminClient,
          granularity,
          compareMode,
          from: rawFrom,
          to: rawTo,
          compareFrom: rawCompareFrom,
          compareTo: rawCompareTo,
          stuckDays,
        });

        res.json({ ok: true, businessIntelligence });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 2c. Multi-Sheet Accountant Pack XLSX Export (11 Sheets + Embedded Charts)
  // --------------------------------------------------------------------------
  router.get(
    '/reports/accountant-pack/export',
    requireAuthAndPermission('reports.export'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        if (!req.auth!.effectivePermissions.includes('reports.view')) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Accountant Pack export requires reports.view and reports.export permissions.',
              km: 'ការនាំចេញកញ្ចប់គណនេយ្យករតម្រូវឱ្យមានសិទ្ធិមើល និងនាំចេញរបាយការណ៍។',
            },
          });
        }

        const filters = parseReportFilters(req.query as Record<string, unknown>);
        const compareMode = parseCompareModeParam(req.query.compareMode, 'previous_period');
        const period = resolveAnalyticsPeriod({
          granularity: filters.granularity,
          from: filters.from,
          to: filters.to,
        });
        const effectiveFrom = filters.from ?? period.from;
        const effectiveTo = filters.to ?? period.to;
        const adminClient = createServerAdminSupabaseClient();

        const [
          products,
          variants,
          categories,
          customers,
          suppliers,
          users,
          integrityRes,
          unifiedPnl,
          balanceSheet,
          cashFlow,
          journalEntries,
          businessIntel,
        ] = await Promise.all([
          fetchAllPaginated<SharedReportLookups['products'][number]>((from, to) =>
            adminClient.from('products').select('id, sku, name_en, name_km, category_id').order('id', { ascending: true }).range(from, to),
          ),
          fetchAllPaginated<SharedReportLookups['variants'][number]>((from, to) =>
            adminClient.from('product_variants').select('id, product_id, sku, color_id, size_id').order('id', { ascending: true }).range(from, to),
          ),
          fetchAllPaginated<SharedReportLookups['categories'][number]>((from, to) =>
            adminClient.from('categories').select('id, name_en, name_km').order('id', { ascending: true }).range(from, to),
          ),
          fetchAllPaginated<SharedReportLookups['customers'][number]>((from, to) =>
            adminClient
              .from('customers')
              .select('id, customer_code, name_en, name_km, phone, credit_limit_usd, outstanding_balance_usd')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated<SharedReportLookups['suppliers'][number]>((from, to) =>
            adminClient
              .from('suppliers')
              .select('id, code, name_en, name_km, phone, payment_terms_days')
              .order('id', { ascending: true })
              .range(from, to),
          ),
          fetchAllPaginated<SharedReportLookups['users'][number]>((from, to) =>
            adminClient.from('user_profiles').select('id, full_name_en, full_name_km, email').order('id', { ascending: true }).range(from, to),
          ),
          computeBooksIntegrityReport(adminClient),
          computeUnifiedProfitAndLoss({ adminClient, from: effectiveFrom, to: effectiveTo }),
          fetchBalanceSheetData({ adminClient, asOfDate: effectiveTo }),
          fetchCashFlowData({ adminClient, from: effectiveFrom, to: effectiveTo }),
          fetchAllPaginated<{
            id: string;
            entry_number: string;
            entry_date: string;
            source_type: string;
            reference_number: string | null;
            description: string;
            original_currency: string;
            fx_rate_snapshot: number | null;
          }>((from, to) => {
            let q = adminClient
              .from('journal_entries')
              .select('id, entry_number, entry_date, source_type, reference_number, description, original_currency, fx_rate_snapshot')
              .order('entry_date', { ascending: true })
              .order('id', { ascending: true });
            if (effectiveFrom) q = q.gte('entry_date', effectiveFrom);
            if (effectiveTo) q = q.lte('entry_date', effectiveTo);
            return q.range(from, to);
          }),
          fetchBusinessIntelligenceSnapshot({
            adminClient,
            granularity: filters.granularity,
            compareMode,
            from: effectiveFrom,
            to: effectiveTo,
            compareFrom: filters.compareFrom,
            compareTo: filters.compareTo,
            stuckDays: filters.stuckDays ?? 7,
          }),
        ]);

        const sharedLookups: SharedReportLookups = {
          products,
          variants,
          categories,
          customers,
          suppliers,
          users,
        };

        const filteredEntries = journalEntries.filter((e) => {
          const dt = String(e.entry_date ?? '').slice(0, 10);
          return dt >= effectiveFrom && dt <= effectiveTo;
        });

        const [customerDebtReport, supplierDebtReport, stockReport, journalLines] = await Promise.all([
          generateReportCore('customer-debt', { ...filters, from: null, to: null }, sharedLookups),
          generateReportCore('supplier-debt', { ...filters, from: null, to: null }, sharedLookups),
          generateReportCore('stock', { ...filters, from: null, to: null }, sharedLookups),
          filteredEntries.length > 0
            ? fetchInChunks<
                {
                  journal_entry_id: string;
                  line_no: number | null;
                  account_code: string;
                  debit_usd: number | null;
                  credit_usd: number | null;
                  memo: string | null;
                },
                string
              >(
                filteredEntries.map((e) => e.id),
                (ids) =>
                  adminClient
                    .from('journal_lines')
                    .select('id, journal_entry_id, line_no, account_code, debit_usd, credit_usd, memo')
                    .in('journal_entry_id', ids),
                100,
              )
            : Promise.resolve([]),
        ]);

        const entryById = new Map(filteredEntries.map((e) => [e.id, e]));
        const tbByCode = new Map(balanceSheet.trialBalanceRows.map((r) => [r.accountCode, r]));
        const journalRows = [...journalLines]
          .map((ln) => {
            const je = entryById.get(ln.journal_entry_id);
            const acct = tbByCode.get(ln.account_code);
            return {
              entryDate: je?.entry_date ?? '',
              entryNumber: je?.entry_number ?? '',
              sourceType: je?.source_type ?? '',
              referenceNumber: je?.reference_number ?? '',
              accountCode: ln.account_code,
              accountName: acct ? `${acct.nameEn} / ${acct.nameKm}` : ln.account_code,
              description: je?.description ?? '',
              memo: ln.memo ?? '',
              debitUsd: Number(ln.debit_usd ?? 0),
              creditUsd: Number(ln.credit_usd ?? 0),
              currency: je?.original_currency ?? 'USD',
              fxRate: Number(je?.fx_rate_snapshot ?? 4100),
            };
          })
          .sort((a, b) => {
            const dCmp = String(a.entryDate).localeCompare(String(b.entryDate));
            if (dCmp !== 0) return dCmp;
            return String(a.entryNumber).localeCompare(String(b.entryNumber));
          });

        const generatedPpDate = toPhnomPenhDateStr(new Date());
        const subtitle = `Period: ${effectiveFrom} to ${effectiveTo} (Asia/Phnom_Penh UTC+7) · Generated ${generatedPpDate}`;

        // Sheet 1: Executive & Books Integrity
        const integrityRows = integrityRes.booksIntegrity.checks.map((c) => ({
          checkName: `${c.titleEn} / ${c.titleKm}`,
          expectedUsd: c.expectedUsd,
          actualUsd: c.actualUsd,
          varianceUsd: c.varianceUsd,
          status: c.status,
          note: c.noteEn ?? '',
        }));

        // Sheet 2: Profit & Loss
        const pnl = unifiedPnl.pnl;
        const pnlRows = [
          { lineItem: 'Gross Sales Revenue / ការលក់ដុល', amountUsd: pnl.grossSalesUsd },
          { lineItem: 'Less: Sales Returns / ការបង្វិលទំនិញ', amountUsd: -pnl.salesReturnsUsd },
          ...(pnl.manualRevenueAdjustmentUsd !== 0
            ? [{ lineItem: 'Manual Revenue Adjustments', amountUsd: pnl.manualRevenueAdjustmentUsd }]
            : []),
          { lineItem: 'Net Revenue / ចំណូលសុទ្ធ', amountUsd: pnl.netRevenueUsd },
          { lineItem: 'Historical Sales COGS / ថ្លៃដើមលក់', amountUsd: pnl.historicalCogsUsd },
          { lineItem: 'Sold COGS Adjustment / កែតម្រូវថ្លៃដើមលក់', amountUsd: pnl.soldCogsAdjustmentUsd },
          ...(pnl.otherCogsAdjustmentUsd !== 0
            ? [{ lineItem: 'Other COGS Variance', amountUsd: pnl.otherCogsAdjustmentUsd }]
            : []),
          { lineItem: 'Total COGS / ថ្លៃដើមសរុប', amountUsd: pnl.totalCogsUsd },
          { lineItem: 'Gross Profit / ប្រាក់ចំណេញដុល', amountUsd: pnl.grossProfitUsd },
          { lineItem: 'Operating Expenses / ចំណាយប្រតិបត្តិការ', amountUsd: pnl.operatingExpensesUsd },
          { lineItem: 'Inventory Loss & Shortage / ខូចបាត់ស្តុក', amountUsd: pnl.inventoryLossExpenseUsd },
          { lineItem: 'Non-Inventory Shipping Expense / ថ្លៃដឹកជញ្ជូន', amountUsd: pnl.shippingExpenseUsd },
          ...(pnl.additionalExpensesUsd !== 0
            ? [{ lineItem: 'Additional / Manual Operating Expenses', amountUsd: pnl.additionalExpensesUsd }]
            : []),
          { lineItem: 'Total Expenses / ចំណាយសរុប', amountUsd: pnl.totalExpensesUsd },
          { lineItem: 'Net Profit / (Loss) / ចំណេញ/(ខាត) សុទ្ធ', amountUsd: pnl.netProfitUsd },
        ];

        // Sheet 3: Balance Sheet
        const balanceSheetRows = [
          ...balanceSheet.assets.map((a) => ({
            section: 'ASSET / ទ្រព្យសកម្ម',
            accountCode: a.accountCode,
            accountName: `${a.nameEn} / ${a.nameKm}`,
            balanceUsd: a.balanceUsd,
          })),
          {
            section: 'TOTAL ASSETS',
            accountCode: '',
            accountName: 'Total Assets / ទ្រព្យសកម្មសរុប',
            balanceUsd: balanceSheet.totalAssetsUsd,
          },
          ...balanceSheet.liabilities.map((l) => ({
            section: 'LIABILITY / បំណុល',
            accountCode: l.accountCode,
            accountName: `${l.nameEn} / ${l.nameKm}`,
            balanceUsd: l.balanceUsd,
          })),
          {
            section: 'TOTAL LIABILITIES',
            accountCode: '',
            accountName: 'Total Liabilities / បំណុលសរុប',
            balanceUsd: balanceSheet.totalLiabilitiesUsd,
          },
          ...balanceSheet.equity.map((e) => ({
            section: 'EQUITY / ដើមទុន',
            accountCode: e.accountCode,
            accountName: `${e.nameEn} / ${e.nameKm}`,
            balanceUsd: e.balanceUsd,
          })),
          {
            section: 'TOTAL EQUITY',
            accountCode: '',
            accountName: 'Total Equity / ដើមទុនសរុប',
            balanceUsd: balanceSheet.totalEquityUsd,
          },
          {
            section: 'LIABILITIES + EQUITY',
            accountCode: '',
            accountName: 'Total Liabilities & Equity / បំណុល និងដើមទុនសរុប',
            balanceUsd: balanceSheet.totalLiabilitiesAndEquityUsd,
          },
        ];

        // Sheet 5: Cash Flow Book
        const cashFlowRows = [
          {
            entryDate: effectiveFrom,
            entryNumber: 'OPENING',
            sourceType: 'BALANCE',
            accountCode: '1010+1020',
            counterAccounts: 'Opening Cash on Hand & Bank / QR',
            description: `Cash ${cashFlow.openingCashUsd.toFixed(2)} + Bank ${cashFlow.openingBankUsd.toFixed(2)}`,
            cashInUsd: 0,
            cashOutUsd: 0,
            netCashUsd: cashFlow.openingTotalUsd,
            runningBalanceUsd: cashFlow.openingTotalUsd,
          },
          ...cashFlow.movements.map((m) => ({
            entryDate: m.entryDate,
            entryNumber: m.entryNumber,
            sourceType: m.sourceType,
            accountCode: m.accountCode,
            counterAccounts: m.counterAccounts,
            description: m.description,
            cashInUsd: m.cashInUsd,
            cashOutUsd: m.cashOutUsd,
            netCashUsd: m.netCashUsd,
            runningBalanceUsd: m.runningBalanceUsd,
          })),
          {
            entryDate: effectiveTo,
            entryNumber: 'CLOSING',
            sourceType: 'BALANCE',
            accountCode: '1010+1020',
            counterAccounts: 'Closing Cash on Hand & Bank / QR',
            description: `Cash ${cashFlow.closingCashUsd.toFixed(2)} + Bank ${cashFlow.closingBankUsd.toFixed(2)} (Non-cash 1030 COD Clearing: $${cashFlow.codClearingMemo.closingUsd.toFixed(2)})`,
            cashInUsd: cashFlow.totalInflowUsd,
            cashOutUsd: cashFlow.totalOutflowUsd,
            netCashUsd: cashFlow.netCashChangeUsd,
            runningBalanceUsd: cashFlow.closingTotalUsd,
          },
        ];

        // Generate 4 pure-TS PNG chart graphics for Excel embedding
        const pnlChartPng = renderPnlTrendChartPng({
          series: businessIntel.pnlSeries,
          periodLabel: `${businessIntel.period.from} to ${businessIntel.period.to}${businessIntel.comparePeriod ? ` vs ${businessIntel.comparePeriod.from}..${businessIntel.comparePeriod.to}` : ''}`,
          hasPrevious: Boolean(businessIntel.comparePeriod),
        });
        const cashFlowChartPng = renderCashFlowTrendChartPng({
          buckets: businessIntel.cashFlowBuckets,
          openingUsd: businessIntel.cashFlowSummary.openingTotalUsd,
          closingUsd: businessIntel.cashFlowSummary.closingTotalUsd,
          codClearingUsd: businessIntel.cashFlowSummary.codClearing1030Usd,
        });
        const productsAndSlowStockPng = renderProductsAndSlowStockPng({
          topProducts: businessIntel.topProducts,
          slowStock: businessIntel.slowMovingStock,
          slowTotalValueUsd: businessIntel.inventorySummary.slowMovingValueUsd,
        });
        const expensesAndRiskMixPng = renderExpensesAndRiskMixPng({
          expenses: businessIntel.expenseBreakdown,
          aging: businessIntel.aging,
          codOpenUsd: businessIntel.codRisk.openCodBalanceUsd,
          codOverdueUsd: businessIntel.codRisk.overdueCodBalanceUsd,
        });

        // Sheet 1 Sections: Executive Decision Insights + Scorecard + 9 Books Integrity Checks
        const scorecardRows = [
          {
            kpiName: 'Net Sales Revenue / ចំណូលលក់សុទ្ធ',
            currentVal: businessIntel.pnlSummary.netRevenueUsd,
            previousVal: businessIntel.previousPnlSummary?.netRevenueUsd ?? 0,
            deltaVal: businessIntel.deltas?.netRevenueUsd.delta ?? 0,
            deltaPct: businessIntel.deltas?.netRevenueUsd.deltaPct ?? 0,
          },
          {
            kpiName: 'Gross Profit / ប្រាក់ចំណេញដុល',
            currentVal: businessIntel.pnlSummary.grossProfitUsd,
            previousVal: businessIntel.previousPnlSummary?.grossProfitUsd ?? 0,
            deltaVal: businessIntel.deltas?.grossProfitUsd.delta ?? 0,
            deltaPct: businessIntel.deltas?.grossProfitUsd.deltaPct ?? 0,
          },
          {
            kpiName: 'Total Expenses / ចំណាយសរុប',
            currentVal: businessIntel.pnlSummary.totalExpensesUsd,
            previousVal: businessIntel.previousPnlSummary?.totalExpensesUsd ?? 0,
            deltaVal: businessIntel.deltas?.totalExpensesUsd.delta ?? 0,
            deltaPct: businessIntel.deltas?.totalExpensesUsd.deltaPct ?? 0,
          },
          {
            kpiName: 'Net Profit / ប្រាក់ចំណេញសុទ្ធ',
            currentVal: businessIntel.pnlSummary.netProfitUsd,
            previousVal: businessIntel.previousPnlSummary?.netProfitUsd ?? 0,
            deltaVal: businessIntel.deltas?.netProfitUsd.delta ?? 0,
            deltaPct: businessIntel.deltas?.netProfitUsd.deltaPct ?? 0,
          },
        ];

        const decisionInsightRows = businessIntel.insights.map((ins) => ({
          severity: ins.severity,
          category: ins.category,
          title: `${ins.titleEn} / ${ins.titleKm}`,
          finding: `${ins.findingEn} | ${ins.findingKm}`,
          action: `${ins.actionEn} | ${ins.actionKm}`,
          metric: `${ins.metricLabel}: ${ins.metricValue}`,
        }));

        const ratiosRows = [
          {
            ratioName: 'Gross Margin % / អត្រាចំណេញដុល',
            valueDisplay: `${businessIntel.ratios.grossMarginPct.toFixed(2)}%`,
            benchmarkNote: 'Target >= 25% depending on retail mix',
          },
          {
            ratioName: 'Net Profit Margin % / អត្រាចំណេញសុទ្ធ',
            valueDisplay: `${businessIntel.ratios.netMarginPct.toFixed(2)}%`,
            benchmarkNote: `Expense Ratio: ${businessIntel.ratios.expenseToRevenuePct.toFixed(2)}% of Net Sales`,
          },
          {
            ratioName: 'Cash Runway / ចំនួនថ្ងៃទ្រទ្រង់សាច់ប្រាក់',
            valueDisplay:
              businessIntel.ratios.cashRunwayDays !== null
                ? `${businessIntel.ratios.cashRunwayDays} days`
                : 'Healthy / N/A',
            benchmarkNote: `Closing 1010+1020: $${businessIntel.cashFlowSummary.closingTotalUsd.toFixed(2)}`,
          },
          {
            ratioName: 'AR Collection (DSO) / ចំនួនថ្ងៃប្រមូលបំណុល',
            valueDisplay:
              businessIntel.ratios.arDaysDso !== null
                ? `${businessIntel.ratios.arDaysDso} days`
                : '0 days',
            benchmarkNote: `Overdue >30d: ${businessIntel.aging.overduePct.toFixed(1)}% · Open 1030 COD: $${businessIntel.codRisk.openCodBalanceUsd.toFixed(2)}`,
          },
          {
            ratioName: 'Slow-Moving Stock (>=60d) / ស្តុកកកស្ទះ',
            valueDisplay: `${businessIntel.ratios.slowMovingStockCount} SKUs ($${businessIntel.ratios.slowMovingStockValueUsd.toFixed(2)})`,
            benchmarkNote: `Total Stock Valuation: $${businessIntel.inventorySummary.totalValuationUsd.toFixed(2)}`,
          },
        ];

        const extraSheets: ReportExportSheetSpec[] = [
          {
            sheetTitle: 'Business Analysis & Charts',
            reportTitle: 'RetailPro — Business Analysis, Financial Ratios & Trend Charts (ការវិភាគអាជីវកម្ម និងក្រាហ្វិក)',
            subtitle: `${subtitle} · Baseline: ${businessIntel.comparePeriod ? `${businessIntel.comparePeriod.from}..${businessIntel.comparePeriod.to}` : 'None'}`,
            columns: [
              { key: 'ratioName', header: 'Key Decision Ratio / សូចនាករសម្រេចចិត្ត', width: 42 },
              { key: 'valueDisplay', header: 'Current Value / តម្លៃបច្ចុប្បន្ន', width: 26 },
              { key: 'benchmarkNote', header: 'Operational Context / បរិបទប្រតិបត្តិការ', width: 52 },
            ],
            rows: ratiosRows,
            images: [
              { buffer: pnlChartPng, col: 0, row: 11, width: 700, height: 278 },
              { buffer: cashFlowChartPng, col: 0, row: 27, width: 700, height: 278 },
              { buffer: productsAndSlowStockPng, col: 0, row: 43, width: 700, height: 270 },
              { buffer: expensesAndRiskMixPng, col: 0, row: 59, width: 700, height: 270 },
            ],
          },
          {
            sheetTitle: 'Trends & Benchmarks',
            reportTitle: 'RetailPro — Detailed Trends, Top SKUs, Slow Stock & Staff Mix (ទិន្នន័យនិន្នាការ និងចំណាត់ថ្នាក់)',
            subtitle,
            columns: [
              { key: 'period', header: 'Period Bucket', width: 16 },
              { key: 'netRevenueUsd', header: 'Net Revenue (USD)', format: 'currency_usd', width: 18 },
              { key: 'cogsUsd', header: 'COGS (USD)', format: 'currency_usd', width: 16 },
              { key: 'totalExpensesUsd', header: 'Expenses (USD)', format: 'currency_usd', width: 16 },
              { key: 'netProfitUsd', header: 'Net Profit (USD)', format: 'currency_usd', width: 16 },
              { key: 'prevRevenueUsd', header: 'Prev Period Rev (USD)', format: 'currency_usd', width: 20 },
              { key: 'prevProfitUsd', header: 'Prev Period Profit (USD)', format: 'currency_usd', width: 20 },
            ],
            rows: businessIntel.pnlSeries.map((b) => ({
              period: `${b.bucketKey} (${b.labelEn})`,
              netRevenueUsd: b.netRevenueUsd,
              cogsUsd: b.cogsUsd,
              totalExpensesUsd: b.totalExpensesUsd,
              netProfitUsd: b.netProfitUsd,
              prevRevenueUsd: b.previous?.netRevenueUsd ?? 0,
              prevProfitUsd: b.previous?.netProfitUsd ?? 0,
            })),
            extraSections: [
              {
                title: 'Cash Flow Trend Buckets (1010 + 1020) / និន្នាការលំហូរសាច់ប្រាក់',
                columns: [
                  { key: 'period', header: 'Period Bucket', width: 16 },
                  { key: 'cashInUsd', header: 'Cash Inflow (USD)', format: 'currency_usd', width: 18 },
                  { key: 'cashOutUsd', header: 'Cash Outflow (USD)', format: 'currency_usd', width: 18 },
                  { key: 'netCashUsd', header: 'Net Cash (USD)', format: 'currency_usd', width: 16 },
                  { key: 'closingBalanceUsd', header: 'Closing Balance (USD)', format: 'currency_usd', width: 20 },
                ],
                rows: businessIntel.cashFlowBuckets.map((cb) => ({
                  period: `${cb.bucketKey} (${cb.labelEn})`,
                  cashInUsd: cb.cashInUsd,
                  cashOutUsd: cb.cashOutUsd,
                  netCashUsd: cb.netCashUsd,
                  closingBalanceUsd: cb.closingBalanceUsd,
                })),
              },
              {
                title: 'Top 10 Products by Revenue & Margin / ផលិតផលលក់ដាច់កំពូលទាំង ១០',
                columns: [
                  { key: 'sku', header: 'SKU', width: 16 },
                  { key: 'productName', header: 'Product Name', width: 34 },
                  { key: 'qtySoldPcs', header: 'Qty Sold', format: 'integer', width: 12 },
                  { key: 'revenueUsd', header: 'Net Revenue (USD)', format: 'currency_usd', width: 18 },
                  { key: 'grossProfitUsd', header: 'Gross Profit (USD)', format: 'currency_usd', width: 18 },
                  { key: 'marginPct', header: 'Gross Margin %', format: 'percent', width: 16 },
                ],
                rows: businessIntel.topProducts.map((tp) => ({
                  sku: tp.sku,
                  productName: `${tp.nameEn} / ${tp.nameKm}`,
                  qtySoldPcs: tp.qtySoldPcs,
                  revenueUsd: tp.revenueUsd,
                  grossProfitUsd: tp.grossProfitUsd ?? 0,
                  marginPct: tp.marginPct ?? 0,
                })),
              },
              {
                title: 'Slow-Moving / Dead Stock (>=60 Days Unsold) / ស្តុកលក់យឺត (>=៦០ថ្ងៃ)',
                columns: [
                  { key: 'sku', header: 'Variant SKU', width: 18 },
                  { key: 'productName', header: 'Product', width: 34 },
                  { key: 'qtyOnHand', header: 'Qty on Hand', format: 'integer', width: 14 },
                  { key: 'valuationUsd', header: 'Capital Locked (USD)', format: 'currency_usd', width: 20 },
                  { key: 'daysSinceLastSale', header: 'Days Idle', format: 'integer', width: 12 },
                  { key: 'lastSaleDate', header: 'Last Sale Date', width: 16 },
                ],
                rows: businessIntel.slowMovingStock.map((ss) => ({
                  sku: ss.sku,
                  productName: `${ss.productNameEn} / ${ss.productNameKm}`,
                  qtyOnHand: ss.qtyOnHand,
                  valuationUsd: ss.valuationUsd,
                  daysSinceLastSale: ss.daysSinceLastSale,
                  lastSaleDate: ss.lastSaleDate ?? 'Never Sold',
                })),
              },
              {
                title: 'Operating Expense Breakdown & Staff Sales Performance / ចំណាយ និងលទ្ធផលបុគ្គលិក',
                columns: [
                  { key: 'itemType', header: 'Type', width: 14 },
                  { key: 'label', header: 'Category / Staff Name', width: 34 },
                  { key: 'primaryUsd', header: 'Amount / Sales (USD)', format: 'currency_usd', width: 20 },
                  { key: 'secondaryMetric', header: 'Orders / Prev (USD)', width: 18 },
                  { key: 'shareOrDiscPct', header: 'Share / Discount %', format: 'percent', width: 18 },
                ],
                rows: [
                  ...businessIntel.expenseBreakdown.map((ex) => ({
                    itemType: 'EXPENSE',
                    label: `${ex.categoryCode} · ${ex.nameEn} / ${ex.nameKm}`,
                    primaryUsd: ex.amountUsd,
                    secondaryMetric: `$${ex.previousAmountUsd.toFixed(2)}`,
                    shareOrDiscPct: ex.sharePct,
                  })),
                  ...businessIntel.staffPerformance.map((st) => ({
                    itemType: 'STAFF',
                    label: st.name,
                    primaryUsd: st.netSalesUsd,
                    secondaryMetric: `${st.orders} inv (Avg $${st.avgTicketUsd.toFixed(2)})`,
                    shareOrDiscPct: st.discountPct,
                  })),
                ],
              },
            ],
          },
          {
            sheetTitle: 'Profit & Loss',
            reportTitle: 'RetailPro — Profit & Loss Statement (របាយការណ៍ចំណេញ/ខាត)',
            subtitle,
            columns: [
              { key: 'lineItem', header: 'Statement Line', width: 48 },
              { key: 'amountUsd', header: 'Amount (USD)', format: 'currency_usd', width: 18 },
            ],
            rows: pnlRows,
          },
          {
            sheetTitle: 'Balance Sheet',
            reportTitle: `RetailPro — Balance Sheet As of ${balanceSheet.asOfDate} (តារាងតុល្យការ)`,
            subtitle: `Balanced: ${balanceSheet.balanced ? 'YES' : 'NO'} · Variance: $${balanceSheet.balanceVarianceUsd.toFixed(2)}`,
            columns: [
              { key: 'section', header: 'Section', width: 22 },
              { key: 'accountCode', header: 'Account Code', width: 14 },
              { key: 'accountName', header: 'Account Name', width: 48 },
              { key: 'balanceUsd', header: 'Balance (USD)', format: 'currency_usd', width: 18 },
            ],
            rows: balanceSheetRows,
          },
          {
            sheetTitle: 'Trial Balance',
            reportTitle: `RetailPro — Trial Balance As of ${balanceSheet.asOfDate} (តារាងតុល្យភាពសាកល្បង)`,
            subtitle: `Total Debit $${balanceSheet.totalDebitsUsd.toFixed(2)} = Total Credit $${balanceSheet.totalCreditsUsd.toFixed(2)}`,
            columns: [
              { key: 'accountCode', header: 'Code', width: 12 },
              { key: 'nameEn', header: 'Account (EN)', width: 30 },
              { key: 'nameKm', header: 'Account (KM)', width: 30 },
              { key: 'accountType', header: 'Type', width: 14 },
              { key: 'normalBalance', header: 'Normal', width: 10 },
              { key: 'totalDebitUsd', header: 'Total Debit (USD)', format: 'currency_usd', width: 18 },
              { key: 'totalCreditUsd', header: 'Total Credit (USD)', format: 'currency_usd', width: 18 },
              { key: 'endingBalanceUsd', header: 'Ending Balance (USD)', format: 'currency_usd', width: 20 },
            ],
            rows: balanceSheet.trialBalanceRows as unknown as Array<Record<string, unknown>>,
          },
          {
            sheetTitle: 'Cash Flow Book',
            reportTitle: 'RetailPro — Cash Flow Book 1010 & 1020 (លំហូរសាច់ប្រាក់)',
            subtitle,
            columns: [
              { key: 'entryDate', header: 'Date', format: 'date', width: 13 },
              { key: 'entryNumber', header: 'Journal #', width: 16 },
              { key: 'sourceType', header: 'Type', width: 16 },
              { key: 'accountCode', header: 'Cash/Bank Acct', width: 14 },
              { key: 'counterAccounts', header: 'Counter Account', width: 28 },
              { key: 'description', header: 'Description', width: 36 },
              { key: 'cashInUsd', header: 'Cash In (USD)', format: 'currency_usd', width: 16 },
              { key: 'cashOutUsd', header: 'Cash Out (USD)', format: 'currency_usd', width: 16 },
              { key: 'netCashUsd', header: 'Net Flow (USD)', format: 'currency_usd', width: 16 },
              { key: 'runningBalanceUsd', header: 'Running Cash (USD)', format: 'currency_usd', width: 18 },
            ],
            rows: cashFlowRows,
          },
          {
            sheetTitle: 'Journal Entries',
            reportTitle: 'RetailPro — Detailed Journal Lines (បញ្ជីទិនានុប្បវត្តិលម្អិត)',
            subtitle,
            columns: [
              { key: 'entryDate', header: 'Date', format: 'date', width: 13 },
              { key: 'entryNumber', header: 'Entry #', width: 16 },
              { key: 'sourceType', header: 'Source Type', width: 16 },
              { key: 'referenceNumber', header: 'Reference #', width: 18 },
              { key: 'accountCode', header: 'Account', width: 12 },
              { key: 'accountName', header: 'Account Name', width: 34 },
              { key: 'description', header: 'Description', width: 30 },
              { key: 'memo', header: 'Memo', width: 24 },
              { key: 'debitUsd', header: 'Debit (USD)', format: 'currency_usd', width: 16 },
              { key: 'creditUsd', header: 'Credit (USD)', format: 'currency_usd', width: 16 },
              { key: 'currency', header: 'Orig Curr', width: 10 },
              { key: 'fxRate', header: 'FX Rate', format: 'integer', width: 12 },
            ],
            rows: journalRows,
          },
          {
            sheetTitle: 'Customer Debt Aging',
            reportTitle: 'RetailPro — Customer Receivables Aging (បំណុលអតិថិជន)',
            subtitle,
            columns: customerDebtReport.columns,
            rows: customerDebtReport.rows,
          },
          {
            sheetTitle: 'Supplier Debt',
            reportTitle: 'RetailPro — Supplier Payables (បំណុលអ្នកផ្គត់ផ្គង់)',
            subtitle,
            columns: supplierDebtReport.columns,
            rows: supplierDebtReport.rows,
          },
          {
            sheetTitle: 'Stock Valuation',
            reportTitle: 'RetailPro — Stock Valuation (តារាងតម្លៃស្តុក)',
            subtitle,
            columns: stockReport.columns,
            rows: stockReport.rows,
          },
        ];

        const buffer = await buildReportWorkbookBuffer({
          sheetTitle: 'Executive & Integrity',
          reportTitle: 'RetailPro — Accountant Pack, Business Decisions & Books Integrity (កញ្ចប់គណនេយ្យករ)',
          subtitle: `${subtitle} · Integrity Pass ${integrityRes.booksIntegrity.passCount}/${integrityRes.booksIntegrity.checks.length} · Pending Sync ${integrityRes.booksIntegrity.pendingSync.totalPendingCount}`,
          columns: [
            { key: 'kpiName', header: 'Executive KPI (vs Previous Period)', width: 36 },
            { key: 'currentVal', header: 'Current Period (USD)', format: 'currency_usd', width: 20 },
            { key: 'previousVal', header: 'Previous Period (USD)', format: 'currency_usd', width: 20 },
            { key: 'deltaVal', header: 'Variance (USD)', format: 'currency_usd', width: 18 },
            { key: 'deltaPct', header: 'Change (%)', format: 'percent', width: 14 },
          ],
          rows: scorecardRows,
          extraSections: [
            {
              title: 'Automated Business Decision Insights / ការណែនាំសម្រេចចិត្តអាជីវកម្មស្វ័យប្រវត្តិ',
              columns: [
                { key: 'severity', header: 'Severity', width: 12 },
                { key: 'category', header: 'Focus Area', width: 16 },
                { key: 'title', header: 'Insight Title (EN / KM)', width: 42 },
                { key: 'finding', header: 'Finding & Evidence (EN / KM)', width: 52 },
                { key: 'action', header: 'Recommended Action (EN / KM)', width: 52 },
                { key: 'metric', header: 'Key Metric', width: 24 },
              ],
              rows: decisionInsightRows,
            },
            {
              title: 'Books Integrity Subledger Reconciliation (9 Checks) / ការផ្ទៀងផ្ទាត់សៀវភៅគណនេយ្យ',
              columns: [
                { key: 'checkName', header: 'Reconciliation Check (EN / KM)', width: 42 },
                { key: 'expectedUsd', header: 'Expected / Subledger (USD)', format: 'currency_usd', width: 24 },
                { key: 'actualUsd', header: 'Actual / GL (USD)', format: 'currency_usd', width: 22 },
                { key: 'varianceUsd', header: 'Variance (USD)', format: 'currency_usd', width: 18 },
                { key: 'status', header: 'Status', width: 12 },
                { key: 'note', header: 'Notes', width: 44 },
              ],
              rows: integrityRows,
            },
          ],
          extraSheets,
        });

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'REPORT_EXPORT',
          module: 'reports',
          recordId: 'accountant-pack',
          afterValue: {
            from: effectiveFrom,
            to: effectiveTo,
            compareMode,
            sheetCount: 11,
            embeddedChartCount: 4,
            integrityHealthy: integrityRes.booksIntegrity.healthy,
            insightCount: businessIntel.insights.length,
          },
        });

        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="retailpro-accountant-pack-${effectiveFrom}_to_${effectiveTo}.xlsx"`,
        );
        res.send(buffer);
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3. 11 Financial Reports + XLSX & Print/PDF Export
  // --------------------------------------------------------------------------
  router.get(
    '/reports/:reportType',
    requireAuthAndPermission('reports.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const reportType = req.params.reportType as ReportTypeKey;
        if (!VALID_REPORT_TYPES.has(reportType)) {
          throw new AppError('NOT_FOUND', { message: 'Unknown report type.' });
        }
        const filters = parseReportFilters(req.query as Record<string, unknown>);
        const report = await generateReportPayload(reportType, filters);
        res.json({ ok: true, report, filters });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/reports/:reportType/export',
    requireAuthAndPermission('reports.export'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const reportType = req.params.reportType as ReportTypeKey;
        if (!VALID_REPORT_TYPES.has(reportType)) {
          throw new AppError('NOT_FOUND', { message: 'Unknown report type.' });
        }
        const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'xlsx';
        const filters = parseReportFilters(req.query as Record<string, unknown>);
        const report = await generateReportPayload(reportType, filters);

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'REPORT_EXPORT',
          module: 'reports',
          recordId: reportType,
          afterValue: {
            reportType,
            format,
            rowCount: report.rows.length,
            filters,
          },
        });

        if (format === 'json') {
          res.json({ ok: true, report, exportedAt: new Date().toISOString() });
          return;
        }

        const generatedPpDate = toPhnomPenhDateStr(new Date());
        const dateLabel = `${filters.from ?? report.analytics.period.from} to ${filters.to ?? report.analytics.period.to} · Generated ${generatedPpDate} (UTC+7)`;
        const extraSheets: ReportExportSheetSpec[] = [];

        if (report.analytics.series.length > 0) {
          const labels = report.analytics.seriesLabels;
          const trendColumns: ReportExportColumn[] = [
            { key: 'period', header: `Period (${report.analytics.granularity.toUpperCase()})`, width: 18 },
            { key: 'primaryUsd', header: labels.primaryEn, format: 'currency_usd', width: 20 },
            ...(labels.secondaryEn
              ? [{ key: 'secondaryUsd', header: labels.secondaryEn, format: 'currency_usd' as const, width: 18 }]
              : []),
            ...(labels.tertiaryEn
              ? [{ key: 'tertiaryUsd', header: labels.tertiaryEn, format: 'currency_usd' as const, width: 20 }]
              : []),
            { key: 'count', header: 'Count', format: 'integer', width: 12 },
            ...(report.analytics.comparePeriod
              ? [
                  { key: 'prevPeriod', header: 'Compare Period', width: 18 },
                  { key: 'prevPrimaryUsd', header: `Compare ${labels.primaryEn}`, format: 'currency_usd' as const, width: 22 },
                  { key: 'deltaPct', header: 'Change (%)', format: 'percent' as const, width: 14 },
                ]
              : []),
          ];
          const trendRows = report.analytics.series.map((b) => {
            const deltaPct =
              b.previous && b.previous.primaryUsd !== 0
                ? round4(((b.primaryUsd - b.previous.primaryUsd) / Math.abs(b.previous.primaryUsd)) * 100)
                : 0;
            return {
              period: `${b.labelEn} (${b.bucketKey})`,
              primaryUsd: b.primaryUsd,
              ...(labels.secondaryEn ? { secondaryUsd: b.secondaryUsd ?? 0 } : {}),
              ...(labels.tertiaryEn ? { tertiaryUsd: b.tertiaryUsd ?? 0 } : {}),
              count: b.count,
              ...(report.analytics.comparePeriod
                ? {
                    prevPeriod: b.previous ? `${b.previous.labelEn} (${b.previous.bucketKey})` : '—',
                    prevPrimaryUsd: b.previous ? b.previous.primaryUsd : 0,
                    deltaPct,
                  }
                : {}),
            };
          });
          extraSheets.push({
            sheetTitle: 'Trend Series',
            reportTitle: `${report.titleEn} — ${report.analytics.granularity.toUpperCase()} Trend`,
            subtitle: dateLabel,
            columns: trendColumns,
            rows: trendRows,
          });
        }

        if (report.analytics.comparisonRows.length > 0) {
          extraSheets.push({
            sheetTitle: 'Period Comparison',
            reportTitle: `${report.titleEn} — Period Comparison`,
            subtitle: `${report.analytics.period.from}..${report.analytics.period.to} vs ${report.analytics.comparePeriod?.from ?? ''}..${report.analytics.comparePeriod?.to ?? ''}`,
            columns: [
              { key: 'metric', header: 'Metric', width: 32 },
              { key: 'currentValue', header: 'Current Period', format: 'currency_usd', width: 18 },
              { key: 'previousValue', header: 'Comparison Period', format: 'currency_usd', width: 18 },
              { key: 'deltaValue', header: 'Difference', format: 'currency_usd', width: 18 },
              { key: 'deltaPct', header: 'Change (%)', format: 'percent', width: 14 },
            ],
            rows: report.analytics.comparisonRows.map((c) => ({
              metric: c.labelEn,
              currentValue: c.currentValue,
              previousValue: c.previousValue,
              deltaValue: c.deltaValue,
              deltaPct: c.deltaPct ?? 0,
            })),
          });
        }

        const buffer = await buildReportWorkbookBuffer({
          sheetTitle: report.titleEn,
          reportTitle: `RetailPro — ${report.titleEn} (${report.titleKm})`,
          subtitle: dateLabel,
          columns: report.columns,
          rows: report.rows as Array<Record<string, unknown>>,
          ...(extraSheets.length > 0 ? { extraSheets } : {}),
        });

        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="retailpro-${reportType}-${generatedPpDate}.xlsx"`,
        );
        res.send(buffer);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
