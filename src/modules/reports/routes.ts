import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { computeDebtAgingBuckets, computeProfitAndLoss, round4 } from '@/src/lib/utils/finance';
import {
  buildReportWorkbookBuffer,
  DEFAULT_DASHBOARD_WIDGETS,
  normalizeDashboardWidgets,
  type ReportExportColumn,
} from '@/src/lib/utils/reports';
import { dashboardLayoutSaveSchema, parseWithAppError } from '@/src/lib/validation/schemas';
import {
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import { mapPostgresError, requireUuid, writePhase3Audit } from '@/src/modules/inventory/shared';
import type { DashboardWidgetConfig, ReportTypeKey } from '@/src/types/domain';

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
}

function parseReportFilters(query: Record<string, unknown>): ReportFilterParams {
  const optStr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const optUuid = (v: unknown) => {
    const s = optStr(v);
    return s ? requireUuid(s) : null;
  };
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
  };
}

function inDateRange(dt: string | null | undefined, from: string | null, to: string | null): boolean {
  if (!dt) return true;
  const d = dt.slice(0, 10);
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
]);

async function generateReportPayload(reportType: ReportTypeKey, filters: ReportFilterParams) {
  const adminClient = createServerAdminSupabaseClient();

  const [
    { data: products },
    { data: variants },
    { data: categories },
    { data: customers },
    { data: suppliers },
    { data: users },
  ] = await Promise.all([
    adminClient.from('products').select('id, sku, name_en, name_km, category_id'),
    adminClient.from('product_variants').select('id, product_id, sku, color_id, size_id'),
    adminClient.from('categories').select('id, name_en, name_km'),
    adminClient.from('customers').select('id, customer_code, name_en, name_km, phone, credit_limit_usd, outstanding_balance_usd'),
    adminClient.from('suppliers').select('id, code, name_en, name_km, phone, payment_terms_days'),
    adminClient.from('user_profiles').select('id, full_name_en, full_name_km, email'),
  ]);

  const productById = new Map((products ?? []).map((p) => [p.id, p]));
  const variantById = new Map((variants ?? []).map((v) => [v.id, v]));
  const categoryById = new Map((categories ?? []).map((c) => [c.id, c]));
  const customerById = new Map((customers ?? []).map((c) => [c.id, c]));
  const supplierById = new Map((suppliers ?? []).map((s) => [s.id, s]));
  const userById = new Map((users ?? []).map((u) => [u.id, u]));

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
    const [{ data: sales, error }, { data: saleItems }] = await Promise.all([
      adminClient.from('sales').select('*').order('created_at', { ascending: false }).limit(500),
      adminClient.from('sale_items').select('sale_id, variant_id, quantity_pcs, line_total_usd, cost_wac_usd_snapshot'),
    ]);
    if (error) throw mapPostgresError(error);

    const itemsBySale = new Map<string, NonNullable<typeof saleItems>>();
    for (const it of saleItems ?? []) {
      const list = itemsBySale.get(it.sale_id) ?? [];
      list.push(it);
      itemsBySale.set(it.sale_id, list);
    }

    const rows = (sales ?? [])
      .filter((s) => inDateRange(s.created_at, filters.from, filters.to))
      .filter((s) => (!filters.customerId ? true : s.customer_id === filters.customerId))
      .filter((s) => (!filters.staffId ? true : s.seller_id === filters.staffId))
      .filter((s) => (!filters.status ? true : s.status === filters.status))
      .filter((s) => {
        if (!filters.productId && !filters.categoryId && !filters.variantId) return true;
        const its = itemsBySale.get(s.id) ?? [];
        return its.some((it) => matchesProductHierarchy(it.variant_id));
      })
      .map((s) => {
        const cust = s.customer_id ? customerById.get(s.customer_id) : null;
        const staff = s.seller_id ? userById.get(s.seller_id) : null;
        const its = itemsBySale.get(s.id) ?? [];
        const cogsUsd = round4(
          its.reduce((sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0), 0),
        );
        return {
          date: s.created_at.slice(0, 10),
          invoiceNumber: s.invoice_number,
          customer: cust ? `${cust.customer_code} - ${cust.name_en}` : 'Walk-in',
          staff: staff?.full_name_en ?? s.seller_name_snapshot ?? '—',
          status: s.status,
          currency: s.currency_code,
          totalUsd: Number(s.total_usd ?? 0),
          paidUsd: Number(s.paid_usd ?? 0),
          outstandingUsd: Number(s.outstanding_usd ?? 0),
          cogsUsd,
          grossProfitUsd: round4(Number(s.total_usd ?? 0) - cogsUsd),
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
      { key: 'outstandingUsd', header: 'Debt (USD)', format: 'currency_usd', width: 15 },
      { key: 'cogsUsd', header: 'COGS (USD)', format: 'currency_usd', width: 15 },
      { key: 'grossProfitUsd', header: 'Gross Profit (USD)', format: 'currency_usd', width: 18 },
    ];

    return {
      reportType,
      titleEn: 'Sales Report',
      titleKm: 'របាយការណ៍លក់',
      columns,
      rows,
      summary: {
        invoiceCount: rows.length,
        totalSalesUsd: round4(rows.filter((r) => r.status !== 'VOIDED').reduce((s, r) => s + r.totalUsd, 0)),
        totalPaidUsd: round4(rows.filter((r) => r.status !== 'VOIDED').reduce((s, r) => s + r.paidUsd, 0)),
        totalOutstandingUsd: round4(rows.filter((r) => r.status !== 'VOIDED').reduce((s, r) => s + r.outstandingUsd, 0)),
      },
    };
  }

  if (reportType === 'purchases') {
    const [{ data: pos, error }, { data: poItems }] = await Promise.all([
      adminClient.from('purchase_orders').select('*').order('created_at', { ascending: false }).limit(500),
      adminClient.from('purchase_order_items').select('purchase_order_id, variant_id, ordered_qty_pcs, received_qty_pcs, line_total_usd'),
    ]);
    if (error) throw mapPostgresError(error);

    const itemsByPo = new Map<string, NonNullable<typeof poItems>>();
    for (const it of poItems ?? []) {
      const list = itemsByPo.get(it.purchase_order_id) ?? [];
      list.push(it);
      itemsByPo.set(it.purchase_order_id, list);
    }

    const rows = (pos ?? [])
      .filter((po) => inDateRange(po.created_at, filters.from, filters.to))
      .filter((po) => (!filters.supplierId ? true : po.supplier_id === filters.supplierId))
      .filter((po) => (!filters.staffId ? true : po.created_by === filters.staffId))
      .filter((po) => (!filters.status ? true : po.status === filters.status))
      .filter((po) => {
        if (!filters.productId && !filters.categoryId && !filters.variantId) return true;
        return (itemsByPo.get(po.id) ?? []).some((it) => matchesProductHierarchy(it.variant_id));
      })
      .map((po) => {
        const sup = supplierById.get(po.supplier_id);
        const staff = po.created_by ? userById.get(po.created_by) : null;
        const its = itemsByPo.get(po.id) ?? [];
        return {
          date: po.created_at.slice(0, 10),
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
      summary: {
        poCount: rows.length,
        totalOrderedUsd: round4(rows.filter((r) => r.status !== 'CANCELLED').reduce((s, r) => s + r.totalUsd, 0)),
      },
    };
  }

  if (reportType === 'stock') {
    const [{ data: balances, error }, { data: locations }] = await Promise.all([
      adminClient.from('inventory_balances').select('*').order('updated_at', { ascending: false }),
      adminClient.from('warehouse_locations').select('id, location_code'),
    ]);
    if (error) throw mapPostgresError(error);
    const locById = new Map((locations ?? []).map((l) => [l.id, l.location_code]));

    const rows = (balances ?? [])
      .filter((b) => matchesProductHierarchy(b.variant_id))
      .filter((b) => (!filters.status ? true : b.stock_condition === filters.status))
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

    return {
      reportType,
      titleEn: 'Stock Report (WH-MAIN)',
      titleKm: 'របាយការណ៍ស្តុកទំនិញ (WH-MAIN)',
      columns,
      rows,
      summary: {
        totalLines: rows.length,
        totalPcs: rows.reduce((s, r) => s + r.quantityPcs, 0),
        totalValuationUsd: round4(rows.reduce((s, r) => s + r.valuationUsd, 0)),
      },
    };
  }

  if (reportType === 'expenses') {
    const { data: expenses, error } = await adminClient
      .from('expenses')
      .select('*, expense_categories(code, name_en, name_km)')
      .order('expense_date', { ascending: false })
      .limit(500);
    if (error) throw mapPostgresError(error);

    const rows = (expenses ?? [])
      .filter((ex) => inDateRange(ex.expense_date, filters.from, filters.to))
      .filter((ex) => (!filters.staffId ? true : ex.requested_by === filters.staffId))
      .filter((ex) => (!filters.status ? true : ex.status === filters.status))
      .map((ex) => {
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

    return {
      reportType,
      titleEn: 'Expense Report',
      titleKm: 'របាយការណ៍ចំណាយ',
      columns,
      rows,
      summary: {
        expenseCount: rows.length,
        totalApprovedUsd: round4(
          rows
            .filter((r) => ['APPROVED', 'PARTIAL_PAID', 'PAID'].includes(r.status))
            .reduce((s, r) => s + r.amountUsd, 0),
        ),
        totalPaidUsd: round4(rows.reduce((s, r) => s + r.paidUsd, 0)),
      },
    };
  }

  if (reportType === 'gross-profit') {
    const [{ data: sales }, { data: saleItems }] = await Promise.all([
      adminClient.from('sales').select('id, status, customer_id, seller_id, created_at').neq('status', 'VOIDED'),
      adminClient.from('sale_items').select('sale_id, variant_id, quantity_pcs, returned_qty_pcs, line_total_usd, cost_wac_usd_snapshot'),
    ]);
    const validSales = new Map(
      (sales ?? [])
        .filter((s) => inDateRange(s.created_at, filters.from, filters.to))
        .filter((s) => (!filters.customerId ? true : s.customer_id === filters.customerId))
        .filter((s) => (!filters.staffId ? true : s.seller_id === filters.staffId))
        .map((s) => [s.id, s]),
    );

    const byVariant = new Map<
      string,
      { sku: string; productName: string; category: string; netQty: number; revenueUsd: number; cogsUsd: number }
    >();

    for (const it of saleItems ?? []) {
      if (!validSales.has(it.sale_id)) continue;
      if (!matchesProductHierarchy(it.variant_id)) continue;
      const v = variantById.get(it.variant_id);
      const prod = v ? productById.get(v.product_id) : null;
      const cat = prod ? categoryById.get(prod.category_id) : null;
      const qtySold = Math.max(0, Number(it.quantity_pcs) - Number(it.returned_qty_pcs ?? 0));
      const unitRev = Number(it.quantity_pcs) > 0 ? Number(it.line_total_usd) / Number(it.quantity_pcs) : 0;
      const rev = round4(qtySold * unitRev);
      const cogs = round4(qtySold * Number(it.cost_wac_usd_snapshot ?? 0));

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
      summary: {
        totalRevenueUsd: round4(rows.reduce((s, r) => s + r.revenueUsd, 0)),
        totalCogsUsd: round4(rows.reduce((s, r) => s + r.cogsUsd, 0)),
        totalGrossProfitUsd: round4(rows.reduce((s, r) => s + r.grossProfitUsd, 0)),
      },
    };
  }

  if (reportType === 'customer-debt') {
    const { data: openSales, error } = await adminClient
      .from('sales')
      .select('id, invoice_number, customer_id, status, total_usd, paid_usd, outstanding_usd, created_at')
      .in('status', ['PARTIAL_PAID', 'UNPAID'])
      .gt('outstanding_usd', 0);
    if (error) throw mapPostgresError(error);

    const salesByCust = new Map<string, NonNullable<typeof openSales>>();
    for (const s of openSales ?? []) {
      if (!s.customer_id) continue;
      if (!inDateRange(s.created_at, filters.from, filters.to)) continue;
      const list = salesByCust.get(s.customer_id) ?? [];
      list.push(s);
      salesByCust.set(s.customer_id, list);
    }

    const rows = (customers ?? [])
      .filter((c) => (!filters.customerId ? true : c.id === filters.customerId))
      .map((c) => {
        const list = salesByCust.get(c.id) ?? [];
        const aging = computeDebtAgingBuckets(
          list.map((inv) => ({ outstandingUsd: Number(inv.outstanding_usd ?? 0), createdAt: inv.created_at })),
        );
        return {
          customerCode: c.customer_code,
          customerName: `${c.name_en} / ${c.name_km}`,
          phone: c.phone ?? '—',
          creditLimitUsd: Number(c.credit_limit_usd ?? 0),
          bucket0To30Usd: aging.bucket0To30Usd,
          bucket31To60Usd: aging.bucket31To60Usd,
          bucket61To90Usd: aging.bucket61To90Usd,
          bucketOver90Usd: aging.bucketOver90Usd,
          totalOutstandingUsd: Number(c.outstanding_balance_usd ?? 0),
        };
      })
      .filter((r) => r.totalOutstandingUsd > 0 || filters.customerId === null);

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

    return {
      reportType,
      titleEn: 'Customer Debt & Aging Report',
      titleKm: 'របាយការណ៍បំណុលអតិថិជន',
      columns,
      rows,
      summary: {
        totalDebtUsd: round4(rows.reduce((s, r) => s + r.totalOutstandingUsd, 0)),
      },
    };
  }

  if (reportType === 'supplier-debt') {
    const [
      { data: pos },
      { data: receipts },
      { data: receiptItems },
      { data: costAdjs },
      { data: purchaseReturns },
      { data: allocs },
    ] = await Promise.all([
      adminClient.from('purchase_orders').select('id, supplier_id'),
      adminClient.from('purchase_receipts').select('id, purchase_order_id, status, confirmed_at, created_at').eq('status', 'CONFIRMED'),
      adminClient.from('purchase_receipt_items').select('id, receipt_id, received_qty_pcs, received_unit_cost_usd'),
      adminClient.from('post_receipt_cost_adjustments').select('receipt_item_id, received_qty_pcs, old_unit_cost_usd, new_unit_cost_usd').eq('status', 'APPROVED'),
      adminClient.from('purchase_returns').select('receipt_id, total_payable_reduction_usd'),
      adminClient.from('payment_allocations').select('purchase_receipt_id, allocated_usd, is_reversed').not('purchase_receipt_id', 'is', null).eq('is_reversed', false),
    ]);

    const poSupMap = new Map((pos ?? []).map((p) => [p.id, p.supplier_id]));
    const itemRecMap = new Map<string, string>();
    const baseByRec = new Map<string, number>();
    for (const ri of receiptItems ?? []) {
      itemRecMap.set(ri.id, ri.receipt_id);
      baseByRec.set(
        ri.receipt_id,
        round4((baseByRec.get(ri.receipt_id) ?? 0) + Number(ri.received_qty_pcs) * Number(ri.received_unit_cost_usd)),
      );
    }
    const adjByRec = new Map<string, number>();
    for (const ca of costAdjs ?? []) {
      const rId = itemRecMap.get(ca.receipt_item_id);
      if (!rId) continue;
      adjByRec.set(
        rId,
        round4((adjByRec.get(rId) ?? 0) + Number(ca.received_qty_pcs) * (Number(ca.new_unit_cost_usd) - Number(ca.old_unit_cost_usd))),
      );
    }
    const retByRec = new Map<string, number>();
    for (const pr of purchaseReturns ?? []) {
      retByRec.set(pr.receipt_id, round4((retByRec.get(pr.receipt_id) ?? 0) + Number(pr.total_payable_reduction_usd ?? 0)));
    }
    const paidByRec = new Map<string, number>();
    for (const al of allocs ?? []) {
      if (!al.purchase_receipt_id) continue;
      paidByRec.set(al.purchase_receipt_id, round4((paidByRec.get(al.purchase_receipt_id) ?? 0) + Number(al.allocated_usd ?? 0)));
    }

    const totalsBySup = new Map<string, { payable: number; paid: number; outstanding: number }>();
    for (const rec of receipts ?? []) {
      if (!inDateRange(rec.confirmed_at ?? rec.created_at, filters.from, filters.to)) continue;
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

    const rows = (suppliers ?? [])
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
      });

    const columns: ReportExportColumn[] = [
      { key: 'supplierCode', header: 'Code', width: 14 },
      { key: 'supplierName', header: 'Supplier', width: 30 },
      { key: 'phone', header: 'Phone', width: 16 },
      { key: 'paymentTermsDays', header: 'Terms (Days)', format: 'integer', width: 14 },
      { key: 'totalPayableUsd', header: 'Total Payable (USD)', format: 'currency_usd', width: 18 },
      { key: 'totalPaidUsd', header: 'Total Paid (USD)', format: 'currency_usd', width: 16 },
      { key: 'outstandingUsd', header: 'Outstanding Debt (USD)', format: 'currency_usd', width: 20 },
    ];

    return {
      reportType,
      titleEn: 'Supplier Debt & Payables Report',
      titleKm: 'របាយការណ៍បំណុលអ្នកផ្គត់ផ្គង់',
      columns,
      rows,
      summary: {
        totalOutstandingUsd: round4(rows.reduce((s, r) => s + r.outstandingUsd, 0)),
      },
    };
  }

  // profit-loss
  const [
    { data: sales },
    { data: saleItems },
    { data: salesReturns },
    { data: salesReturnItems },
    { data: costAdjs },
    { data: expenses },
    { data: journalLines },
  ] = await Promise.all([
    adminClient.from('sales').select('id, status, total_usd, created_at').neq('status', 'VOIDED'),
    adminClient.from('sale_items').select('sale_id, quantity_pcs, cost_wac_usd_snapshot'),
    adminClient.from('sales_returns').select('id, total_refund_usd, total_debt_reduction_usd, created_at'),
    adminClient.from('sales_return_items').select('sales_return_id, quantity_pcs, original_cost_wac_usd_snapshot'),
    adminClient.from('post_receipt_cost_adjustments').select('remaining_inventory_impact_usd, sold_cogs_impact_usd, approved_at').eq('status', 'APPROVED'),
    adminClient.from('expenses').select('amount_usd, expense_date').in('status', ['APPROVED', 'PARTIAL_PAID', 'PAID']),
    adminClient.from('journal_lines').select('account_code, debit_usd, credit_usd, journal_entries(entry_date)'),
  ]);

  const activeSales = (sales ?? []).filter((s) => inDateRange(s.created_at, filters.from, filters.to));
  const activeSaleIds = new Set(activeSales.map((s) => s.id));
  const grossSalesUsd = activeSales.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0);
  const historicalSalesCogsUsd = (saleItems ?? [])
    .filter((it) => activeSaleIds.has(it.sale_id))
    .reduce((sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0), 0);

  const activeReturns = (salesReturns ?? []).filter((sr) => inDateRange(sr.created_at, filters.from, filters.to));
  const activeRetIds = new Set(activeReturns.map((sr) => sr.id));
  const salesReturnsUsd = activeReturns.reduce(
    (sum, sr) => sum + Number(sr.total_refund_usd ?? 0) + Number(sr.total_debt_reduction_usd ?? 0),
    0,
  );
  const salesReturnCostRestoredUsd = (salesReturnItems ?? [])
    .filter((sri) => activeRetIds.has(sri.sales_return_id))
    .reduce((sum, sri) => sum + Number(sri.quantity_pcs) * Number(sri.original_cost_wac_usd_snapshot ?? 0), 0);

  const activeAdjs = (costAdjs ?? []).filter((ca) => inDateRange(ca.approved_at, filters.from, filters.to));
  const postReceiptSoldCogsAdjustmentUsd = activeAdjs.reduce((s, a) => s + Number(a.sold_cogs_impact_usd ?? 0), 0);
  const postReceiptRemainingInventoryAdjustmentUsd = activeAdjs.reduce(
    (s, a) => s + Number(a.remaining_inventory_impact_usd ?? 0),
    0,
  );

  const operatingExpensesUsd = (expenses ?? [])
    .filter((ex) => inDateRange(ex.expense_date, filters.from, filters.to))
    .reduce((sum, ex) => sum + Number(ex.amount_usd ?? 0), 0);

  let inventoryLossExpenseUsd = 0;
  let shippingExpenseUsd = 0;
  for (const jl of journalLines ?? []) {
    const jeRel = jl.journal_entries as { entry_date?: string } | { entry_date?: string }[] | null;
    const jeDate = Array.isArray(jeRel) ? jeRel[0]?.entry_date : jeRel?.entry_date;
    if (!inDateRange(jeDate, filters.from, filters.to)) continue;
    const net = Number(jl.debit_usd ?? 0) - Number(jl.credit_usd ?? 0);
    if (jl.account_code === '6010' || jl.account_code === '6020') inventoryLossExpenseUsd += net;
    if (jl.account_code === '6030') shippingExpenseUsd += net;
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

  const rows = [
    { lineItem: 'Gross Sales Revenue', amountUsd: pnl.grossSalesUsd },
    { lineItem: 'Less: Sales Returns', amountUsd: -pnl.salesReturnsUsd },
    { lineItem: 'Net Revenue', amountUsd: pnl.netRevenueUsd },
    { lineItem: 'Historical Sales COGS', amountUsd: pnl.historicalCogsUsd },
    { lineItem: 'Post-Receipt Sold COGS Adjustment', amountUsd: pnl.soldCogsAdjustmentUsd },
    { lineItem: 'Gross Profit', amountUsd: pnl.grossProfitUsd },
    { lineItem: 'Operating Expenses', amountUsd: pnl.operatingExpensesUsd },
    { lineItem: 'Inventory Loss & Shortage Expense', amountUsd: pnl.inventoryLossExpenseUsd },
    { lineItem: 'Non-Inventory Shipping Expense', amountUsd: pnl.shippingExpenseUsd },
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
    summary: pnl,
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

        if (body.scopeType !== 'USER' && !auth.effectivePermissions.includes('settings.manage')) {
          throw new AppError('AUTH_FORBIDDEN');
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
        const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : null;
        const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;
        const staffFilter = typeof req.query.staffId === 'string' && req.query.staffId ? requireUuid(req.query.staffId) : null;
        const productFilter = typeof req.query.productId === 'string' && req.query.productId ? requireUuid(req.query.productId) : null;

        const canSales = perms.has('pos.access') || perms.has('reports.view');
        const canFinance = perms.has('reports.view');
        const canPurchases = perms.has('purchases.view') || perms.has('reports.view');
        const canInventory = perms.has('inventory.view') || perms.has('reports.view');

        const adminClient = createServerAdminSupabaseClient();

        const [
          { data: sales },
          { data: saleItems },
          { data: variants },
          { data: products },
          { data: users },
          { data: customers },
          { data: balances },
          { data: expenses },
        ] = await Promise.all([
          canSales ? adminClient.from('sales').select('id, status, total_usd, paid_usd, outstanding_usd, seller_id, seller_name_snapshot, created_at').neq('status', 'VOIDED') : Promise.resolve({ data: [] }),
          canSales ? adminClient.from('sale_items').select('sale_id, variant_id, quantity_pcs, line_total_usd, cost_wac_usd_snapshot') : Promise.resolve({ data: [] }),
          canInventory || canSales ? adminClient.from('product_variants').select('id, product_id, sku') : Promise.resolve({ data: [] }),
          canInventory || canSales ? adminClient.from('products').select('id, name_en, name_km') : Promise.resolve({ data: [] }),
          adminClient.from('user_profiles').select('id, full_name_en, full_name_km, email'),
          canSales ? adminClient.from('customers').select('outstanding_balance_usd') : Promise.resolve({ data: [] }),
          canInventory ? adminClient.from('inventory_balances').select('quantity_pcs, wac_usd_snapshot, stock_condition').eq('stock_condition', 'AVAILABLE') : Promise.resolve({ data: [] }),
          canFinance ? adminClient.from('expenses').select('amount_usd, expense_date').in('status', ['APPROVED', 'PARTIAL_PAID', 'PAID']) : Promise.resolve({ data: [] }),
        ]);

        const varById = new Map((variants ?? []).map((v) => [v.id, v]));
        const prodById = new Map((products ?? []).map((p) => [p.id, p]));
        const userById = new Map((users ?? []).map((u) => [u.id, u]));

        const filteredSales = (sales ?? [])
          .filter((s) => inDateRange(s.created_at, from, to))
          .filter((s) => (!staffFilter ? true : s.seller_id === staffFilter));

        const saleIdSet = new Set(filteredSales.map((s) => s.id));
        const filteredItems = (saleItems ?? []).filter((it) => {
          if (!saleIdSet.has(it.sale_id)) return false;
          if (!productFilter) return true;
          const v = varById.get(it.variant_id);
          return v?.product_id === productFilter;
        });

        const totalSalesUsd = round4(filteredSales.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0));
        const totalCogsUsd = round4(
          filteredItems.reduce((sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0), 0),
        );
        const totalExpensesUsd = round4(
          (expenses ?? [])
            .filter((ex) => inDateRange(ex.expense_date, from, to))
            .reduce((sum, ex) => sum + Number(ex.amount_usd ?? 0), 0),
        );

        const byPeriodMap = new Map<string, { date: string; salesUsd: number; orders: number }>();
        for (const s of filteredSales) {
          const d = s.created_at.slice(0, 10);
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
          const cur = byProductMap.get(p.id) ?? {
            productId: p.id,
            nameEn: p.name_en,
            nameKm: p.name_km,
            qtyPcs: 0,
            revenueUsd: 0,
          };
          cur.qtyPcs += Number(it.quantity_pcs ?? 0);
          cur.revenueUsd = round4(cur.revenueUsd + Number(it.line_total_usd ?? 0));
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

        res.json({
          ok: true,
          permissions: { canSales, canFinance, canPurchases, canInventory },
          kpis: {
            totalSalesUsd: canSales ? totalSalesUsd : null,
            invoiceCount: canSales ? filteredSales.length : null,
            grossProfitUsd: canFinance ? round4(totalSalesUsd - totalCogsUsd) : null,
            operatingExpensesUsd: canFinance ? totalExpensesUsd : null,
            customerReceivablesUsd: canSales
              ? round4((customers ?? []).reduce((sum, c) => sum + Number(c.outstanding_balance_usd ?? 0), 0))
              : null,
            inventoryValuationUsd: canInventory
              ? round4((balances ?? []).reduce((sum, b) => sum + Number(b.quantity_pcs ?? 0) * Number(b.wac_usd_snapshot ?? 0), 0))
              : null,
          },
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
  // 2. 8 Financial Reports + XLSX & Print/PDF Export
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

        const dateLabel = `${filters.from ?? 'Start'} to ${filters.to ?? 'Today'} · Generated ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`;
        const buffer = await buildReportWorkbookBuffer({
          sheetTitle: report.titleEn,
          reportTitle: `RetailPro — ${report.titleEn} (${report.titleKm})`,
          subtitle: dateLabel,
          columns: report.columns,
          rows: report.rows as Array<Record<string, unknown>>,
        });

        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="retailpro-${reportType}-${new Date().toISOString().slice(0, 10)}.xlsx"`,
        );
        res.send(buffer);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
