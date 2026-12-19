import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  buildBucketRange,
  buildPnlComparisonRows,
  buildPnlSeriesForPeriod,
  computeAnalyticsDelta,
  mergePnlComparisonBuckets,
  phnomPenhDateBoundsToUtcIso,
  resolveComparisonPeriod,
  resolveDefaultAnalyticsPeriod,
  toPhnomPenhDateStr,
} from '@/src/lib/utils/analytics';
import { buildReportWorkbookBuffer } from '@/src/lib/utils/reports';

describe('RetailPro Analytics & Period Comparison Utilities', () => {
  it('converts UTC timestamps to Asia/Phnom_Penh (UTC+7) business dates accurately', () => {
    // 2026-03-01 18:30 UTC is 2026-03-02 01:30 in Phnom Penh
    expect(toPhnomPenhDateStr('2026-03-01T18:30:00.000Z')).toBe('2026-03-02');
    // 2026-03-01 00:15 UTC is 2026-03-01 07:15 in Phnom Penh
    expect(toPhnomPenhDateStr('2026-03-01T00:15:00.000Z')).toBe('2026-03-01');
    // Pure YYYY-MM-DD DATE column values remain unchanged
    expect(toPhnomPenhDateStr('2026-03-15')).toBe('2026-03-15');

    const bounds = phnomPenhDateBoundsToUtcIso('2026-03-01', '2026-03-31');
    expect(bounds.fromIsoStart).toBe('2026-02-28T17:00:00.000Z');
    expect(bounds.toIsoEnd).toBe('2026-03-31T16:59:59.999Z');
  });

  it('resolves calendar-aware previous_period, year_over_year, and custom comparison ranges', () => {
    // Full year -> previous full year
    expect(
      resolveComparisonPeriod({
        period: { from: '2026-01-01', to: '2026-12-31' },
        compareMode: 'previous_period',
      }),
    ).toEqual({ from: '2025-01-01', to: '2025-12-31' });

    // Full calendar month (March 2026) -> February 2026 (28 days)
    expect(
      resolveComparisonPeriod({
        period: { from: '2026-03-01', to: '2026-03-31' },
        compareMode: 'previous_period',
      }),
    ).toEqual({ from: '2026-02-01', to: '2026-02-28' });

    // Custom 7-day range -> immediately preceding 7 days
    expect(
      resolveComparisonPeriod({
        period: { from: '2026-04-10', to: '2026-04-16' },
        compareMode: 'previous_period',
      }),
    ).toEqual({ from: '2026-04-03', to: '2026-04-09' });

    // Year-over-year including leap day clamping
    expect(
      resolveComparisonPeriod({
        period: { from: '2024-02-01', to: '2024-02-29' },
        compareMode: 'year_over_year',
      }),
    ).toEqual({ from: '2023-02-01', to: '2023-02-28' });

    // Custom explicit range (auto-swaps if reversed)
    expect(
      resolveComparisonPeriod({
        period: { from: '2026-03-01', to: '2026-03-31' },
        compareMode: 'custom',
        compareFrom: '2025-12-31',
        compareTo: '2025-12-01',
      }),
    ).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  });

  it('generates zero-gap daily, monthly, and yearly bucket ranges with Khmer and English labels', () => {
    const fixedNow = new Date('2026-06-15T04:00:00.000Z'); // 2026-06-15 Phnom Penh
    const dailyDef = resolveDefaultAnalyticsPeriod('daily', fixedNow);
    expect(dailyDef).toEqual({ from: '2026-05-17', to: '2026-06-15' });
    expect(buildBucketRange(dailyDef.from, dailyDef.to, 'daily')).toHaveLength(30);

    const monthlyDef = resolveDefaultAnalyticsPeriod('monthly', fixedNow);
    expect(monthlyDef).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    const monthlyBuckets = buildBucketRange(monthlyDef.from, monthlyDef.to, 'monthly');
    expect(monthlyBuckets).toHaveLength(12);
    expect(monthlyBuckets[0]).toEqual({ bucketKey: '2026-01', labelEn: 'Jan', labelKm: 'មករា' });

    const yearlyDef = resolveDefaultAnalyticsPeriod('yearly', fixedNow);
    expect(yearlyDef).toEqual({ from: '2022-01-01', to: '2026-12-31' });
    expect(buildBucketRange(yearlyDef.from, yearlyDef.to, 'yearly').map((b) => b.bucketKey)).toEqual([
      '2022',
      '2023',
      '2024',
      '2025',
      '2026',
    ]);
  });

  it('builds P&L trend buckets whose sums reconcile 100% with the period P&L summary and comparison rows', () => {
    const current = buildPnlSeriesForPeriod({
      period: { from: '2026-01-01', to: '2026-03-31' },
      granularity: 'monthly',
      raw: {
        sales: [
          { id: 's1', total_usd: 1500, total_khr: 0, currency_code: 'USD', created_at: '2026-01-15T10:00:00Z' },
          { id: 's2', total_usd: 2500, total_khr: 0, currency_code: 'USD', created_at: '2026-03-10T18:00:00Z' }, // 2026-03-11 PP
        ],
        saleItems: [
          { sale_id: 's1', quantity_pcs: 10, cost_wac_usd_snapshot: 60 },
          { sale_id: 's2', quantity_pcs: 20, cost_wac_usd_snapshot: 50 },
        ],
        salesReturns: [
          { id: 'r1', total_refund_usd: 100, total_debt_reduction_usd: 0, created_at: '2026-03-12T05:00:00Z' },
        ],
        salesReturnItems: [
          { sales_return_id: 'r1', quantity_pcs: 1, original_cost_wac_usd_snapshot: 50 },
        ],
        costAdjustments: [
          { sold_cogs_impact_usd: 40, remaining_inventory_impact_usd: 10, approved_at: '2026-02-05T08:00:00Z' },
        ],
        expenses: [
          { amount_usd: 200, expense_date: '2026-01-20' },
          { amount_usd: 300, expense_date: '2026-03-20' },
        ],
        journalExpenseLines: [
          { account_code: '6010', debit_usd: 25, credit_usd: 0, entry_date: '2026-02-14' },
        ],
      },
    });

    expect(current.buckets).toHaveLength(3); // Jan, Feb (zero sales but has cost adj + inv loss), Mar
    expect(current.buckets[0]?.netRevenueUsd).toBe(1500);
    expect(current.buckets[0]?.cogsUsd).toBe(600);
    expect(current.buckets[0]?.netProfitUsd).toBe(700); // 1500 - 600 - 200

    expect(current.buckets[1]?.cogsUsd).toBe(40);
    expect(current.buckets[1]?.otherExpensesUsd).toBe(25);
    expect(current.buckets[1]?.netProfitUsd).toBe(-65);

    expect(current.buckets[2]?.netRevenueUsd).toBe(2400); // 2500 - 100
    expect(current.buckets[2]?.cogsUsd).toBe(950); // 1000 - 50
    expect(current.buckets[2]?.netProfitUsd).toBe(1150); // 2400 - 950 - 300

    // Reconcile bucket sums to overall period summary
    const sumNetRev = current.buckets.reduce((s, b) => s + b.netRevenueUsd, 0);
    const sumCogs = current.buckets.reduce((s, b) => s + b.cogsUsd, 0);
    const sumNetProfit = current.buckets.reduce((s, b) => s + b.netProfitUsd, 0);
    expect(sumNetRev).toBe(current.summary.netRevenueUsd);
    expect(sumCogs).toBe(current.summary.totalCogsUsd);
    expect(sumNetProfit).toBe(current.summary.netProfitUsd);

    const previous = buildPnlSeriesForPeriod({
      period: { from: '2025-01-01', to: '2025-03-31' },
      granularity: 'monthly',
      raw: {
        sales: [
          { id: 'ps1', total_usd: 2000, total_khr: 0, currency_code: 'USD', created_at: '2025-01-10T10:00:00Z' },
        ],
        saleItems: [{ sale_id: 'ps1', quantity_pcs: 10, cost_wac_usd_snapshot: 100 }],
        salesReturns: [],
        salesReturnItems: [],
        costAdjustments: [],
        expenses: [{ amount_usd: 200, expense_date: '2025-01-15' }],
        journalExpenseLines: [],
      },
    });

    const merged = mergePnlComparisonBuckets(current.buckets, previous.buckets);
    expect(merged[0]?.previous?.netRevenueUsd).toBe(2000);
    expect(merged[0]?.previous?.netProfitUsd).toBe(800);

    const deltaRev = computeAnalyticsDelta(current.summary.netRevenueUsd, previous.summary.netRevenueUsd);
    expect(deltaRev.delta).toBe(1900);
    expect(deltaRev.deltaPct).toBe(95);

    const compRows = buildPnlComparisonRows(current.summary, previous.summary);
    const netProfitRow = compRows.find((r) => r.metricKey === 'netProfitUsd');
    expect(netProfitRow?.currentValue).toBe(1785);
    expect(netProfitRow?.previousValue).toBe(800);
    expect(netProfitRow?.deltaValue).toBe(985);
  });

  it('builds multi-sheet XLSX workbooks including Trend Series and Period Comparison sheets', async () => {
    const buffer = await buildReportWorkbookBuffer({
      sheetTitle: 'Sales Report',
      reportTitle: 'RetailPro — Sales Report',
      subtitle: '2026-01-01 to 2026-03-31',
      columns: [
        { key: 'invoiceNumber', header: 'Invoice #', width: 18 },
        { key: 'totalUsd', header: 'Total (USD)', format: 'currency_usd', width: 15 },
      ],
      rows: [{ invoiceNumber: 'INV-2026-0001', totalUsd: 150 }],
      extraSheets: [
        {
          sheetTitle: 'Trend Series',
          reportTitle: 'Sales Report — MONTHLY Trend',
          columns: [
            { key: 'period', header: 'Period', width: 18 },
            { key: 'primaryUsd', header: 'Total Sales ($)', format: 'currency_usd', width: 18 },
          ],
          rows: [{ period: 'Jan (2026-01)', primaryUsd: 150 }],
        },
        {
          sheetTitle: 'Period Comparison',
          reportTitle: 'Sales Report — Period Comparison',
          columns: [
            { key: 'metric', header: 'Metric', width: 24 },
            { key: 'currentValue', header: 'Current', format: 'currency_usd', width: 16 },
            { key: 'previousValue', header: 'Previous', format: 'currency_usd', width: 16 },
          ],
          rows: [{ metric: 'Total Sales', currentValue: 150, previousValue: 100 }],
        },
      ],
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Sales Report',
      'Trend Series',
      'Period Comparison',
    ]);
  });
});
