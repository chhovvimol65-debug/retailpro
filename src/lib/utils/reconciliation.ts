import type { ApiHealthStatus } from '@/src/types/domain';

export interface JournalEntryCheckInput {
  id: string;
  entryNumber: string;
  status: string;
  lines: Array<{
    debitUsd: number;
    creditUsd: number;
  }>;
}

export interface JournalReconciliationResult {
  checkedEntries: number;
  postedEntries: number;
  unbalancedEntryIds: string[];
  unbalancedEntryNumbers: string[];
  emptyPostedEntryNumbers: string[];
  totalDebitUsd: number;
  totalCreditUsd: number;
  varianceUsd: number;
  balanced: boolean;
}

export interface InventoryBalanceCheckInput {
  variantId: string;
  locationId: string;
  stockCondition: 'AVAILABLE' | 'DAMAGED' | string;
  quantityPcs: number;
}

export interface InventoryMovementCheckInput {
  variantId: string;
  locationId: string;
  stockCondition: 'AVAILABLE' | 'DAMAGED' | string;
  quantityDeltaPcs: number;
}

export interface InventoryReconciliationResult {
  balanceRows: number;
  movementRows: number;
  negativeBalanceCount: number;
  totalAvailablePcs: number;
  totalDamagedPcs: number;
  movementMismatchCount: number;
  healthy: boolean;
}

export interface SaleBoundsCheckInput {
  id: string;
  invoiceNumber: string;
  status: string;
  totalUsd: number;
  paidUsd: number;
  outstandingUsd: number;
}

export interface PartyBalanceCheckInput {
  id: string;
  balanceUsd: number;
}

export interface SalesArApReconciliationResult {
  checkedSales: number;
  invalidSaleInvoices: string[];
  totalSalesUsd: number;
  totalPaidUsd: number;
  totalSaleOutstandingUsd: number;
  customerCount: number;
  negativeCustomerBalanceCount: number;
  totalCustomerReceivableUsd: number;
  supplierCount: number;
  negativeSupplierBalanceCount: number;
  totalSupplierPayableUsd: number;
  healthy: boolean;
}

export interface DeploymentReadinessInput {
  supabase: ApiHealthStatus['supabase'];
  documentSequenceCount: number;
  storagePolicyConfigured: boolean;
  defaultDashboardConfigured: boolean;
  activeBackupCount: number;
}

export interface DeploymentReadinessCheck {
  key: string;
  labelEn: string;
  labelKm: string;
  passed: boolean;
  detail: string;
}

export interface DeploymentReadinessResult {
  ready: boolean;
  passedCount: number;
  totalCount: number;
  checks: DeploymentReadinessCheck[];
}

const MONEY_EPSILON = 0.02;

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function evaluateJournalReconciliation(
  entries: readonly JournalEntryCheckInput[],
): JournalReconciliationResult {
  let postedEntries = 0;
  let totalDebitUsd = 0;
  let totalCreditUsd = 0;
  const unbalancedEntryIds: string[] = [];
  const unbalancedEntryNumbers: string[] = [];
  const emptyPostedEntryNumbers: string[] = [];

  for (const entry of entries) {
    if (entry.status !== 'POSTED') continue;
    postedEntries += 1;

    if (!entry.lines || entry.lines.length === 0) {
      emptyPostedEntryNumbers.push(entry.entryNumber);
      unbalancedEntryIds.push(entry.id);
      unbalancedEntryNumbers.push(entry.entryNumber);
      continue;
    }

    let entryDebit = 0;
    let entryCredit = 0;
    for (const line of entry.lines) {
      entryDebit += Number(line.debitUsd || 0);
      entryCredit += Number(line.creditUsd || 0);
    }

    totalDebitUsd += entryDebit;
    totalCreditUsd += entryCredit;

    if (Math.abs(round2(entryDebit) - round2(entryCredit)) > MONEY_EPSILON) {
      unbalancedEntryIds.push(entry.id);
      unbalancedEntryNumbers.push(entry.entryNumber);
    }
  }

  const roundedDebit = round2(totalDebitUsd);
  const roundedCredit = round2(totalCreditUsd);
  const varianceUsd = round2(roundedDebit - roundedCredit);

  return {
    checkedEntries: entries.length,
    postedEntries,
    unbalancedEntryIds,
    unbalancedEntryNumbers,
    emptyPostedEntryNumbers,
    totalDebitUsd: roundedDebit,
    totalCreditUsd: roundedCredit,
    varianceUsd,
    balanced:
      unbalancedEntryIds.length === 0 &&
      emptyPostedEntryNumbers.length === 0 &&
      Math.abs(varianceUsd) <= MONEY_EPSILON,
  };
}

export function evaluateInventoryReconciliation(
  balances: readonly InventoryBalanceCheckInput[],
  movements?: readonly InventoryMovementCheckInput[],
): InventoryReconciliationResult {
  let negativeBalanceCount = 0;
  let totalAvailablePcs = 0;
  let totalDamagedPcs = 0;

  const balanceByKey = new Map<string, number>();

  for (const b of balances) {
    const qty = Number(b.quantityPcs || 0);
    if (qty < 0) negativeBalanceCount += 1;
    if (b.stockCondition === 'DAMAGED') {
      totalDamagedPcs += qty;
    } else if (b.stockCondition === 'AVAILABLE') {
      totalAvailablePcs += qty;
    }

    const key = `${b.variantId}::${b.locationId}::${b.stockCondition}`;
    balanceByKey.set(key, (balanceByKey.get(key) ?? 0) + qty);
  }

  let movementMismatchCount = 0;
  const movementList = movements ?? [];
  if (movementList.length > 0) {
    const ledgerByKey = new Map<string, number>();
    for (const m of movementList) {
      const key = `${m.variantId}::${m.locationId}::${m.stockCondition}`;
      ledgerByKey.set(key, (ledgerByKey.get(key) ?? 0) + Number(m.quantityDeltaPcs || 0));
    }

    const allKeys = new Set([...balanceByKey.keys(), ...ledgerByKey.keys()]);
    for (const key of allKeys) {
      const bal = balanceByKey.get(key) ?? 0;
      const led = ledgerByKey.get(key) ?? 0;
      if (bal !== led) {
        movementMismatchCount += 1;
      }
    }
  }

  return {
    balanceRows: balances.length,
    movementRows: movementList.length,
    negativeBalanceCount,
    totalAvailablePcs,
    totalDamagedPcs,
    movementMismatchCount,
    healthy: negativeBalanceCount === 0 && movementMismatchCount === 0,
  };
}

export function evaluateSalesArApReconciliation(
  sales: readonly SaleBoundsCheckInput[],
  customers: readonly PartyBalanceCheckInput[],
  suppliers: readonly PartyBalanceCheckInput[],
): SalesArApReconciliationResult {
  const invalidSaleInvoices: string[] = [];
  let totalSalesUsd = 0;
  let totalPaidUsd = 0;
  let totalSaleOutstandingUsd = 0;

  for (const s of sales) {
    if (s.status === 'VOIDED') continue;
    const total = Number(s.totalUsd || 0);
    const paid = Number(s.paidUsd || 0);
    const outstanding = Number(s.outstandingUsd || 0);

    totalSalesUsd += total;
    totalPaidUsd += paid;
    totalSaleOutstandingUsd += outstanding;

    if (
      total < -MONEY_EPSILON ||
      paid < -MONEY_EPSILON ||
      outstanding < -MONEY_EPSILON ||
      paid + outstanding > total + MONEY_EPSILON
    ) {
      invalidSaleInvoices.push(s.invoiceNumber);
    }
  }

  let negativeCustomerBalanceCount = 0;
  let totalCustomerReceivableUsd = 0;
  for (const c of customers) {
    const bal = Number(c.balanceUsd || 0);
    if (bal < -MONEY_EPSILON) negativeCustomerBalanceCount += 1;
    totalCustomerReceivableUsd += bal;
  }

  let negativeSupplierBalanceCount = 0;
  let totalSupplierPayableUsd = 0;
  for (const sup of suppliers) {
    const bal = Number(sup.balanceUsd || 0);
    if (bal < -MONEY_EPSILON) negativeSupplierBalanceCount += 1;
    totalSupplierPayableUsd += bal;
  }

  return {
    checkedSales: sales.length,
    invalidSaleInvoices,
    totalSalesUsd: round2(totalSalesUsd),
    totalPaidUsd: round2(totalPaidUsd),
    totalSaleOutstandingUsd: round2(totalSaleOutstandingUsd),
    customerCount: customers.length,
    negativeCustomerBalanceCount,
    totalCustomerReceivableUsd: round2(totalCustomerReceivableUsd),
    supplierCount: suppliers.length,
    negativeSupplierBalanceCount,
    totalSupplierPayableUsd: round2(totalSupplierPayableUsd),
    healthy:
      invalidSaleInvoices.length === 0 &&
      negativeCustomerBalanceCount === 0 &&
      negativeSupplierBalanceCount === 0,
  };
}

export function evaluateDeploymentReadiness(
  input: DeploymentReadinessInput,
): DeploymentReadinessResult {
  const allSchemasReady =
    input.supabase.schemaReady &&
    input.supabase.phase3SchemaReady &&
    input.supabase.phase4SchemaReady &&
    input.supabase.phase5SchemaReady &&
    input.supabase.phase6SchemaReady &&
    input.supabase.phase7SchemaReady;

  const checks: DeploymentReadinessCheck[] = [
    {
      key: 'env_split',
      labelEn: 'Supabase Browser & Server Secrets Isolated',
      labelKm: 'ការបំបែក Supabase Browser & Server Secrets',
      passed:
        input.supabase.browserConfigured &&
        input.supabase.serverConfigured &&
        input.supabase.serviceRoleConfigured,
      detail:
        input.supabase.serviceRoleConfigured && input.supabase.browserConfigured
          ? 'Browser uses VITE_SUPABASE_ANON_KEY; Service Role stays server-only.'
          : 'Missing required Supabase environment variables.',
    },
    {
      key: 'supabase_connected',
      labelEn: 'Live Supabase Connectivity & Core Seed',
      labelKm: 'ការតភ្ជាប់ Supabase និងទិន្នន័យចាប់ផ្តើម',
      passed: input.supabase.connected && input.supabase.seeded,
      detail: input.supabase.connected
        ? input.supabase.seeded
          ? 'Connected and core RBAC roles seeded.'
          : 'Connected, but core roles seed incomplete.'
        : 'Supabase connection unavailable.',
    },
    {
      key: 'schema_phases',
      labelEn: 'Phase 1–7 Database Schemas Applied',
      labelKm: 'Schema មូលដ្ឋានទិន្នន័យ Phase 1–7 ទាំងអស់',
      passed: allSchemasReady,
      detail: allSchemasReady
        ? 'All Phase 1 through Phase 7 tables verified.'
        : 'One or more phase migrations have not been applied yet.',
    },
    {
      key: 'document_sequences',
      labelEn: '8 Document Numbering Sequences Initialized',
      labelKm: 'លំដាប់លេខឯកសារទាំង ៨ ត្រូវបានកំណត់',
      passed: input.documentSequenceCount >= 8,
      detail: `${input.documentSequenceCount} / 8 document sequences active.`,
    },
    {
      key: 'private_storage',
      labelEn: 'Private File Storage Policy Configured',
      labelKm: 'គោលការណ៍ផ្ទុកឯកសារឯកជនត្រូវបានកំណត់',
      passed: input.storagePolicyConfigured,
      detail: input.storagePolicyConfigured
        ? 'Private bucket & MIME/size policy configured.'
        : 'Run supabase/seed_phase7.sql to seed file_storage_settings.',
    },
    {
      key: 'dashboard_default',
      labelEn: 'Global Default Dashboard Layout Seeded',
      labelKm: 'ទម្រង់ Dashboard លំនាំដើមត្រូវបានរៀបចំ',
      passed: input.defaultDashboardConfigured,
      detail: input.defaultDashboardConfigured
        ? 'Global dashboard widget layout is active.'
        : 'Run supabase/seed_phase7.sql to seed default dashboard layout.',
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;

  return {
    ready: passedCount === checks.length,
    passedCount,
    totalCount: checks.length,
    checks,
  };
}
