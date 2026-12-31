import { describe, expect, it } from 'vitest';
import {
  type BalanceSheetAccountInput,
  computeBalanceSheetStatement,
  computeCashFlowStatement,
  computeCashSessionXZSummary,
} from '@/src/lib/utils/accounting-statements';

const BASE_ACCOUNTS: BalanceSheetAccountInput[] = [
  { code: '1010', name_en: 'Cash on Hand', name_km: 'សាច់ប្រាក់', account_type: 'ASSET', normal_balance: 'DEBIT' },
  { code: '1020', name_en: 'Bank / QR', name_km: 'ធនាគារ', account_type: 'ASSET', normal_balance: 'DEBIT' },
  { code: '1030', name_en: 'Courier COD Clearing', name_km: 'គណនី COD', account_type: 'ASSET', normal_balance: 'DEBIT' },
  { code: '1100', name_en: 'Accounts Receivable', name_km: 'បំណុលត្រូវទទួល', account_type: 'ASSET', normal_balance: 'DEBIT' },
  { code: '1200', name_en: 'Inventory Asset', name_km: 'សន្និធិទំនិញ', account_type: 'ASSET', normal_balance: 'DEBIT' },
  { code: '2010', name_en: 'Accounts Payable', name_km: 'បំណុលត្រូវសង', account_type: 'LIABILITY', normal_balance: 'CREDIT' },
  { code: '3010', name_en: 'Opening Equity', name_km: 'ដើមទុន', account_type: 'EQUITY', normal_balance: 'CREDIT' },
  { code: '4010', name_en: 'Sales Revenue', name_km: 'ចំណូលលក់', account_type: 'REVENUE', normal_balance: 'CREDIT' },
  { code: '4020', name_en: 'Sales Returns', name_km: 'បង្វិលទំនិញលក់', account_type: 'REVENUE', normal_balance: 'DEBIT' },
  { code: '5010', name_en: 'COGS', name_km: 'ថ្លៃដើមទំនិញលក់', account_type: 'COGS', normal_balance: 'DEBIT' },
  { code: '6010', name_en: 'Rent Expense', name_km: 'ចំណាយជួល', account_type: 'EXPENSE', normal_balance: 'DEBIT' },
];

describe('accounting-statements pure calculators', () => {
  it('computes balanced Balance Sheet including synthesized 3900-CURR unclosed net earnings', () => {
    // Opening Equity 3010 = 1000 Cr (Cash 1010 = 400 Dr, Inventory 1200 = 600 Dr)
    // Credit Purchase: Inventory 1200 = 200 Dr, AP 2010 = 200 Cr
    // Cash Sale: Cash 1010 = 500 Dr, Revenue 4010 = 500 Cr; COGS 5010 = 300 Dr, Inv 1200 = 300 Cr
    // Expense Rent: Rent 6010 = 50 Dr, Bank 1020 = 50 Cr
    const bs = computeBalanceSheetStatement({
      asOfDate: '2026-05-31',
      accounts: BASE_ACCOUNTS,
      lines: [
        { account_code: '1010', debit_usd: 400, credit_usd: 0 },
        { account_code: '1200', debit_usd: 600, credit_usd: 0 },
        { account_code: '3010', debit_usd: 0, credit_usd: 1000 },
        { account_code: '1200', debit_usd: 200, credit_usd: 0 },
        { account_code: '2010', debit_usd: 0, credit_usd: 200 },
        { account_code: '1010', debit_usd: 500, credit_usd: 0 },
        { account_code: '4010', debit_usd: 0, credit_usd: 500 },
        { account_code: '5010', debit_usd: 300, credit_usd: 0 },
        { account_code: '1200', debit_usd: 0, credit_usd: 300 },
        { account_code: '6010', debit_usd: 50, credit_usd: 0 },
        { account_code: '1020', debit_usd: 0, credit_usd: 50 },
      ],
    });

    // Assets: 1010 (900) + 1020 (-50) + 1200 (500) = 1350
    // Liabilities: 2010 (200)
    // Equity: 3010 (1000) + Net Earnings (500 - 300 - 50 = 150) = 1150
    // L + E = 200 + 1150 = 1350
    expect(bs.totalAssetsUsd).toBe(1350);
    expect(bs.totalLiabilitiesUsd).toBe(200);
    expect(bs.contributedEquityUsd).toBe(1000);
    expect(bs.currentNetEarningsUsd).toBe(150);
    expect(bs.totalEquityUsd).toBe(1150);
    expect(bs.totalLiabilitiesAndEquityUsd).toBe(1350);
    expect(bs.balanceVarianceUsd).toBe(0);
    expect(bs.balanced).toBe(true);
    expect(bs.trialBalanced).toBe(true);
    expect(bs.totalDebitsUsd).toBe(2050);
    expect(bs.totalCreditsUsd).toBe(2050);

    const synthesized = bs.equity.find((e) => e.accountCode === '3900-CURR');
    expect(synthesized?.isSynthesized).toBe(true);
    expect(synthesized?.balanceUsd).toBe(150);
  });

  it('computes Cash Flow Book strictly on 1010+1020, tracks Operating vs Financing, and isolates 1030 COD Clearing', () => {
    const cf = computeCashFlowStatement({
      fromDate: '2026-05-01',
      toDate: '2026-05-31',
      defaultFxRateUsdToKhr: 4100,
      accounts: BASE_ACCOUNTS,
      entries: [
        // Prior period opening balance (2026-04-30): Cash 100, Bank 200, COD Clearing 40
        {
          id: 'je-open',
          entry_number: 'JE-0001',
          entry_date: '2026-04-30',
          source_type: 'MANUAL_ADJUSTMENT',
          reference_number: 'OPEN',
          description: 'Opening balances',
          fx_rate_snapshot: 4000,
        },
        // Period Financing capital injection (2026-05-02): Dr Bank 1020 300 / Cr Equity 3010 300
        {
          id: 'je-cap',
          entry_number: 'JE-0002',
          entry_date: '2026-05-02',
          source_type: 'MANUAL_ADJUSTMENT',
          reference_number: 'CAP-1',
          description: 'Owner capital deposit',
          fx_rate_snapshot: 4100,
        },
        // Period COD sale (2026-05-03): Dr 1030 85 / Cr 4010 85 (NON-CASH, must NOT enter 1010/1020)
        {
          id: 'je-cod-sale',
          entry_number: 'JE-0003',
          entry_date: '2026-05-03',
          source_type: 'SALE',
          reference_number: 'INV-COD',
          description: 'COD order dispatch',
          fx_rate_snapshot: 4100,
        },
        // Period Cash Sale + Rent Expense (2026-05-04)
        {
          id: 'je-sale',
          entry_number: 'JE-0004',
          entry_date: '2026-05-04',
          source_type: 'SALE',
          reference_number: 'INV-100',
          description: 'Walk-in cash sale',
          fx_rate_snapshot: 4050,
        },
        {
          id: 'je-exp',
          entry_number: 'JE-0005',
          entry_date: '2026-05-05',
          source_type: 'EXPENSE',
          reference_number: 'EXP-1',
          description: 'Paid rent via cash',
          fx_rate_snapshot: 4100,
        },
      ],
      lines: [
        { journal_entry_id: 'je-open', account_code: '1010', debit_usd: 100, credit_usd: 0 },
        { journal_entry_id: 'je-open', account_code: '1020', debit_usd: 200, credit_usd: 0 },
        { journal_entry_id: 'je-open', account_code: '1030', debit_usd: 40, credit_usd: 0 },
        { journal_entry_id: 'je-open', account_code: '3010', debit_usd: 0, credit_usd: 340 },

        { journal_entry_id: 'je-cap', account_code: '1020', debit_usd: 300, credit_usd: 0 },
        { journal_entry_id: 'je-cap', account_code: '3010', debit_usd: 0, credit_usd: 300 },

        { journal_entry_id: 'je-cod-sale', account_code: '1030', debit_usd: 85, credit_usd: 0 },
        { journal_entry_id: 'je-cod-sale', account_code: '4010', debit_usd: 0, credit_usd: 85 },

        { journal_entry_id: 'je-sale', account_code: '1010', debit_usd: 150, credit_usd: 0 },
        { journal_entry_id: 'je-sale', account_code: '4010', debit_usd: 0, credit_usd: 150 },

        { journal_entry_id: 'je-exp', account_code: '6010', debit_usd: 25, credit_usd: 0 },
        { journal_entry_id: 'je-exp', account_code: '1010', debit_usd: 0, credit_usd: 25 },
      ],
    });

    expect(cf.openingCashUsd).toBe(100);
    expect(cf.openingBankUsd).toBe(200);
    expect(cf.openingTotalUsd).toBe(300);

    // Period cash/bank movements: +300 Bank (Financing), +150 Cash (Operating), -25 Cash (Operating)
    // Non-cash 1030 (+85) MUST be excluded from inflows and movements!
    expect(cf.totalInflowUsd).toBe(450);
    expect(cf.totalOutflowUsd).toBe(25);
    expect(cf.netCashChangeUsd).toBe(425);
    expect(cf.operatingNetUsd).toBe(125);
    expect(cf.financingNetUsd).toBe(300);
    expect(cf.closingCashUsd).toBe(225);
    expect(cf.closingBankUsd).toBe(500);
    expect(cf.closingTotalUsd).toBe(725);
    expect(cf.reconciled).toBe(true);
    expect(cf.movements).toHaveLength(3);
    expect(cf.movements[1]?.netCashKhr).toBe(Math.round(150 * 4050));
    expect(cf.movements[2]?.runningBalanceUsd).toBe(725);

    // Separate 1030 Memo
    expect(cf.codClearingMemo.openingUsd).toBe(40);
    expect(cf.codClearingMemo.addedUsd).toBe(85);
    expect(cf.codClearingMemo.clearedUsd).toBe(0);
    expect(cf.codClearingMemo.closingUsd).toBe(125);
  });

  it('computes Cash Session X-Report (OPEN) & Z-Report (CLOSED) excluding voided totals and non-customer payments', () => {
    const commonArgs = {
      register: { code: 'REG-01', name_en: 'Front Desk', name_km: 'តុមុខ' },
      actors: { openedByName: 'Sokha', closedByName: 'Sokha', reviewedByName: null },
      store: {
        nameEn: 'RetailPro Store',
        nameKm: 'ហាង RetailPro',
        phone: '012345678',
        addressEn: 'Phnom Penh',
        addressKm: 'ភ្នំពេញ',
        paperWidthMm: 80 as const,
        exchangeRateUsdToKhr: 4100,
      },
      paymentMethods: [
        { code: 'CASH', name_en: 'Cash Drawer', name_km: 'សាច់ប្រាក់' },
        { code: 'ABA', name_en: 'ABA KHQR', name_km: 'ABA QR' },
      ],
      sales: [
        { id: 's1', status: 'COMPLETED', discount_usd: 5, total_usd: 95 }, // gross 100
        { id: 's2', status: 'PARTIAL_PAID', discount_usd: 0, total_usd: 60 }, // gross 60
        { id: 's3', status: 'VOIDED', discount_usd: 2, total_usd: 40 }, // excluded from net/gross
      ],
      salePayments: [
        { payment_method: 'CASH', currency_code: 'USD', amount_original: 50, amount_usd: 50 },
        { payment_method: 'ABA', currency_code: 'KHR', amount_original: 184500, amount_usd: 45 },
      ],
      receiptPayments: [
        { id: 'pay-cust', status: 'POSTED', payment_scope: 'CUSTOMER_RECEIPT' },
        { id: 'pay-sup', status: 'POSTED', payment_scope: 'SUPPLIER_PAYABLE' },
        { id: 'pay-rev', status: 'REVERSED', payment_scope: 'CUSTOMER_RECEIPT' },
      ],
      receiptTenders: [
        { payment_id: 'pay-cust', payment_method_code: 'CASH', currency_code: 'USD', amount_original: 20, amount_usd: 20 },
        // Outbound supplier payment & reversed receipt must NOT enter incoming tender totals
        { payment_id: 'pay-sup', payment_method_code: 'CASH', currency_code: 'USD', amount_original: 99, amount_usd: 99 },
        { payment_id: 'pay-rev', payment_method_code: 'ABA', currency_code: 'USD', amount_original: 15, amount_usd: 15 },
      ],
      salesReturns: [
        { id: 'sr-conf', inspection_status: 'CONFIRMED', total_refund_usd: 10, total_debt_reduction_usd: 5 },
        { id: 'sr-pend', inspection_status: 'PENDING_INSPECTION', total_refund_usd: 25, total_debt_reduction_usd: 0 },
      ],
    };

    const xReport = computeCashSessionXZSummary({
      ...commonArgs,
      session: {
        id: 'sess-open',
        session_number: 'CS-001',
        status: 'OPEN',
        opened_at: '2026-05-02T01:00:00Z',
        opening_usd: 100,
        opening_khr: 400000,
        cash_in_usd: 70,
        cash_in_khr: 0,
        cash_out_usd: 10,
        cash_out_khr: 0,
        expected_usd: 160,
        expected_khr: 400000,
        actual_usd: null,
        actual_khr: null,
        difference_usd: null,
        difference_khr: null,
        closed_at: null,
        closing_notes: null,
        reviewed_at: null,
        review_notes: null,
      },
    });

    expect(xReport.reportType).toBe('X');
    expect(xReport.salesSummary.invoiceCount).toBe(3);
    expect(xReport.salesSummary.voidedCount).toBe(1);
    expect(xReport.salesSummary.voidedTotalUsd).toBe(40);
    expect(xReport.salesSummary.grossSalesUsd).toBe(160);
    expect(xReport.salesSummary.discountTotalUsd).toBe(5);
    expect(xReport.salesSummary.netSalesUsd).toBe(155);
    expect(xReport.salesSummary.refundCount).toBe(1);
    expect(xReport.salesSummary.cashRefundsUsd).toBe(10);
    expect(xReport.salesSummary.debtReductionRefundsUsd).toBe(5);

    expect(xReport.tenderBreakdown).toHaveLength(2);
    const cashTender = xReport.tenderBreakdown.find((t) => t.paymentMethodCode === 'CASH');
    const abaTender = xReport.tenderBreakdown.find((t) => t.paymentMethodCode === 'ABA');
    expect(cashTender?.totalUsdEquivalent).toBe(70); // 50 checkout + 20 customer receipt (excludes 99 supplier!)
    expect(cashTender?.txCount).toBe(2);
    expect(abaTender?.totalOriginalKhr).toBe(184500);
    expect(abaTender?.totalUsdEquivalent).toBe(45);
    expect(xReport.drawerReconciliation.expectedUsd).toBe(160);
    expect(xReport.drawerReconciliation.actualUsd).toBeNull();

    const zReport = computeCashSessionXZSummary({
      ...commonArgs,
      session: {
        id: 'sess-closed',
        session_number: 'CS-002',
        status: 'CLOSED',
        opened_at: '2026-05-01T01:00:00Z',
        opening_usd: 100,
        opening_khr: 400000,
        cash_in_usd: 70,
        cash_in_khr: 0,
        cash_out_usd: 10,
        cash_out_khr: 0,
        expected_usd: 160,
        expected_khr: 400000,
        actual_usd: 158,
        actual_khr: 400000,
        difference_usd: -2,
        difference_khr: 0,
        closed_at: '2026-05-01T11:00:00Z',
        closing_notes: 'Short $2',
        reviewed_at: null,
        review_notes: null,
      },
    });

    expect(zReport.reportType).toBe('Z');
    expect(zReport.drawerReconciliation.actualUsd).toBe(158);
    expect(zReport.drawerReconciliation.differenceUsd).toBe(-2);
    expect(zReport.session.closingNotes).toBe('Short $2');
  });
});
