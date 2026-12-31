import { describe, expect, it } from 'vitest';
import {
  isValidPngBuffer,
  renderCashFlowTrendChartPng,
  renderExpensesAndRiskMixPng,
  renderPnlTrendChartPng,
  renderProductsAndSlowStockPng,
} from '@/src/lib/utils/png-chart-renderer';
import type {
  AgingBucketsSummary,
  CashFlowTrendBucket,
  ExpenseCategoryBreakdownItem,
  PnlTrendBucket,
  SlowMovingStockItem,
  TopProductPerformanceItem,
} from '@/src/types/domain';

function readPngDimensions(buf: Buffer): { width: number; height: number } {
  // PNG IHDR starts at byte 8 (4-byte length + 4-byte 'IHDR' + 4-byte width + 4-byte height)
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('pure-TS PNG Chart Renderer (Vercel serverless compatible)', () => {
  it('renders valid PNG buffers with expected dimensions for all 4 BI charts', () => {
    const pnlSeries: PnlTrendBucket[] = [
      {
        bucketKey: '2026-04',
        labelEn: 'Apr',
        labelKm: 'មេសា',
        grossSalesUsd: 1200,
        salesReturnsUsd: 50,
        netRevenueUsd: 1150,
        cogsUsd: 650,
        grossProfitUsd: 500,
        operatingExpensesUsd: 150,
        otherExpensesUsd: 50,
        totalExpensesUsd: 200,
        netProfitUsd: 300,
        grossMarginPct: 43.48,
        orderCount: 15,
        previous: {
          bucketKey: '2026-03',
          labelEn: 'Mar',
          labelKm: 'មីនា',
          netRevenueUsd: 950,
          cogsUsd: 550,
          grossProfitUsd: 400,
          totalExpensesUsd: 180,
          netProfitUsd: 220,
          orderCount: 12,
        },
      },
      {
        bucketKey: '2026-05',
        labelEn: 'May',
        labelKm: 'ឧសភា',
        grossSalesUsd: 1500,
        salesReturnsUsd: 0,
        netRevenueUsd: 1500,
        cogsUsd: 800,
        grossProfitUsd: 700,
        operatingExpensesUsd: 200,
        otherExpensesUsd: 50,
        totalExpensesUsd: 250,
        netProfitUsd: 450,
        grossMarginPct: 46.67,
        orderCount: 20,
        previous: {
          bucketKey: '2026-04',
          labelEn: 'Apr',
          labelKm: 'មេសា',
          netRevenueUsd: 1150,
          cogsUsd: 650,
          grossProfitUsd: 500,
          totalExpensesUsd: 200,
          netProfitUsd: 300,
          orderCount: 15,
        },
      },
    ];

    const cfBuckets: CashFlowTrendBucket[] = [
      {
        bucketKey: '2026-04',
        labelEn: 'Apr',
        labelKm: 'មេសា',
        cashInUsd: 1100,
        cashOutUsd: 700,
        netCashUsd: 400,
        closingBalanceUsd: 900,
      },
      {
        bucketKey: '2026-05',
        labelEn: 'May',
        labelKm: 'ឧសភា',
        cashInUsd: 1400,
        cashOutUsd: 800,
        netCashUsd: 600,
        closingBalanceUsd: 1500,
      },
    ];

    const topProducts: TopProductPerformanceItem[] = [
      {
        productId: 'p1',
        sku: 'SKU-001',
        nameEn: 'Serum Bottle',
        nameKm: 'សេរ៉ូម',
        qtySoldPcs: 25,
        revenueUsd: 1250,
        cogsUsd: 625,
        grossProfitUsd: 625,
        marginPct: 50,
      },
    ];

    const slowStock: SlowMovingStockItem[] = [
      {
        variantId: 'v2',
        sku: 'SKU-SLOW-99',
        productNameEn: 'Winter Scarf',
        productNameKm: 'ក្រមា',
        qtyOnHand: 40,
        valuationUsd: 480,
        daysSinceLastSale: 92,
        lastSaleDate: '2026-02-01',
      },
    ];

    const expenses: ExpenseCategoryBreakdownItem[] = [
      {
        categoryCode: 'RENT',
        nameEn: 'Store Rent',
        nameKm: 'ថ្លៃជួលហាង',
        amountUsd: 350,
        sharePct: 70,
        previousAmountUsd: 350,
        deltaPct: 0,
      },
    ];

    const aging: AgingBucketsSummary = {
      current0To30Usd: 400,
      overdue31To60Usd: 150,
      overdue61PlusUsd: 100,
      totalReceivablesUsd: 650,
      overduePct: 38.46,
      supplierPayablesUsd: 220,
    };

    const pnlPng = renderPnlTrendChartPng({
      series: pnlSeries,
      periodLabel: '2026-04-01 to 2026-05-31',
      hasPrevious: true,
    });
    const cfPng = renderCashFlowTrendChartPng({
      buckets: cfBuckets,
      openingUsd: 500,
      closingUsd: 1500,
      codClearingUsd: 120,
    });
    const prodPng = renderProductsAndSlowStockPng({
      topProducts,
      slowStock,
      slowTotalValueUsd: 480,
    });
    const expPng = renderExpensesAndRiskMixPng({
      expenses,
      aging,
      codOpenUsd: 120,
      codOverdueUsd: 60,
    });

    for (const buf of [pnlPng, cfPng, prodPng, expPng]) {
      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(buf.length).toBeGreaterThan(500);
      expect(isValidPngBuffer(buf)).toBe(true);
    }

    expect(readPngDimensions(pnlPng)).toEqual({ width: 880, height: 350 });
    expect(readPngDimensions(cfPng)).toEqual({ width: 880, height: 350 });
    expect(readPngDimensions(prodPng)).toEqual({ width: 880, height: 340 });
    expect(readPngDimensions(expPng)).toEqual({ width: 880, height: 340 });
  });

  it('gracefully renders empty-data fallback charts without crashing', () => {
    const emptyAging: AgingBucketsSummary = {
      current0To30Usd: 0,
      overdue31To60Usd: 0,
      overdue61PlusUsd: 0,
      totalReceivablesUsd: 0,
      overduePct: 0,
      supplierPayablesUsd: 0,
    };

    const buffers = [
      renderPnlTrendChartPng({ series: [], periodLabel: 'Empty', hasPrevious: false }),
      renderCashFlowTrendChartPng({ buckets: [], openingUsd: 0, closingUsd: 0, codClearingUsd: 0 }),
      renderProductsAndSlowStockPng({ topProducts: [], slowStock: [], slowTotalValueUsd: 0 }),
      renderExpensesAndRiskMixPng({ expenses: [], aging: emptyAging, codOpenUsd: 0, codOverdueUsd: 0 }),
    ];

    for (const buf of buffers) {
      expect(isValidPngBuffer(buf)).toBe(true);
      expect(buf.length).toBeGreaterThan(300);
    }
  });
});
