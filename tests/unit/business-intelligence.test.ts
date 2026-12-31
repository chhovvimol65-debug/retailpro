import { describe, expect, it } from 'vitest';
import { computeBusinessIntelligenceSnapshot } from '@/src/lib/utils/business-intelligence';
import type { ProfitLossSummary } from '@/src/lib/utils/finance';
import type { BalanceSheetStatement, CashFlowStatement } from '@/src/types/domain';

function makePnlSummary(overrides: Partial<ProfitLossSummary> = {}): ProfitLossSummary {
  return {
    grossSalesUsd: 1000,
    salesReturnsUsd: 0,
    manualRevenueAdjustmentUsd: 0,
    netRevenueUsd: 1000,
    historicalCogsUsd: 550,
    soldCogsAdjustmentUsd: 0,
    otherCogsAdjustmentUsd: 0,
    totalCogsUsd: 550,
    grossProfitUsd: 450,
    grossMarginPct: 45,
    operatingExpensesUsd: 150,
    inventoryLossExpenseUsd: 20,
    shippingExpenseUsd: 30,
    additionalExpensesUsd: 0,
    totalExpensesUsd: 200,
    netProfitUsd: 250,
    remainingInventoryAdjustmentUsd: 0,
    ...overrides,
  };
}

function makeBalanceSheet(overrides: Partial<BalanceSheetStatement> = {}): BalanceSheetStatement {
  return {
    asOfDate: '2026-05-31',
    assets: [
      { accountCode: '1010', nameEn: 'Cash', nameKm: 'សាច់ប្រាក់', accountType: 'ASSET', normalBalance: 'DEBIT', balanceUsd: 400 },
      { accountCode: '1020', nameEn: 'Bank', nameKm: 'ធនាគារ', accountType: 'ASSET', normalBalance: 'DEBIT', balanceUsd: 600 },
      { accountCode: '1030', nameEn: 'Courier COD Clearing', nameKm: 'COD 1030', accountType: 'ASSET', normalBalance: 'DEBIT', balanceUsd: 250 },
      { accountCode: '1110', nameEn: 'Accounts Receivable', nameKm: 'បំណុលអតិថិជន', accountType: 'ASSET', normalBalance: 'DEBIT', balanceUsd: 500 },
      { accountCode: '1210', nameEn: 'Inventory', nameKm: 'ស្តុក', accountType: 'ASSET', normalBalance: 'DEBIT', balanceUsd: 2000 },
    ],
    liabilities: [
      { accountCode: '2010', nameEn: 'Accounts Payable', nameKm: 'បំណុលអ្នកផ្គត់ផ្គង់', accountType: 'LIABILITY', normalBalance: 'CREDIT', balanceUsd: 350 },
    ],
    equity: [
      { accountCode: '3010', nameEn: 'Owner Capital', nameKm: 'ដើមទុន', accountType: 'EQUITY', normalBalance: 'CREDIT', balanceUsd: 3150 },
    ],
    contributedEquityUsd: 3150,
    currentNetEarningsUsd: 250,
    totalAssetsUsd: 3750,
    totalLiabilitiesUsd: 350,
    totalEquityUsd: 3400,
    totalLiabilitiesAndEquityUsd: 3750,
    balanceVarianceUsd: 0,
    balanced: true,
    totalDebitsUsd: 3750,
    totalCreditsUsd: 3750,
    trialBalanceVarianceUsd: 0,
    trialBalanced: true,
    trialBalanceRows: [],
    ...overrides,
  };
}

function makeCashFlow(overrides: Partial<CashFlowStatement> = {}): CashFlowStatement {
  return {
    period: { from: '2026-05-01', to: '2026-05-31' },
    openingCashUsd: 300,
    openingBankUsd: 500,
    openingTotalUsd: 800,
    totalInflowUsd: 950,
    totalOutflowUsd: 750,
    netCashChangeUsd: 200,
    closingCashUsd: 400,
    closingBankUsd: 600,
    closingTotalUsd: 1000,
    reconciledClosingUsd: 1000,
    reconciled: true,
    reconciliationVarianceUsd: 0,
    operatingNetUsd: 200,
    financingNetUsd: 0,
    codClearingMemo: {
      accountCode: '1030',
      openingUsd: 100,
      addedUsd: 300,
      clearedUsd: 150,
      closingUsd: 250,
      noteEn: 'Memo',
      noteKm: 'កំណត់ត្រា',
    },
    activitySummary: [],
    movements: [
      {
        entryId: 'je-1',
        entryNumber: 'JE-001',
        entryDate: '2026-05-10',
        sourceType: 'SALE',
        referenceNumber: 'INV-1',
        accountCode: '1010',
        accountNameEn: 'Cash',
        accountNameKm: 'សាច់ប្រាក់',
        activityCategory: 'OPERATING',
        counterAccounts: '4010',
        description: 'Cash sale',
        cashInUsd: 950,
        cashOutUsd: 0,
        netCashUsd: 950,
        netCashKhr: 3_895_000,
        fxRateSnapshot: 4100,
        runningBalanceUsd: 1750,
      },
      {
        entryId: 'je-2',
        entryNumber: 'JE-002',
        entryDate: '2026-05-15',
        sourceType: 'EXPENSE',
        referenceNumber: 'EXP-1',
        accountCode: '1020',
        accountNameEn: 'Bank',
        accountNameKm: 'ធនាគារ',
        activityCategory: 'OPERATING',
        counterAccounts: '6110',
        description: 'Rent',
        cashInUsd: 0,
        cashOutUsd: 750,
        netCashUsd: -750,
        netCashKhr: -3_075_000,
        fxRateSnapshot: 4100,
        runningBalanceUsd: 1000,
      },
    ],
    ...overrides,
  };
}

describe('Business Intelligence & Decision Insights Engine', () => {
  it('computes ratios, aging buckets, slow-moving stock (>=60d), staff discounts, and automated bilingual insights', () => {
    const snap = computeBusinessIntelligenceSnapshot({
      granularity: 'monthly',
      compareMode: 'previous_period',
      period: { from: '2026-05-01', to: '2026-05-31' },
      comparePeriod: { from: '2026-04-01', to: '2026-04-30' },
      stuckDays: 7,
      slowStockThresholdDays: 60,
      currentPnl: {
        summary: makePnlSummary({
          netRevenueUsd: 1000,
          totalCogsUsd: 550,
          grossProfitUsd: 450,
          grossMarginPct: 45,
          totalExpensesUsd: 200,
          netProfitUsd: 250,
        }),
        raw: {
          sales: [
            { id: 's1', total_usd: 1000, created_at: '2026-05-10T04:00:00Z' },
          ],
          salesReturns: [],
          saleItems: [
            { sale_id: 's1', quantity_pcs: 10, cost_wac_usd_snapshot: 55 },
          ],
          salesReturnItems: [],
          costAdjustments: [],
          expenses: [
            { amount_usd: 200, expense_date: '2026-05-15' },
          ],
          journalExpenseLines: [],
        },
      },
      previousPnl: {
        summary: makePnlSummary({
          netRevenueUsd: 1200,
          totalCogsUsd: 600,
          grossProfitUsd: 600,
          grossMarginPct: 50,
          totalExpensesUsd: 150,
          netProfitUsd: 450,
        }),
        raw: {
          sales: [
            { id: 's0', total_usd: 1200, created_at: '2026-04-10T04:00:00Z' },
          ],
          salesReturns: [],
          saleItems: [
            { sale_id: 's0', quantity_pcs: 12, cost_wac_usd_snapshot: 50 },
          ],
          salesReturnItems: [],
          costAdjustments: [],
          expenses: [
            { amount_usd: 150, expense_date: '2026-04-15' },
          ],
          journalExpenseLines: [],
        },
      },
      balanceSheet: makeBalanceSheet(),
      cashFlow: makeCashFlow({ closingTotalUsd: 400, totalOutflowUsd: 930 }),
      salesInPeriod: [
        {
          id: 's1',
          status: 'PAID',
          subtotal_usd: 700,
          discount_usd: 100,
          total_usd: 600,
          outstanding_usd: 0,
          seller_id: 'u1',
          seller_name_snapshot: 'Sokha',
          created_at: '2026-05-10T04:00:00Z',
        },
        {
          id: 's2',
          status: 'PAID',
          subtotal_usd: 250,
          discount_usd: 50,
          total_usd: 200,
          outstanding_usd: 0,
          seller_id: 'u1',
          seller_name_snapshot: 'Sokha',
          created_at: '2026-05-11T04:00:00Z',
        },
        {
          id: 's3',
          status: 'PAID',
          subtotal_usd: 250,
          discount_usd: 50,
          total_usd: 200,
          outstanding_usd: 0,
          seller_id: 'u1',
          seller_name_snapshot: 'Sokha',
          created_at: '2026-05-12T04:00:00Z',
        },
      ],
      saleItemsInPeriod: [
        {
          sale_id: 's1',
          variant_id: 'v1',
          quantity_pcs: 10,
          line_total_usd: 700,
          cost_wac_usd_snapshot: 55,
        },
      ],
      unpaidSalesAsOfEnd: [
        {
          id: 's-old-1',
          status: 'PARTIAL',
          total_usd: 200,
          outstanding_usd: 200,
          created_at: '2026-05-20T04:00:00Z',
        },
        {
          id: 's-old-2',
          status: 'UNPAID',
          total_usd: 300,
          outstanding_usd: 300,
          created_at: '2026-03-01T04:00:00Z',
        },
      ],
      expensesInPeriod: [
        { id: 'e1', category_id: 'c1', amount_usd: 200, expense_date: '2026-05-15' },
      ],
      expensesInCompare: [
        { id: 'e0', category_id: 'c1', amount_usd: 150, expense_date: '2026-04-15' },
      ],
      expenseCategories: [
        { id: 'c1', code: 'RENT', name_en: 'Rent', name_km: 'ថ្លៃជួល' },
      ],
      products: [
        { id: 'p1', sku: 'P-FAST', name_en: 'Fast Product', name_km: 'ទំនិញលក់ដាច់' },
        { id: 'p2', sku: 'P-SLOW', name_en: 'Slow Product', name_km: 'ទំនិញកកស្ទះ' },
      ],
      variants: [
        { id: 'v1', product_id: 'p1', sku: 'P-FAST-01', is_active: true, current_wac_usd: 55 },
        { id: 'v2', product_id: 'p2', sku: 'P-SLOW-01', is_active: true, current_wac_usd: 40 },
      ],
      inventoryBalances: [
        { variant_id: 'v1', stock_condition: 'AVAILABLE', quantity_pcs: 10, wac_usd_snapshot: 55 },
        { variant_id: 'v2', stock_condition: 'AVAILABLE', quantity_pcs: 20, wac_usd_snapshot: 40 },
      ],
      variantLastActivity: [
        { variant_id: 'v1', last_sale_date: '2026-05-10', last_receipt_date: '2026-04-01' },
        { variant_id: 'v2', last_sale_date: '2026-02-15', last_receipt_date: '2026-01-10' },
      ],
      users: [{ id: 'u1', full_name_en: 'Sokha Manager', email: 'sokha@example.com' }],
      supplierPayablesUsd: 350,
      codShipments: [
        {
          id: 'sh1',
          ship_date: '2026-05-01',
          cod_amount_khr: 615_000,
          retailpro_fx_rate_snapshot: 4100,
          review_status: 'APPROVED',
          sale_status: 'COD',
          sale_delivery_status: 'IN_TRANSIT',
          sale_outstanding_usd: 150,
        },
      ],
    });

    // Margin & Ratios
    expect(snap.ratios.grossMarginPct).toBe(45);
    expect(snap.ratios.netMarginPct).toBe(25);
    // Outflow 930 / 31 days = $30/day -> Closing 400 / 30 = 13 days runway (< 30d critical)
    expect(snap.ratios.cashRunwayDays).toBe(13);
    expect(snap.ratios.slowMovingStockCount).toBe(1);
    expect(snap.ratios.slowMovingStockValueUsd).toBe(800);

    // Aging: 200 is <=30d, 300 is >61d (60% overdue)
    expect(snap.aging.current0To30Usd).toBe(200);
    expect(snap.aging.overdue61PlusUsd).toBe(300);
    expect(snap.aging.overduePct).toBe(60);

    // COD risk
    expect(snap.codRisk.overdueCodParcelsCount).toBe(1);
    expect(snap.codRisk.overdueCodBalanceUsd).toBe(150);
    expect(snap.codRisk.codAtRiskPct).toBe(60);

    // Top products & Staff discount calculation (200 / 1200 = 16.67%)
    expect(snap.topProducts).toHaveLength(1);
    expect(snap.topProducts[0]?.revenueUsd).toBe(600);
    expect(snap.staffPerformance[0]?.orders).toBe(3);
    expect(snap.staffPerformance[0]?.discountPct).toBeCloseTo(16.67, 1);

    // Decision insights should flag cash runway (<30d), overdue AR + COD, slow stock, and staff discount
    const insightIds = snap.insights.map((i) => i.id);
    expect(insightIds).toContain('margin-compression');
    expect(insightIds).toContain('cash-runway-low');
    expect(insightIds).toContain('receivables-cod-risk');
    expect(insightIds).toContain('slow-moving-stock');
    expect(insightIds).toContain('top-expense-driver');
    expect(insightIds).toContain('staff-discount-watch');
    // Bilingual check on every insight
    for (const ins of snap.insights) {
      expect(ins.titleEn.length).toBeGreaterThan(3);
      expect(ins.titleKm.length).toBeGreaterThan(3);
      expect(ins.actionEn.length).toBeGreaterThan(3);
      expect(ins.actionKm.length).toBeGreaterThan(3);
    }
  });
});
