import { describe, expect, it } from 'vitest';
import {
  evaluateDeploymentReadiness,
  evaluateInventoryReconciliation,
  evaluateJournalReconciliation,
  evaluateSalesArApReconciliation,
} from '@/src/lib/utils/reconciliation';

describe('RetailPro Phase 8 — Reconciliation & Production Readiness Unit Suite', () => {
  it('verifies double-entry journal balance and flags unbalanced or empty posted entries', () => {
    const clean = evaluateJournalReconciliation([
      {
        id: 'j1',
        entryNumber: 'JE-2026-00001',
        status: 'POSTED',
        lines: [
          { debitUsd: 120.5, creditUsd: 0 },
          { debitUsd: 0, creditUsd: 120.5 },
        ],
      },
      {
        id: 'j2',
        entryNumber: 'JE-2026-00002',
        status: 'DRAFT',
        lines: [{ debitUsd: 50, creditUsd: 0 }],
      },
    ]);

    expect(clean.balanced).toBe(true);
    expect(clean.postedEntries).toBe(1);
    expect(clean.varianceUsd).toBe(0);

    const broken = evaluateJournalReconciliation([
      {
        id: 'j3',
        entryNumber: 'JE-2026-00003',
        status: 'POSTED',
        lines: [
          { debitUsd: 100, creditUsd: 0 },
          { debitUsd: 0, creditUsd: 95 },
        ],
      },
      {
        id: 'j4',
        entryNumber: 'JE-2026-00004',
        status: 'POSTED',
        lines: [],
      },
    ]);

    expect(broken.balanced).toBe(false);
    expect(broken.unbalancedEntryNumbers).toEqual(['JE-2026-00003', 'JE-2026-00004']);
    expect(broken.emptyPostedEntryNumbers).toEqual(['JE-2026-00004']);
    expect(broken.varianceUsd).toBe(5);
  });

  it('reconciles inventory balances against stock movement ledger and detects negatives', () => {
    const ok = evaluateInventoryReconciliation(
      [
        { variantId: 'v1', locationId: 'loc1', stockCondition: 'AVAILABLE', quantityPcs: 15 },
        { variantId: 'v1', locationId: 'loc1', stockCondition: 'DAMAGED', quantityPcs: 2 },
      ],
      [
        { variantId: 'v1', locationId: 'loc1', stockCondition: 'AVAILABLE', quantityDeltaPcs: 20 },
        { variantId: 'v1', locationId: 'loc1', stockCondition: 'AVAILABLE', quantityDeltaPcs: -5 },
        { variantId: 'v1', locationId: 'loc1', stockCondition: 'DAMAGED', quantityDeltaPcs: 2 },
      ],
    );

    expect(ok.healthy).toBe(true);
    expect(ok.totalAvailablePcs).toBe(15);
    expect(ok.totalDamagedPcs).toBe(2);
    expect(ok.movementMismatchCount).toBe(0);

    const bad = evaluateInventoryReconciliation(
      [{ variantId: 'v1', locationId: 'loc1', stockCondition: 'AVAILABLE', quantityPcs: -1 }],
      [{ variantId: 'v1', locationId: 'loc1', stockCondition: 'AVAILABLE', quantityDeltaPcs: 4 }],
    );

    expect(bad.healthy).toBe(false);
    expect(bad.negativeBalanceCount).toBe(1);
    expect(bad.movementMismatchCount).toBe(1);
  });

  it('validates sales payment bounds and customer/supplier AR & AP non-negativity', () => {
    const valid = evaluateSalesArApReconciliation(
      [
        {
          id: 's1',
          invoiceNumber: 'INV-2026-00001',
          status: 'COMPLETED',
          totalUsd: 100,
          paidUsd: 60,
          outstandingUsd: 40,
        },
        {
          id: 's2',
          invoiceNumber: 'INV-2026-00002',
          status: 'VOIDED',
          totalUsd: 50,
          paidUsd: 0,
          outstandingUsd: 0,
        },
      ],
      [{ id: 'c1', balanceUsd: 40 }],
      [{ id: 'sup1', balanceUsd: 250 }],
    );

    expect(valid.healthy).toBe(true);
    expect(valid.totalCustomerReceivableUsd).toBe(40);
    expect(valid.totalSupplierPayableUsd).toBe(250);

    const invalid = evaluateSalesArApReconciliation(
      [
        {
          id: 's3',
          invoiceNumber: 'INV-2026-00003',
          status: 'COMPLETED',
          totalUsd: 100,
          paidUsd: 90,
          outstandingUsd: 25,
        },
      ],
      [{ id: 'c2', balanceUsd: -5 }],
      [],
    );

    expect(invalid.healthy).toBe(false);
    expect(invalid.invalidSaleInvoices).toEqual(['INV-2026-00003']);
    expect(invalid.negativeCustomerBalanceCount).toBe(1);
  });

  it('evaluates full Phase 1-7 deployment readiness checklist', () => {
    const ready = evaluateDeploymentReadiness({
      supabase: {
        browserConfigured: true,
        serverConfigured: true,
        serviceRoleConfigured: true,
        connected: true,
        schemaReady: true,
        phase3SchemaReady: true,
        phase4SchemaReady: true,
        phase5SchemaReady: true,
        phase6SchemaReady: true,
        phase7SchemaReady: true,
        seeded: true,
      },
      documentSequenceCount: 8,
      storagePolicyConfigured: true,
      defaultDashboardConfigured: true,
      activeBackupCount: 1,
    });

    expect(ready.ready).toBe(true);
    expect(ready.passedCount).toBe(ready.totalCount);

    const pending = evaluateDeploymentReadiness({
      supabase: {
        browserConfigured: true,
        serverConfigured: true,
        serviceRoleConfigured: true,
        connected: true,
        schemaReady: true,
        phase3SchemaReady: true,
        phase4SchemaReady: true,
        phase5SchemaReady: true,
        phase6SchemaReady: true,
        phase7SchemaReady: false,
        seeded: true,
      },
      documentSequenceCount: 5,
      storagePolicyConfigured: false,
      defaultDashboardConfigured: false,
      activeBackupCount: 0,
    });

    expect(pending.ready).toBe(false);
    expect(pending.passedCount).toBe(2);
  });
});
