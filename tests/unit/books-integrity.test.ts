import { describe, expect, it } from 'vitest';
import {
  type BooksIntegrityInput,
  evaluateBooksIntegrity,
} from '@/src/lib/utils/reconciliation';

function makeBalancedInput(overrides: Partial<BooksIntegrityInput> = {}): BooksIntegrityInput {
  return {
    checkedAt: '2026-05-02T00:00:00.000Z',
    journal: {
      checkedEntries: 12,
      postedEntries: 12,
      totalDebitUsd: 1500,
      totalCreditUsd: 1500,
      varianceUsd: 0,
      balanced: true,
      unbalancedEntryIds: [],
      unbalancedEntryNumbers: [],
      emptyPostedEntryNumbers: [],
    },
    glInventory1200Usd: 400,
    operationalInventoryAvailableUsd: 400,
    operationalInventoryDamagedUsd: 25,
    operationalInventoryLostUsd: 10,
    glAr1100Usd: 185,
    openSalesArUsd: 185,
    registeredOpenSalesArUsd: 150,
    walkInOpenCodUsd: 35,
    customerSubledgerTotalUsd: 150,
    glAp2010Usd: 220,
    operationalApUsd: 220,
    glShippingPayable2020Usd: 45,
    operationalShippingPayableUsd: 45,
    glCodClearing1030Usd: 90,
    operationalCodClearingUsd: 90,
    glRevenueNetUsd: 600,
    ssotNetRevenueUsd: 600,
    glNetProfitUsd: 175,
    ssotNetProfitUsd: 175,
    pendingSync: {
      totalPendingCount: 0,
      bySourceType: {},
    },
    ...overrides,
  };
}

describe('evaluateBooksIntegrity (9 accounting checks)', () => {
  it('passes all 9 checks when GL matches operational subledgers and SSOT P&L', () => {
    const result = evaluateBooksIntegrity(makeBalancedInput());

    expect(result.healthy).toBe(true);
    expect(result.passCount).toBe(9);
    expect(result.warnCount).toBe(0);
    expect(result.failCount).toBe(0);
    expect(result.checks).toHaveLength(9);
    expect(result.checks.every((c) => c.status === 'PASS')).toBe(true);
    expect(result.context).toEqual({
      walkInOpenCodUsd: 35,
      registeredOpenArUsd: 150,
      inventoryDamagedUsd: 25,
      inventoryLostUsd: 10,
    });

    const subledgerCheck = result.checks.find((c) => c.key === 'customer_subledger_vs_open_sales');
    expect(subledgerCheck?.status).toBe('PASS');
    expect(subledgerCheck?.noteEn).toContain('$35.00');
    expect(subledgerCheck?.noteKm).toContain('$35.00');
  });

  it('classifies <= $0.02 as PASS, $0.03-$0.05 as WARN (still healthy), and > $0.05 as FAIL', () => {
    const result = evaluateBooksIntegrity(
      makeBalancedInput({
        glInventory1200Usd: 400.02, // +0.02 -> PASS
        glAp2010Usd: 220.04, // +0.04 -> WARN
        glShippingPayable2020Usd: 45.1, // +0.10 -> FAIL
      }),
    );

    const invCheck = result.checks.find((c) => c.key === 'inventory_gl_vs_stock');
    const apCheck = result.checks.find((c) => c.key === 'ap_gl_vs_receipt_payables');
    const shipCheck = result.checks.find((c) => c.key === 'shipping_payable_gl_vs_shipments');

    expect(invCheck?.status).toBe('PASS');
    expect(invCheck?.varianceUsd).toBe(0.02);

    expect(apCheck?.status).toBe('WARN');
    expect(apCheck?.varianceUsd).toBe(0.04);

    expect(shipCheck?.status).toBe('FAIL');
    expect(shipCheck?.varianceUsd).toBe(0.1);

    expect(result.passCount).toBe(7);
    expect(result.warnCount).toBe(1);
    expect(result.failCount).toBe(1);
    expect(result.healthy).toBe(false);
  });

  it('forces trial_balance FAIL when unbalanced or empty posted entries exist even if aggregate totals match', () => {
    const result = evaluateBooksIntegrity(
      makeBalancedInput({
        journal: {
          checkedEntries: 4,
          postedEntries: 4,
          totalDebitUsd: 1000,
          totalCreditUsd: 1000,
          varianceUsd: 0,
          balanced: false,
          unbalancedEntryIds: ['je-bad-1'],
          unbalancedEntryNumbers: ['JE-0001'],
          emptyPostedEntryNumbers: ['JE-0002'],
        },
      }),
    );

    const trial = result.checks.find((c) => c.key === 'trial_balance');
    expect(trial?.status).toBe('FAIL');
    expect(trial?.noteEn).toContain('2 unbalanced or empty');
    expect(trial?.noteKm).toContain('2');
    expect(result.healthy).toBe(false);
  });

  it('attaches bilingual pending-sync guidance to mismatched checks when operational records await sync', () => {
    const result = evaluateBooksIntegrity(
      makeBalancedInput({
        glRevenueNetUsd: 500,
        ssotNetRevenueUsd: 600,
        pendingSync: {
          totalPendingCount: 3,
          bySourceType: { SALE: 2, PURCHASE_RECEIPT: 1 },
        },
      }),
    );

    const revCheck = result.checks.find((c) => c.key === 'pnl_revenue_vs_gl');
    expect(revCheck?.status).toBe('FAIL');
    expect(revCheck?.noteEn).toContain('3 operational record(s) pending');
    expect(revCheck?.noteKm).toContain('3');
    expect(result.pendingSync.totalPendingCount).toBe(3);
  });
});
