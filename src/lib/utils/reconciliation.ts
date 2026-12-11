import { fromCents, roundUsd, toCents } from '@/src/lib/utils/currency';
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

const MONEY_TOLERANCE_CENTS = 2;

export function evaluateJournalReconciliation(
  entries: readonly JournalEntryCheckInput[],
): JournalReconciliationResult {
  let postedEntries = 0;
  let totalDebitCents = 0;
  let totalCreditCents = 0;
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

    let entryDebitCents = 0;
    let entryCreditCents = 0;
    for (const line of entry.lines) {
      entryDebitCents += toCents(Number(line.debitUsd || 0));
      entryCreditCents += toCents(Number(line.creditUsd || 0));
    }

    totalDebitCents += entryDebitCents;
    totalCreditCents += entryCreditCents;

    if (Math.abs(entryDebitCents - entryCreditCents) > MONEY_TOLERANCE_CENTS) {
      unbalancedEntryIds.push(entry.id);
      unbalancedEntryNumbers.push(entry.entryNumber);
    }
  }

  const varianceCents = totalDebitCents - totalCreditCents;
  const varianceUsd = fromCents(varianceCents);

  return {
    checkedEntries: entries.length,
    postedEntries,
    unbalancedEntryIds,
    unbalancedEntryNumbers,
    emptyPostedEntryNumbers,
    totalDebitUsd: fromCents(totalDebitCents),
    totalCreditUsd: fromCents(totalCreditCents),
    varianceUsd,
    balanced:
      unbalancedEntryIds.length === 0 &&
      emptyPostedEntryNumbers.length === 0 &&
      Math.abs(varianceCents) <= MONEY_TOLERANCE_CENTS,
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
  let totalSalesCents = 0;
  let totalPaidCents = 0;
  let totalSaleOutstandingCents = 0;

  for (const s of sales) {
    if (s.status === 'VOIDED') continue;
    const totalCents = toCents(Number(s.totalUsd || 0));
    const paidCents = toCents(Number(s.paidUsd || 0));
    const outstandingCents = toCents(Number(s.outstandingUsd || 0));

    totalSalesCents += totalCents;
    totalPaidCents += paidCents;
    totalSaleOutstandingCents += outstandingCents;

    if (
      totalCents < -MONEY_TOLERANCE_CENTS ||
      paidCents < -MONEY_TOLERANCE_CENTS ||
      outstandingCents < -MONEY_TOLERANCE_CENTS ||
      paidCents + outstandingCents > totalCents + MONEY_TOLERANCE_CENTS
    ) {
      invalidSaleInvoices.push(s.invoiceNumber);
    }
  }

  let negativeCustomerBalanceCount = 0;
  let totalCustomerReceivableCents = 0;
  for (const c of customers) {
    const balCents = toCents(Number(c.balanceUsd || 0));
    if (balCents < -MONEY_TOLERANCE_CENTS) negativeCustomerBalanceCount += 1;
    totalCustomerReceivableCents += balCents;
  }

  let negativeSupplierBalanceCount = 0;
  let totalSupplierPayableCents = 0;
  for (const sup of suppliers) {
    const balCents = toCents(Number(sup.balanceUsd || 0));
    if (balCents < -MONEY_TOLERANCE_CENTS) negativeSupplierBalanceCount += 1;
    totalSupplierPayableCents += balCents;
  }

  return {
    checkedSales: sales.length,
    invalidSaleInvoices,
    totalSalesUsd: roundUsd(fromCents(totalSalesCents)),
    totalPaidUsd: roundUsd(fromCents(totalPaidCents)),
    totalSaleOutstandingUsd: roundUsd(fromCents(totalSaleOutstandingCents)),
    customerCount: customers.length,
    negativeCustomerBalanceCount,
    totalCustomerReceivableUsd: roundUsd(fromCents(totalCustomerReceivableCents)),
    supplierCount: suppliers.length,
    negativeSupplierBalanceCount,
    totalSupplierPayableUsd: roundUsd(fromCents(totalSupplierPayableCents)),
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
